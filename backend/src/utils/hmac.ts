import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { env } from "../config/env.js";

/**
 * Keyed HMAC-SHA256 for values that must not be guessable from the database: job codes and the
 * fingerprints of sensitive requests. A plain hash of a six-digit code can be reversed in a
 * second; an HMAC cannot without the key.
 *
 * Key separation: every purpose gets its own key, derived with HKDF from the configured secret, so
 * a value made for one purpose is never valid for another and no key is used for two jobs.
 * Rotation: new values use the first key in SENSITIVE_HMAC_KEYS and carry its id; older values
 * still verify while their key stays in the list.
 */
export type HmacPurpose = "job-otp" | "idempotency-fingerprint";

const derived = new Map<string, Buffer>();
function keyFor(purpose: HmacPurpose, id: string) {
  const secret = env.HMAC_KEYRING.find((candidate) => candidate.id === id)?.secret;
  if (!secret) return null; // a retired or unknown key
  const cacheKey = id + "|" + purpose + "|" + secret;
  let key = derived.get(cacheKey);
  if (!key) {
    key = Buffer.from(hkdfSync("sha256", secret, "mana-yantram/hmac/v1", "purpose:" + purpose, 32));
    derived.set(cacheKey, key);
  }
  return key;
}
const mac = (key: Buffer, message: string) =>
  createHmac("sha256", key).update(message).digest("hex");

/** Signs with the current key. `mac` is 64 hex characters; `keyId` must be stored beside it. */
export function signWithCurrentKey(purpose: HmacPurpose, message: string) {
  const { id } = env.HMAC_KEYRING[0];
  return { keyId: id, mac: mac(keyFor(purpose, id)!, message) };
}

/** Constant-time check against the key that made the value; false when that key was retired. */
export function verifyMac(purpose: HmacPurpose, message: string, keyId: string, expected: string) {
  const key = keyFor(purpose, keyId);
  if (!key) return false;
  const actual = Buffer.from(mac(key, message), "hex");
  const given = Buffer.from(expected, "hex");
  return actual.length === given.length && timingSafeEqual(actual, given);
}
