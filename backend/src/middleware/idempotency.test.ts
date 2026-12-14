import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { database } from "../config/database.js";
import type { UserSummary } from "../modules/auth/auth.types.js";
import { cleanupFactories, provisionFarmer } from "../../tests/factories.js";
import { errorHandler } from "./error-handler.js";
import { idempotent, purgeIdempotencyKeys } from "./idempotency.js";

let userId: string;
let calls = 0;
let gate: Promise<void> | null = null;

/** A tiny app: fake sign-in, then the middleware, then a handler that counts its runs. */
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.auth = { id: userId } as UserSummary;
  next();
});
app.post("/things", idempotent, async (req, res) => {
  calls++;
  if (gate) await gate;
  if (req.body.fail) {
    res.status(409).json({ success: false, code: "NOPE" });
    return;
  }
  res.status(201).json({ success: true, data: { n: calls } });
});
app.post("/other", idempotent, (_req, res) => {
  res.json({ success: true });
});
app.use(errorHandler);

beforeAll(async () => {
  userId = (await provisionFarmer()).id;
});
afterAll(cleanupFactories);

const post = (path: string, key: string | null, body: object = { a: 1 }) => {
  const r = request(app).post(path).send(body);
  return key === null ? r : r.set("Idempotency-Key", key);
};
const keyOf = (label: string) =>
  label + "-" + Date.now() + "-" + Math.random().toString(36).slice(2);

describe("Idempotency-Key", () => {
  it("requires a well-formed key", async () => {
    expect((await post("/things", null).expect(422)).body.code).toBe("IDEMPOTENCY_KEY_REQUIRED");
    await post("/things", "short").expect(422);
    await post("/things", "has space in it").expect(422);
  });

  it("runs once and replays the stored success for the same key and body", async () => {
    const key = keyOf("replay");
    const before = calls;
    const first = await post("/things", key).expect(201);
    const again = await post("/things", key).expect(201);
    expect(again.headers["idempotent-replayed"]).toBe("true");
    expect(again.body).toEqual(first.body);
    expect(calls).toBe(before + 1);
    // Same key, different body or endpoint: refused.
    expect((await post("/things", key, { a: 2 }).expect(422)).body.code).toBe(
      "IDEMPOTENCY_KEY_REUSED",
    );
    expect((await post("/other", key).expect(422)).body.code).toBe("IDEMPOTENCY_KEY_REUSED");
  });

  it("releases the key after a failure so a retry runs again", async () => {
    const key = keyOf("retry");
    const before = calls;
    await post("/things", key, { fail: true }).expect(409);
    await post("/things", key, { fail: true }).expect(409);
    expect(calls).toBe(before + 2);
    expect(await database.idempotencyKey.count({ where: { userId, key } })).toBe(0);
  });

  it("answers 409 while the first request is still running, and takes over an abandoned key", async () => {
    const key = keyOf("busy");
    let open!: () => void;
    gate = new Promise((resolve) => (open = resolve));
    const first = post("/things", key).then((r) => r);
    // Wait until the first request has reserved the key.
    for (
      let i = 0;
      i < 50 && !(await database.idempotencyKey.count({ where: { userId, key } }));
      i++
    )
      await new Promise((r) => setTimeout(r, 20));
    expect((await post("/things", key).expect(409)).body.code).toBe("IDEMPOTENCY_IN_PROGRESS");
    open();
    gate = null;
    expect((await first).status).toBe(201);

    const stale = keyOf("stale");
    await post("/things", stale, { a: 9 }).expect(201);
    await database.idempotencyKey.update({
      where: { userId_key: { userId, key: stale } },
      data: { state: "IN_PROGRESS", createdAt: new Date(Date.now() - 120_000) },
    });
    const taken = await post("/things", stale, { a: 9 }).expect(201);
    expect(taken.headers["idempotent-replayed"]).toBeUndefined();
  });

  it("purges keys older than 48 hours", async () => {
    const key = keyOf("old");
    await post("/things", key).expect(201);
    await database.idempotencyKey.update({
      where: { userId_key: { userId, key } },
      data: { createdAt: new Date(Date.now() - 49 * 3_600_000) },
    });
    expect(await purgeIdempotencyKeys()).toBeGreaterThanOrEqual(1);
    expect(await database.idempotencyKey.count({ where: { userId, key } })).toBe(0);
  });
});
