import type { RequestHandler } from "express";
import { Prisma } from "@prisma/client";
import { AppError } from "../common/errors/app-error.js";
import { database } from "../config/database.js";
import { logger } from "../config/logger.js";
import { digest } from "../utils/crypto.js";
import { signWithCurrentKey, verifyMac } from "../utils/hmac.js";

const KEY_PATTERN = /^[A-Za-z0-9_-]{8,100}$/;
/** A request that has held its key longer than this is treated as abandoned (crashed mid-way). */
const ABANDONED_AFTER_MS = 60_000;

/**
 * Makes a POST safe to retry. Requires an `Idempotency-Key` header (8–100 of A–Z a–z 0–9 _ -),
 * scoped to the signed-in user. Must run after `authenticate` and `validate`.
 *
 * - First request: the key is reserved (IN_PROGRESS) before the handler runs.
 * - A 2xx response is stored and replayed for later requests with the same key and body
 *   (header `Idempotent-Replayed: true`). Any other response releases the key so a retry runs again.
 * - Same key, different endpoint or body: 422 IDEMPOTENCY_KEY_REUSED.
 * - Same key while the first request is still running: 409 IDEMPOTENCY_IN_PROGRESS.
 *
 * Only a fingerprint of the request is stored, never the body. `idempotent` uses a plain SHA-256;
 * `idempotentSensitive` is for bodies that carry a secret (a job code), where a plain hash of a short
 * value could be reversed: it stores a keyed HMAC instead (see utils/hmac.ts). Responses of such
 * routes must not contain the secret, because a 2xx response is stored for replay.
 */
function makeIdempotent(sensitive: boolean): RequestHandler {
  return async (req, res, next) => {
    const userId = req.auth?.id;
    if (!userId) throw new AppError(401, "AUTH_REQUIRED", "Sign in to continue.");
    const key = req.get("Idempotency-Key") ?? "";
    if (!KEY_PATTERN.test(key))
      throw new AppError(
        422,
        "IDEMPOTENCY_KEY_REQUIRED",
        "A valid Idempotency-Key header is required.",
        [{ field: "Idempotency-Key", message: "Send 8–100 letters, digits, '-' or '_'." }],
      );
    const endpoint = req.method + " " + req.originalUrl.split("?")[0];
    const material = endpoint + "\n" + JSON.stringify(req.body ?? null);
    const fingerprint = sensitive
      ? signWithCurrentKey("idempotency-fingerprint", material)
      : { keyId: null, mac: digest(material) };

    const reserved = await reserve(userId, key, endpoint, fingerprint.mac, fingerprint.keyId);
    if (reserved !== true) {
      if (!sameRequest(reserved, material))
        throw new AppError(
          422,
          "IDEMPOTENCY_KEY_REUSED",
          "This Idempotency-Key was already used for a different request.",
        );
      if (reserved.state === "IN_PROGRESS")
        throw new AppError(
          409,
          "IDEMPOTENCY_IN_PROGRESS",
          "This request is already being processed.",
        );
      res.setHeader("Idempotent-Replayed", "true");
      res.status(reserved.responseStatus ?? 200).json(reserved.responseBody);
      return;
    }

    const send = res.json.bind(res);
    res.json = (body: unknown) => {
      const ok = res.statusCode >= 200 && res.statusCode < 300;
      const write = ok
        ? database.idempotencyKey.update({
            where: { userId_key: { userId, key } },
            data: {
              state: "COMPLETED",
              responseStatus: res.statusCode,
              responseBody: body as Prisma.InputJsonValue,
            },
          })
        : database.idempotencyKey.deleteMany({ where: { userId, key, state: "IN_PROGRESS" } });
      void write
        .catch((error: unknown) =>
          logger.error(
            { requestId: req.id, errorType: error instanceof Error ? error.name : typeof error },
            "Idempotency key could not be finalised",
          ),
        )
        .finally(() => send(body));
      return res;
    };
    next();
  };
}
export const idempotent: RequestHandler = makeIdempotent(false);
export const idempotentSensitive: RequestHandler = makeIdempotent(true);

type Existing = {
  requestHash: string;
  fingerprintKeyId: string | null;
  state: "IN_PROGRESS" | "COMPLETED";
  responseStatus: number | null;
  responseBody: Prisma.JsonValue;
};
/** Whether the stored fingerprint belongs to this request (constant time for keyed ones). */
function sameRequest(existing: Existing, material: string) {
  if (existing.fingerprintKeyId === null) return existing.requestHash === digest(material);
  return verifyMac(
    "idempotency-fingerprint",
    material,
    existing.fingerprintKeyId,
    existing.requestHash,
  );
}
/** Inserts the reservation, or returns the row that already holds the key. */
async function reserve(
  userId: string,
  key: string,
  endpoint: string,
  requestHash: string,
  fingerprintKeyId: string | null,
): Promise<true | Existing> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const inserted = await database.$executeRaw`
      INSERT INTO idempotency_keys (user_id, key, endpoint, request_hash, fingerprint_key_id, state)
      VALUES (${userId}::uuid, ${key}, ${endpoint}, ${requestHash}, ${fingerprintKeyId}, 'IN_PROGRESS')
      ON CONFLICT (user_id, key) DO NOTHING`;
    if (inserted === 1) return true;
    const existing = await database.idempotencyKey.findUnique({
      where: { userId_key: { userId, key } },
      select: {
        requestHash: true,
        fingerprintKeyId: true,
        state: true,
        responseStatus: true,
        responseBody: true,
        createdAt: true,
      },
    });
    if (!existing) continue; // released between our insert and read: try again
    const abandoned =
      existing.state === "IN_PROGRESS" &&
      Date.now() - existing.createdAt.getTime() > ABANDONED_AFTER_MS;
    if (!abandoned) return existing;
    await database.idempotencyKey.deleteMany({
      where: { userId, key, state: "IN_PROGRESS", createdAt: existing.createdAt },
    });
  }
  throw new AppError(409, "IDEMPOTENCY_IN_PROGRESS", "This request is already being processed.");
}

/** Removes keys older than 48 hours. Returns the number removed. */
export async function purgeIdempotencyKeys() {
  return database.$executeRaw`
    DELETE FROM idempotency_keys
    WHERE ctid IN (SELECT ctid FROM idempotency_keys
                   WHERE created_at < now() - interval '48 hours' LIMIT 5000)`;
}
