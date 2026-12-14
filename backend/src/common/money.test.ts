import { describe, expect, it } from "vitest";
import {
  divCeil,
  divRoundHalfUp,
  multiplyQuantity,
  percentOf,
  percentOfRoundUp,
  toBasisPoints,
  toHundredths,
} from "./money.js";
import {
  addDays,
  daysBetween,
  istDateKey,
  istInstant,
  istMinuteOfDay,
  isoWeekday,
} from "./time/ist.js";

describe("money", () => {
  it("rounds half away from zero and ceils exactly", () => {
    expect(divRoundHalfUp(5, 2)).toBe(3);
    expect(divRoundHalfUp(4, 3)).toBe(1);
    expect(divRoundHalfUp(-5, 2)).toBe(-3);
    expect(divCeil(10, 3)).toBe(4);
    expect(divCeil(9, 3)).toBe(3);
    expect(divCeil(0, 7)).toBe(0);
    expect(() => divRoundHalfUp(1, 0)).toThrow(RangeError);
    expect(() => divRoundHalfUp(0.5, 1)).toThrow(RangeError);
  });
  it("parses quantities to hundredths without float drift", () => {
    expect(toHundredths("2.5")).toBe(250);
    expect(toHundredths(2.55)).toBe(255);
    expect(toHundredths("12.50")).toBe(1250);
    expect(toHundredths("3.000")).toBe(300);
    expect(toHundredths({ toString: () => "0.07" })).toBe(7);
    expect(() => toHundredths("1.005")).toThrow(RangeError);
    expect(() => toHundredths("abc")).toThrow(RangeError);
  });
  it("computes amounts and percentages in paise", () => {
    expect(multiplyQuantity(255, 120_000)).toBe(306_000); // 2.55 acres × ₹1,200
    expect(multiplyQuantity(333, 101)).toBe(336); // 336.33 → 336
    expect(toBasisPoints(2.5)).toBe(250);
    expect(() => toBasisPoints(2.555)).toThrow(RangeError);
    expect(percentOf(100_001, 30)).toBe(30_000); // 30000.3 → 30000
    expect(percentOfRoundUp(100_001, 30)).toBe(30_001); // advance never falls short
    expect(percentOf(999, 50)).toBe(500); // 499.5 → 500
  });
});

describe("IST time", () => {
  it("maps instants to IST days and minutes, including across UTC midnight", () => {
    const late = new Date("2026-12-03T20:00:00Z"); // 01:30 IST on the 4th
    expect(istDateKey(late)).toBe("2026-12-04");
    expect(istMinuteOfDay(late)).toBe(90);
    expect(istInstant("2026-12-04", 90).toISOString()).toBe(late.toISOString());
    expect(istInstant("2026-12-04").toISOString()).toBe("2026-12-03T18:30:00.000Z");
    expect(istInstant("2026-12-04", 1440).toISOString()).toBe("2026-12-04T18:30:00.000Z");
  });
  it("uses ISO weekdays and calendar arithmetic", () => {
    expect(isoWeekday("2026-12-07")).toBe(1); // Monday
    expect(isoWeekday("2026-12-06")).toBe(7); // Sunday
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(daysBetween("2026-12-03", "2027-01-02")).toBe(30);
  });
});
