import { describe, expect, it } from "vitest";
import { refundPctFor, scopeOf, tiersSchema } from "./cancellation-policy.js";

const defaults = [
  { hoursBefore: 24, refundPct: 100 },
  { hoursBefore: 6, refundPct: 50 },
  { hoursBefore: 0, refundPct: 0 },
];

describe("cancellation policy", () => {
  it("applies the first tier whose hoursBefore is reached, boundaries inclusive", () => {
    expect(refundPctFor(defaults, 48)).toBe(100);
    expect(refundPctFor(defaults, 24)).toBe(100);
    expect(refundPctFor(defaults, 23.99)).toBe(50);
    expect(refundPctFor(defaults, 6)).toBe(50);
    expect(refundPctFor(defaults, 5.5)).toBe(0);
    expect(refundPctFor(defaults, 0)).toBe(0);
    expect(refundPctFor(defaults, -3)).toBe(0); // after the start
    expect(refundPctFor([{ hoursBefore: 0, refundPct: 80 }], 1)).toBe(80);
  });
  it("rejects tiers that are unordered, rising, uncovered or too many", () => {
    const bad = [
      [],
      [{ hoursBefore: 6, refundPct: 50 }], // does not end at 0
      [
        { hoursBefore: 6, refundPct: 50 },
        { hoursBefore: 24, refundPct: 100 },
        { hoursBefore: 0, refundPct: 0 },
      ],
      [
        { hoursBefore: 24, refundPct: 50 },
        { hoursBefore: 0, refundPct: 100 },
      ],
      [
        { hoursBefore: 24, refundPct: 100 },
        { hoursBefore: 24, refundPct: 50 },
        { hoursBefore: 0, refundPct: 0 },
      ],
      [{ hoursBefore: 0, refundPct: 101 }],
      [{ hoursBefore: 0, refundPct: 10, extra: 1 }],
      Array.from({ length: 7 }, (_, i) => ({ hoursBefore: 6 - i, refundPct: 0 })),
    ];
    for (const tiers of bad)
      expect(tiersSchema.safeParse(tiers).success, JSON.stringify(tiers)).toBe(false);
    expect(tiersSchema.safeParse(defaults).success).toBe(true);
  });
  it("names the scope", () => {
    expect(scopeOf({ categoryId: null, districtId: null })).toBe("STATEWIDE");
    expect(scopeOf({ categoryId: "c", districtId: null })).toBe("CATEGORY");
    expect(scopeOf({ categoryId: null, districtId: "d" })).toBe("DISTRICT");
    expect(scopeOf({ categoryId: "c", districtId: "d" })).toBe("DISTRICT_CATEGORY");
  });
});
