import { afterEach, describe, expect, it } from "vitest";
import { env } from "../config/env.js";
import { signWithCurrentKey, verifyMac } from "./hmac.js";

const original = [...env.HMAC_KEYRING];
afterEach(() => {
  env.HMAC_KEYRING.splice(0, env.HMAC_KEYRING.length, ...original);
});
const newKey = { id: "k2", secret: "a-different-secret-of-at-least-32-characters!" };

describe("keyed HMAC", () => {
  it("verifies what it signed, and nothing else", () => {
    const { keyId, mac } = signWithCurrentKey("job-otp", "booking|START|123456");
    expect(mac).toMatch(/^[0-9a-f]{64}$/);
    expect(verifyMac("job-otp", "booking|START|123456", keyId, mac)).toBe(true);
    expect(verifyMac("job-otp", "booking|START|123457", keyId, mac)).toBe(false);
    expect(verifyMac("job-otp", "booking|START|123456", keyId, "0".repeat(64))).toBe(false);
    expect(verifyMac("job-otp", "booking|START|123456", keyId, "not-hex")).toBe(false);
  });

  it("separates purposes: a value for one is useless for another", () => {
    const code = signWithCurrentKey("job-otp", "same message");
    const fingerprint = signWithCurrentKey("idempotency-fingerprint", "same message");
    expect(code.mac).not.toBe(fingerprint.mac);
    expect(verifyMac("idempotency-fingerprint", "same message", code.keyId, code.mac)).toBe(false);
  });

  it("rotates: new values use the new key, old ones verify until their key is removed", () => {
    const old = signWithCurrentKey("job-otp", "message");
    env.HMAC_KEYRING.unshift(newKey);
    const fresh = signWithCurrentKey("job-otp", "message");
    expect(fresh.keyId).toBe("k2");
    expect(fresh.mac).not.toBe(old.mac);
    expect(verifyMac("job-otp", "message", old.keyId, old.mac)).toBe(true);
    expect(verifyMac("job-otp", "message", fresh.keyId, fresh.mac)).toBe(true);
    env.HMAC_KEYRING.splice(1, 1); // the old key is retired
    expect(verifyMac("job-otp", "message", old.keyId, old.mac)).toBe(false);
  });
});
