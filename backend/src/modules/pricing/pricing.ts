import {
  divCeil,
  divRoundHalfUp,
  multiplyQuantity,
  percentOf,
  percentOfRoundUp,
  toHundredths,
} from "../../common/money.js";

/**
 * Pricing engine (implementation plan §6). Pure and integer-only: money in paise, quantities and
 * kilometres in hundredths. Search, the estimate endpoint and booking all price through here, so
 * the figure a farmer sees is the figure they are charged.
 */

export type PricingBasis = "ACRE" | "HOUR" | "DAY";
export type TravelMode = "NONE" | "FLAT" | "PER_KM";
export type PaymentMode = "ONLINE_ADVANCE" | "CASH_ON_COMPLETION";

export interface RateCard {
  pricingBasis: PricingBasis;
  ratePaise: number;
  minChargePaise: number;
  travelMode: TravelMode;
  travelFlatPaise: number | null;
  travelPerKmPaise: number | null;
  /** Kilometres in hundredths (0 when not set). */
  freeRadiusKmH: number;
  /** Acres per hour in hundredths (always > 0). */
  workRateH: number;
}
/** A rate card as Prisma or raw SQL returns it (decimals as Decimal or text). */
export interface RateCardRow {
  pricingBasis: PricingBasis;
  ratePaise: number;
  minChargePaise: number;
  travelMode: TravelMode;
  travelFlatPaise: number | null;
  travelPerKmPaise: number | null;
  freeRadiusKm: { toString(): string } | string | number | null;
  workRateAcresPerHour: { toString(): string } | string | number;
}
export function toRateCard(row: RateCardRow): RateCard {
  return {
    pricingBasis: row.pricingBasis,
    ratePaise: row.ratePaise,
    minChargePaise: row.minChargePaise,
    travelMode: row.travelMode,
    travelFlatPaise: row.travelFlatPaise,
    travelPerKmPaise: row.travelPerKmPaise,
    freeRadiusKmH: row.freeRadiusKm === null ? 0 : toHundredths(row.freeRadiusKm),
    workRateH: toHundredths(row.workRateAcresPerHour),
  };
}

export interface PricingRules {
  platformFee: { pct: number; chargedTo: "PROVIDER" | "FARMER" };
  taxPct: number;
  advancePct: number;
}

/** What the farmer asked for. Area is the plot area to work; hours and days are explicit. */
export interface QuantityRequest {
  areaH: number;
  hoursH?: number;
  days?: number;
}
export interface Quantity {
  basis: PricingBasis;
  /** In hundredths of the basis unit (acres, hours, or days × 100). */
  quantityH: number;
  /** True when hours or days were estimated from the area and the work rate. */
  derived: boolean;
  /** Estimated working time in minutes. */
  minutes: number;
}
/** Default working-day length when the provider's hours for the day are not known. */
export const DEFAULT_DAY_MINUTES = 480;

/**
 * The quantity to charge for. ACRE uses the area. HOUR uses the requested hours, or the area at the
 * work rate rounded up to a quarter hour. DAY uses the requested days, or as many working days as the
 * estimated time needs (at least one).
 */
export function resolveQuantity(
  card: RateCard,
  request: QuantityRequest,
  dayMinutes = DEFAULT_DAY_MINUTES,
): Quantity {
  const workMinutes = divCeil(request.areaH * 60, card.workRateH);
  if (card.pricingBasis === "ACRE")
    return { basis: "ACRE", quantityH: request.areaH, derived: false, minutes: workMinutes };
  if (card.pricingBasis === "HOUR") {
    if (request.hoursH !== undefined)
      return {
        basis: "HOUR",
        quantityH: request.hoursH,
        derived: false,
        minutes: divCeil(request.hoursH * 60, 100),
      };
    const hoursH = divCeil(divCeil(request.areaH * 100, card.workRateH), 25) * 25;
    return { basis: "HOUR", quantityH: hoursH, derived: true, minutes: divCeil(hoursH * 60, 100) };
  }
  const days = request.days ?? Math.max(1, divCeil(workMinutes, dayMinutes));
  return {
    basis: "DAY",
    quantityH: days * 100,
    derived: request.days === undefined,
    minutes: days * dayMinutes,
  };
}

export type LineCode =
  "BASE" | "MINIMUM_CHARGE" | "TRAVEL" | "ADJUSTMENT" | "CHEMICAL" | "PLATFORM_FEE" | "TAX";
export interface LineItem {
  code: LineCode;
  /** Hundredths of the line's unit (acres, hours, days × 100, km), when the line has a quantity. */
  quantityH: number | null;
  unitPaise: number | null;
  amountPaise: number;
}
export interface PriceInput {
  card: RateCard;
  quantity: Pick<Quantity, "basis" | "quantityH">;
  /** Straight-line distance from the provider's base to the plot, in metres. */
  distanceM: number;
  /** The provider's confirmed change at acceptance (may be negative). */
  adjustmentPaise?: number;
  /** Chemical supplied by the provider. */
  chemicalPaise?: number;
  rules: PricingRules;
  paymentMode: PaymentMode;
}
export interface Price {
  lines: LineItem[];
  basePaise: number;
  travelPaise: number;
  adjustmentPaise: number;
  chemicalPaise: number;
  /** Platform fee on the base, whoever pays it. */
  platformFeePaise: number;
  platformFeeChargedTo: "PROVIDER" | "FARMER";
  taxPaise: number;
  /** What the farmer pays. */
  totalPaise: number;
  /** Due online to confirm (ONLINE_ADVANCE), rounded up; 0 for cash on completion. */
  advancePaise: number;
}

/** Distance in metres → kilometres in hundredths (10 m resolution, half-up). */
export const kmHundredths = (distanceM: number) => divRoundHalfUp(Math.round(distanceM), 10);

export function travelPaise(card: RateCard, distanceM: number): number {
  if (card.travelMode === "FLAT") return card.travelFlatPaise ?? 0;
  if (card.travelMode === "PER_KM") {
    const chargeable = Math.max(0, kmHundredths(distanceM) - card.freeRadiusKmH);
    return multiplyQuantity(chargeable, card.travelPerKmPaise ?? 0);
  }
  return 0;
}

/** The largest adjustment (either way) a provider may make at acceptance (FR-ACC-04). */
export function adjustmentLimit(basePaise: number, travel: number, tolerancePct: number): number {
  return percentOf(basePaise + travel, tolerancePct);
}

export function price(input: PriceInput): Price {
  const { card, quantity, rules } = input;
  if (quantity.basis !== card.pricingBasis)
    throw new RangeError("The quantity basis does not match the rate card");
  const adjustmentPaise = input.adjustmentPaise ?? 0;
  const chemicalPaise = input.chemicalPaise ?? 0;
  if (chemicalPaise < 0) throw new RangeError("The chemical amount cannot be negative");

  const work = multiplyQuantity(quantity.quantityH, card.ratePaise);
  const basePaise = Math.max(work, card.minChargePaise);
  const travel = travelPaise(card, input.distanceM);
  const platformFeePaise = percentOf(basePaise, rules.platformFee.pct);
  const farmerFee = rules.platformFee.chargedTo === "FARMER" ? platformFeePaise : 0;
  const taxable = basePaise + travel + adjustmentPaise + chemicalPaise + farmerFee;
  if (taxable < 0) throw new RangeError("The adjustment makes the price negative");
  const taxPaise = percentOf(taxable, rules.taxPct);
  const totalPaise = taxable + taxPaise;
  const advancePaise =
    input.paymentMode === "ONLINE_ADVANCE" ? percentOfRoundUp(totalPaise, rules.advancePct) : 0;

  const lines: LineItem[] = [
    work >= card.minChargePaise
      ? {
          code: "BASE",
          quantityH: quantity.quantityH,
          unitPaise: card.ratePaise,
          amountPaise: work,
        }
      : {
          code: "MINIMUM_CHARGE",
          quantityH: quantity.quantityH,
          unitPaise: null,
          amountPaise: basePaise,
        },
  ];
  if (travel > 0)
    lines.push({
      code: "TRAVEL",
      quantityH:
        card.travelMode === "PER_KM"
          ? Math.max(0, kmHundredths(input.distanceM) - card.freeRadiusKmH)
          : null,
      unitPaise: card.travelMode === "PER_KM" ? card.travelPerKmPaise : null,
      amountPaise: travel,
    });
  if (adjustmentPaise !== 0)
    lines.push({
      code: "ADJUSTMENT",
      quantityH: null,
      unitPaise: null,
      amountPaise: adjustmentPaise,
    });
  if (chemicalPaise > 0)
    lines.push({ code: "CHEMICAL", quantityH: null, unitPaise: null, amountPaise: chemicalPaise });
  if (farmerFee > 0)
    lines.push({ code: "PLATFORM_FEE", quantityH: null, unitPaise: null, amountPaise: farmerFee });
  if (taxPaise > 0)
    lines.push({ code: "TAX", quantityH: null, unitPaise: null, amountPaise: taxPaise });

  return {
    lines,
    basePaise,
    travelPaise: travel,
    adjustmentPaise,
    chemicalPaise,
    platformFeePaise,
    platformFeeChargedTo: rules.platformFee.chargedTo,
    taxPaise,
    totalPaise,
    advancePaise,
  };
}

/** What is still owed after the work: negative means the farmer over-paid and is refunded. */
export function balancePaise(finalPaise: number, paidOnlinePaise: number, cashPaise: number) {
  return finalPaise - paidOnlinePaise - cashPaise;
}
