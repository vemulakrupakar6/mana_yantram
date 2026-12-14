import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { database } from "../../config/database.js";
import { AppError } from "../../common/errors/app-error.js";
import { toHundredths } from "../../common/money.js";
import {
  addDays,
  dateKeySchema,
  istDateKey,
  isoWeekday,
  slots,
  type Slot,
} from "../../common/time/ist.js";
import type { UserSummary } from "../auth/auth.types.js";
import { resolveRule } from "../cancellation-rules/cancellation-rules.service.js";
import {
  getBookingSettings,
  paymentModes,
  type BookingSettings,
} from "../settings/booking-settings.js";
import { eligibleServices, freeUnitIds } from "../search/search.repository.js";
import { planSchedule, type ScheduleProblem, type Window } from "../bookings/schedule.js";
import {
  DEFAULT_DAY_MINUTES,
  price,
  resolveQuantity,
  toRateCard,
  type PaymentMode,
  type RateCard,
} from "./pricing.js";

type Client = Prisma.TransactionClient | typeof database;
const fieldError = (field: string, message: string) =>
  new AppError(422, "VALIDATION_ERROR", message, [{ field, message }]);
const notFound = () => new AppError(404, "NOT_FOUND", "Resource not found.");

const twoDecimals = (v: number) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6;
/** Area to work, in acres (two decimals). Defaults to the plot's extent. */
export const areaSchema = z
  .number()
  .min(0.01)
  .max(1000)
  .refine(twoDecimals, "Use at most two decimals.");
export const hoursSchema = z
  .number()
  .min(0.25)
  .max(240)
  .refine(twoDecimals, "Use at most two decimals.");
export const daysSchema = z.number().int().min(1).max(30);

export const estimateSchema = z.strictObject({
  equipmentServiceId: z.uuid(),
  plotId: z.uuid(),
  areaAcres: areaSchema.optional(),
  hours: hoursSchema.optional(),
  days: daysSchema.optional(),
  date: dateKeySchema.optional(),
  slot: z.enum(slots).optional(),
  paymentMode: z.enum(paymentModes).optional(),
});
export type EstimateInput = z.infer<typeof estimateSchema>;

/* --------------------------------- shared --------------------------------- */

export interface OwnPlot {
  id: string;
  surveyNo: string;
  extentH: number;
  villageId: string;
  mandalId: string;
  districtId: string;
}
/**
 * One of the signed-in farmer's active plots. Anything else (another farmer's plot, a removed one,
 * an unknown id) gets the same field error, so plot ids cannot be probed.
 */
export async function ownPlot(client: Client, userId: string, plotId: string): Promise<OwnPlot> {
  const farmer = await client.farmer.findUnique({
    where: { userId },
    select: { id: true, status: true },
  });
  if (!farmer) throw new AppError(409, "PROFILE_REQUIRED", "Complete your farmer profile first.");
  const plot = await client.farmerPlot.findFirst({
    where: { id: plotId, farmerId: farmer.id, isActive: true },
    select: {
      id: true,
      surveyNo: true,
      extentAcres: true,
      villageId: true,
      village: { select: { mandalId: true, mandal: { select: { districtId: true } } } },
    },
  });
  if (!plot || farmer.status !== "ACTIVE") throw fieldError("plotId", "Choose one of your plots.");
  return {
    id: plot.id,
    surveyNo: plot.surveyNo,
    extentH: toHundredths(plot.extentAcres),
    villageId: plot.villageId,
    mandalId: plot.village.mandalId,
    districtId: plot.village.mandal.districtId,
  };
}

/** The bookable range (FR-BKG): not before the minimum lead time, not beyond the horizon. */
export function bookableRange(settings: BookingSettings, now = new Date()) {
  const earliestStart = new Date(now.getTime() + settings.minLeadHours * 3_600_000);
  return {
    earliestStart,
    firstDate: istDateKey(earliestStart),
    lastDate: addDays(istDateKey(now), settings.maxDaysAhead),
  };
}
export function assertBookableDate(settings: BookingSettings, date: string, now = new Date()) {
  const range = bookableRange(settings, now);
  if (date < range.firstDate || date > range.lastDate)
    throw fieldError("date", `Choose a date from ${range.firstDate} to ${range.lastDate}.`);
  return range;
}
/** Area to work: the plot's extent unless a smaller area is given. */
export function areaFor(plot: OwnPlot, areaAcres?: number) {
  if (areaAcres === undefined) return plot.extentH;
  const areaH = toHundredths(areaAcres);
  if (areaH > plot.extentH)
    throw fieldError("areaAcres", "The area cannot exceed the plot's extent.");
  return areaH;
}
export function choosePaymentMode(settings: BookingSettings, requested?: PaymentMode): PaymentMode {
  if (!requested) return settings.enabledPaymentModes[0];
  if (!settings.enabledPaymentModes.includes(requested))
    throw fieldError("paymentMode", "This payment mode is not available.");
  return requested;
}
export const pricingRules = (settings: BookingSettings) => ({
  platformFee: settings.platformFee,
  taxPct: settings.taxPct,
  advancePct: settings.advancePct,
});
/** Distance in metres rounded to 100 m and shown in km with one decimal (approximate). */
export const approxKm = (distanceM: number) => Math.round(distanceM / 100) / 10;

/* -------------------------------- estimate -------------------------------- */

/** A service a farmer may see: listable provider, active equipment, service, category and operation. */
async function listableService(client: Client, userId: string, serviceId: string) {
  const service = await client.equipmentService.findFirst({
    where: {
      id: serviceId,
      isActive: true,
      operation: { isActive: true },
      equipment: {
        status: "ACTIVE",
        category: { isActive: true },
        provider: { status: "APPROVED", userId: { not: userId } },
      },
    },
    select: {
      id: true,
      pricingBasis: true,
      ratePaise: true,
      minChargePaise: true,
      travelMode: true,
      travelFlatPaise: true,
      travelPerKmPaise: true,
      freeRadiusKm: true,
      workRateAcresPerHour: true,
      operationId: true,
      equipment: {
        select: {
          id: true,
          categoryId: true,
          providerId: true,
          provider: { select: { workingHours: true } },
        },
      },
    },
  });
  if (!service) throw notFound();
  return service;
}

/**
 * The price a farmer would pay for one service on one plot (FR-SRC-07). Booking (P2) prices through
 * this same function, so the estimate equals the charge for the same inputs and settings.
 */
export async function quote(client: Client, user: Pick<UserSummary, "id">, input: EstimateInput) {
  const settings = await getBookingSettings(client);
  const plot = await ownPlot(client, user.id, input.plotId);
  const service = await listableService(client, user.id, input.equipmentServiceId);
  const card: RateCard = toRateCard(service);
  if (input.hours !== undefined && card.pricingBasis !== "HOUR")
    throw fieldError("hours", "This service is not charged by the hour.");
  if (input.days !== undefined && card.pricingBasis !== "DAY")
    throw fieldError("days", "This service is not charged by the day.");
  if ((input.date === undefined) !== (input.slot === undefined))
    throw fieldError(input.date ? "slot" : "date", "Give both a date and a slot, or neither.");

  const paymentMode = choosePaymentMode(settings, input.paymentMode);
  const areaH = areaFor(plot, input.areaAcres);
  const hours = service.equipment.provider.workingHours;
  const range = input.date ? assertBookableDate(settings, input.date) : null;
  const day = input.date ? hours.find((h) => h.weekday === isoWeekday(input.date!)) : undefined;
  const longest = Math.max(0, ...hours.map((h) => h.endMinute - h.startMinute));
  const dayMinutes = day ? day.endMinute - day.startMinute : longest || DEFAULT_DAY_MINUTES;

  const [{ distanceM }] = await client.$queryRaw<{ distanceM: number }[]>`
    SELECT ST_Distance(p.location, fp.location)::float8 AS "distanceM"
    FROM providers p, farmer_plots fp
    WHERE p.id = ${service.equipment.providerId}::uuid AND fp.id = ${plot.id}::uuid
  `;
  const quantity = resolveQuantity(
    card,
    {
      areaH,
      hoursH: input.hours === undefined ? undefined : toHundredths(input.hours),
      days: input.days,
    },
    dayMinutes,
  );
  const breakdown = price({
    card,
    quantity,
    distanceM,
    rules: pricingRules(settings),
    paymentMode,
  });

  let availability: Availability | null = null;
  if (input.date && input.slot && range) {
    const plan = planSchedule(hours, input.date, input.slot as Slot, quantity.minutes);
    if ("problem" in plan) availability = unavailable(plan.problem);
    else if (plan.windows[0].startsAt < range.earliestStart) availability = unavailable("TOO_SOON");
    else {
      // Coverage, working hours and a free unit in the first window, exactly as search sees it.
      const [row] = await eligibleServices(
        {
          userId: user.id,
          plotId: plot.id,
          operationId: service.operationId,
          date: input.date,
          weekday: isoWeekday(input.date),
          slot: input.slot as Slot,
          earliestStart: range.earliestStart,
          serviceId: service.id,
          limit: 1,
        },
        client,
      );
      // A multi-day job needs one unit free on every day.
      const free =
        row && plan.windows.length > 1
          ? (await freeUnitIds(client, service.equipment.id, plan.windows)).length > 0
          : Boolean(row);
      availability = free
        ? {
            available: true,
            reason: null,
            startsAt: plan.windows[0].startsAt,
            endsAt: plan.windows[plan.windows.length - 1].endsAt,
            schedule: plan.windows,
          }
        : unavailable("UNAVAILABLE");
    }
  }

  const rule = await resolveRule(client, {
    categoryId: service.equipment.categoryId,
    districtId: plot.districtId,
  });
  return {
    equipmentServiceId: service.id,
    plotId: plot.id,
    distanceKm: approxKm(distanceM),
    distanceM,
    paymentMode,
    rateCard: card,
    quantity,
    price: breakdown,
    availability,
    cancellation:
      paymentMode === "CASH_ON_COMPLETION"
        ? null
        : { ruleId: rule.id, scope: rule.scope, tiers: rule.tiers },
    // Internal: used by booking creation, never returned as is.
    rule,
    settings,
    service: {
      id: service.id,
      equipmentId: service.equipment.id,
      providerId: service.equipment.providerId,
      operationId: service.operationId,
      categoryId: service.equipment.categoryId,
    },
    plot,
  };
}

export type AvailabilityReason = ScheduleProblem | "TOO_SOON" | "UNAVAILABLE";
export interface Availability {
  available: boolean;
  /** Why not, when not available. */
  reason: AvailabilityReason | null;
  startsAt: Date | null;
  endsAt: Date | null;
  /** The working windows the job would occupy (several for a multi-day job). */
  schedule: Window[];
}
const unavailable = (reason: AvailabilityReason): Availability => ({
  available: false,
  reason,
  startsAt: null,
  endsAt: null,
  schedule: [],
});

/** Public shape of an estimate (internal snapshots such as the settings are left out). */
export async function estimate(user: UserSummary, input: EstimateInput) {
  const q = await quote(database, user, input);
  return {
    equipmentServiceId: q.equipmentServiceId,
    plotId: q.plotId,
    distanceKm: q.distanceKm,
    paymentMode: q.paymentMode,
    rateCard: publicRateCard(q.rateCard),
    quantity: {
      basis: q.quantity.basis,
      value: q.quantity.quantityH / 100,
      derived: q.quantity.derived,
      estimatedMinutes: q.quantity.minutes,
    },
    price: q.price,
    availability: q.availability,
    cancellation: q.cancellation,
  };
}
export const publicRateCard = (card: RateCard) => ({
  pricingBasis: card.pricingBasis,
  ratePaise: card.ratePaise,
  minChargePaise: card.minChargePaise,
  travelMode: card.travelMode,
  travelFlatPaise: card.travelFlatPaise,
  travelPerKmPaise: card.travelPerKmPaise,
  freeRadiusKm: card.freeRadiusKmH / 100,
  workRateAcresPerHour: card.workRateH / 100,
});
