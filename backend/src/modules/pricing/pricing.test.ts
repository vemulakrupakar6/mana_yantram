import { describe, expect, it } from "vitest";
import { slotWindow } from "../../common/time/ist.js";
import { NEUTRAL_COMPLETION, scoreAll, sortCandidates } from "../search/ranking.js";
import {
  adjustmentLimit,
  balancePaise,
  kmHundredths,
  price,
  resolveQuantity,
  toRateCard,
  type PricingRules,
  type RateCard,
} from "./pricing.js";

const card = (overrides: Partial<RateCard> = {}): RateCard => ({
  pricingBasis: "ACRE",
  ratePaise: 120_000,
  minChargePaise: 0,
  travelMode: "NONE",
  travelFlatPaise: null,
  travelPerKmPaise: null,
  freeRadiusKmH: 0,
  workRateH: 100,
  ...overrides,
});
const rules = (overrides: Partial<PricingRules> = {}): PricingRules => ({
  platformFee: { pct: 0, chargedTo: "PROVIDER" },
  taxPct: 0,
  advancePct: 30,
  ...overrides,
});

describe("quantity", () => {
  it("uses the area for ACRE and estimates the time at the work rate", () => {
    expect(resolveQuantity(card({ workRateH: 150 }), { areaH: 250 })).toEqual({
      basis: "ACRE",
      quantityH: 250,
      derived: false,
      minutes: 100, // 2.5 acres at 1.5 acres/hour
    });
  });
  it("derives HOUR from the area, rounded up to a quarter hour, unless hours are given", () => {
    const hourly = card({ pricingBasis: "HOUR", workRateH: 150 });
    // 2.5 / 1.5 = 1.67 h → 1.75 h
    expect(resolveQuantity(hourly, { areaH: 250 })).toMatchObject({
      quantityH: 175,
      derived: true,
      minutes: 105,
    });
    expect(resolveQuantity(hourly, { areaH: 250, hoursH: 300 })).toMatchObject({
      quantityH: 300,
      derived: false,
      minutes: 180,
    });
  });
  it("derives DAY from the working-day length, at least one day", () => {
    const daily = card({ pricingBasis: "DAY", workRateH: 50 }); // half an acre an hour
    // 10 acres = 20 h; 12 h days → 2 days
    expect(resolveQuantity(daily, { areaH: 1000 }, 720)).toMatchObject({
      quantityH: 200,
      derived: true,
      minutes: 1440,
    });
    expect(resolveQuantity(daily, { areaH: 10 }, 720).quantityH).toBe(100);
    expect(resolveQuantity(daily, { areaH: 10, days: 3 }, 720)).toMatchObject({
      quantityH: 300,
      derived: false,
    });
  });
  it("parses Prisma decimals in the rate card", () => {
    expect(
      toRateCard({
        pricingBasis: "ACRE",
        ratePaise: 1,
        minChargePaise: 0,
        travelMode: "NONE",
        travelFlatPaise: null,
        travelPerKmPaise: null,
        freeRadiusKm: "2.50",
        workRateAcresPerHour: { toString: () => "1.25" },
      }),
    ).toMatchObject({ freeRadiusKmH: 250, workRateH: 125 });
  });
});

describe("price", () => {
  it("charges quantity × rate, half-up to the paisa", () => {
    const p = price({
      card: card({ ratePaise: 101 }),
      quantity: { basis: "ACRE", quantityH: 333 },
      distanceM: 0,
      rules: rules(),
      paymentMode: "CASH_ON_COMPLETION",
    });
    expect(p).toMatchObject({ basePaise: 336, totalPaise: 336, advancePaise: 0 });
    expect(p.lines).toEqual([{ code: "BASE", quantityH: 333, unitPaise: 101, amountPaise: 336 }]);
  });
  it("applies the minimum charge as its own line", () => {
    const p = price({
      card: card({ minChargePaise: 200_000 }),
      quantity: { basis: "ACRE", quantityH: 100 },
      distanceM: 0,
      rules: rules(),
      paymentMode: "CASH_ON_COMPLETION",
    });
    expect(p.basePaise).toBe(200_000);
    expect(p.lines[0]).toMatchObject({ code: "MINIMUM_CHARGE", amountPaise: 200_000 });
  });
  it("adds flat or per-km travel beyond the free radius", () => {
    const flat = price({
      card: card({ travelMode: "FLAT", travelFlatPaise: 50_000 }),
      quantity: { basis: "ACRE", quantityH: 100 },
      distanceM: 12_345,
      rules: rules(),
      paymentMode: "CASH_ON_COMPLETION",
    });
    expect(flat.travelPaise).toBe(50_000);
    expect(kmHundredths(12_345)).toBe(1235); // 12.345 km → 12.35 (10 m resolution, half-up)
    const perKm = price({
      card: card({ travelMode: "PER_KM", travelPerKmPaise: 2_000, freeRadiusKmH: 500 }),
      quantity: { basis: "ACRE", quantityH: 100 },
      distanceM: 12_345,
      rules: rules(),
      paymentMode: "CASH_ON_COMPLETION",
    });
    expect(perKm.travelPaise).toBe(14_700); // (12.35 − 5) × ₹20
    expect(perKm.lines[1]).toEqual({
      code: "TRAVEL",
      quantityH: 735,
      unitPaise: 2_000,
      amountPaise: 14_700,
    });
    const inside = price({
      card: card({ travelMode: "PER_KM", travelPerKmPaise: 2_000, freeRadiusKmH: 2000 }),
      quantity: { basis: "ACRE", quantityH: 100 },
      distanceM: 12_345,
      rules: rules(),
      paymentMode: "CASH_ON_COMPLETION",
    });
    expect(inside.travelPaise).toBe(0);
    expect(inside.lines.map((l) => l.code)).toEqual(["BASE"]);
  });
  it("adds the platform fee to the farmer only when charged to the farmer, then tax", () => {
    const toFarmer = price({
      card: card(),
      quantity: { basis: "ACRE", quantityH: 100 },
      distanceM: 0,
      chemicalPaise: 10_000,
      adjustmentPaise: -5_000,
      rules: rules({ platformFee: { pct: 2.5, chargedTo: "FARMER" }, taxPct: 18 }),
      paymentMode: "ONLINE_ADVANCE",
    });
    // 120000 − 5000 + 10000 + 3000 fee = 128000; tax 23040; total 151040; advance 30% = 45312
    expect(toFarmer).toMatchObject({
      platformFeePaise: 3_000,
      taxPaise: 23_040,
      totalPaise: 151_040,
      advancePaise: 45_312,
    });
    expect(toFarmer.lines.map((l) => l.code)).toEqual([
      "BASE",
      "ADJUSTMENT",
      "CHEMICAL",
      "PLATFORM_FEE",
      "TAX",
    ]);
    const toProvider = price({
      card: card(),
      quantity: { basis: "ACRE", quantityH: 100 },
      distanceM: 0,
      rules: rules({ platformFee: { pct: 2.5, chargedTo: "PROVIDER" } }),
      paymentMode: "CASH_ON_COMPLETION",
    });
    expect(toProvider).toMatchObject({ platformFeePaise: 3_000, totalPaise: 120_000 });
  });
  it("rounds the advance up so it never falls short", () => {
    const p = price({
      card: card({ ratePaise: 100_001 }),
      quantity: { basis: "ACRE", quantityH: 100 },
      distanceM: 0,
      rules: rules(),
      paymentMode: "ONLINE_ADVANCE",
    });
    expect(p.advancePaise).toBe(30_001);
  });
  it("refuses a mismatched basis, negative chemicals and negative totals", () => {
    const base = {
      card: card(),
      distanceM: 0,
      rules: rules(),
      paymentMode: "CASH_ON_COMPLETION" as const,
    };
    expect(() => price({ ...base, quantity: { basis: "HOUR", quantityH: 100 } })).toThrow(
      RangeError,
    );
    expect(() =>
      price({ ...base, quantity: { basis: "ACRE", quantityH: 100 }, chemicalPaise: -1 }),
    ).toThrow(RangeError);
    expect(() =>
      price({ ...base, quantity: { basis: "ACRE", quantityH: 100 }, adjustmentPaise: -200_000 }),
    ).toThrow(RangeError);
  });
  it("bounds adjustments and computes balances, including over-payment", () => {
    expect(adjustmentLimit(120_000, 14_700, 10)).toBe(13_470);
    expect(balancePaise(100_000, 30_000, 0)).toBe(70_000);
    expect(balancePaise(80_000, 90_000, 0)).toBe(-10_000);
  });
});

describe("slot windows", () => {
  const day = { startMinute: 360, endMinute: 1080 }; // 06:00–18:00
  it("splits the working day at 13:00", () => {
    expect(slotWindow("MORNING", day)).toEqual({ startMinute: 360, endMinute: 780 });
    expect(slotWindow("AFTERNOON", day)).toEqual({ startMinute: 780, endMinute: 1080 });
    expect(slotWindow("FULL_DAY", day)).toEqual(day);
  });
  it("drops a slot shorter than an hour", () => {
    expect(slotWindow("AFTERNOON", { startMinute: 360, endMinute: 810 })).toBeNull();
    expect(slotWindow("MORNING", { startMinute: 740, endMinute: 1080 })).toBeNull();
    expect(slotWindow("AFTERNOON", { startMinute: 900, endMinute: 1080 })).toEqual({
      startMinute: 900,
      endMinute: 1080,
    });
  });
});

describe("ranking", () => {
  const weights = { distance: 0.4, price: 0.3, completion: 0.3, rating: 0 };
  const candidates = [
    { id: "a", distanceM: 1_000, totalPaise: 300_000, completionRate: null, rating: null },
    { id: "b", distanceM: 10_000, totalPaise: 100_000, completionRate: null, rating: null },
    { id: "c", distanceM: 5_000, totalPaise: 200_000, completionRate: 1, rating: null },
  ];
  it("scores distance, price and completion with the admin's weights", () => {
    const scored = scoreAll(candidates, weights);
    // a: 0.4×0.9 + 0.3×0 + 0.3×0.5 = 0.51; b: 0 + 0.3 + 0.15 = 0.45; c: 0.2 + 0.15 + 0.3 = 0.65
    expect(scored.map((c) => c.score)).toEqual([0.51, 0.45, 0.65]);
    expect(NEUTRAL_COMPLETION).toBe(0.5);
    expect(sortCandidates(scored, "recommended").map((c) => c.id)).toEqual(["c", "a", "b"]);
    expect(sortCandidates(scored, "price").map((c) => c.id)).toEqual(["b", "c", "a"]);
    expect(sortCandidates(scored, "distance").map((c) => c.id)).toEqual(["a", "c", "b"]);
  });
  it("treats equal prices and a single candidate without dividing by zero", () => {
    expect(scoreAll([candidates[0]], weights)[0].score).toBe(0.45);
    expect(scoreAll([], weights)).toEqual([]);
  });
});
