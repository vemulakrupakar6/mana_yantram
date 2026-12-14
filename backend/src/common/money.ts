/**
 * Money is always integer paise (₹1 = 100 paise). These helpers keep every calculation in exact
 * integers: quantities with two decimals are carried as hundredths, percentages as basis points.
 */

function assertSafe(value: number, label: string) {
  if (!Number.isSafeInteger(value))
    throw new RangeError(label + " is not a safe integer: " + value);
}

/** n / d rounded half away from zero (half-up for positive values). d must be a positive integer. */
export function divRoundHalfUp(n: number, d: number): number {
  assertSafe(n, "numerator");
  assertSafe(d, "denominator");
  if (d <= 0) throw new RangeError("denominator must be positive");
  const sign = n < 0 ? -1 : 1;
  const abs = Math.abs(n);
  const q = Math.floor(abs / d);
  const r = abs - q * d;
  return sign * (2 * r >= d ? q + 1 : q);
}
/** n / d rounded up (towards +infinity) for non-negative n. */
export function divCeil(n: number, d: number): number {
  assertSafe(n, "numerator");
  assertSafe(d, "denominator");
  if (d <= 0 || n < 0) throw new RangeError("divCeil expects n >= 0 and d > 0");
  return Math.floor((n + d - 1) / d);
}

/** "12.5", 12.5 or a Prisma Decimal → 1250 (hundredths). Rejects more than two decimals. */
export function toHundredths(value: string | number | { toString(): string }): number {
  const text = typeof value === "number" ? String(value) : value.toString();
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text.trim());
  if (!match) throw new RangeError("Not a decimal number: " + text);
  const [, minus, whole, fraction = ""] = match;
  if (/[1-9]/.test(fraction.slice(2)))
    throw new RangeError("At most two decimals are supported: " + text);
  const hundredths = Number(whole) * 100 + Number(fraction.slice(0, 2).padEnd(2, "0"));
  return minus ? -hundredths : hundredths;
}
/** A percentage with at most two decimals (e.g. 2.5) → basis points (250). */
export function toBasisPoints(pct: number): number {
  const bp = Math.round(pct * 100);
  if (Math.abs(pct * 100 - bp) > 1e-6) throw new RangeError("At most two decimals: " + pct);
  return bp;
}

/** quantity (hundredths) × rate (paise per unit) → paise, half-up. */
export function multiplyQuantity(quantityHundredths: number, ratePaise: number): number {
  return divRoundHalfUp(quantityHundredths * ratePaise, 100);
}
/** pct% of an amount, half-up. */
export function percentOf(paise: number, pct: number): number {
  return divRoundHalfUp(paise * toBasisPoints(pct), 10_000);
}
/** pct% of an amount, rounded up (used for advances, so the advance never falls short). */
export function percentOfRoundUp(paise: number, pct: number): number {
  return divCeil(paise * toBasisPoints(pct), 10_000);
}
/** Display helper for logs and messages: 123456 → "1234.56". */
export const formatRupees = (paise: number) => (paise / 100).toFixed(2);
