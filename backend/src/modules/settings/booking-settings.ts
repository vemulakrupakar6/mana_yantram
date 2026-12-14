import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { database } from "../../config/database.js";
import { logger } from "../../config/logger.js";
import { audit } from "../auth/auth.repository.js";
import type { RequestDetails, UserSummary } from "../auth/auth.types.js";

/**
 * Operational booking rules (implementation plan §5.1). Stored as one JSON value under
 * app_settings key "booking"; every booking snapshots the values it used, so editing them never
 * changes an existing booking.
 */
export const BOOKING_SETTINGS_KEY = "booking";
export const paymentModes = ["ONLINE_ADVANCE", "CASH_ON_COMPLETION"] as const;

const int = (min: number, max: number) => z.number().int().min(min).max(max);
const twoDecimals = (min: number, max: number) =>
  z
    .number()
    .min(min)
    .max(max)
    .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, "Use at most two decimals.");
const weight = twoDecimals(0, 1);

export const bookingSettingsSchema = z
  .strictObject({
    acceptWindowMinutes: int(15, 1440),
    acceptBeforeSlotMinutes: int(0, 720),
    paymentWindowMinutes: int(15, 1440),
    advancePct: int(1, 100),
    enabledPaymentModes: z
      .array(z.enum(paymentModes))
      .min(1)
      .refine((modes) => new Set(modes).size === modes.length, "Each mode only once."),
    allowCashBalance: z.boolean(),
    priceTolerancePct: int(0, 50),
    maxOpenRequestsPerPlotOperationDate: int(1, 10),
    minLeadHours: int(0, 168),
    maxDaysAhead: int(1, 180),
    rescheduleExpiryHours: int(1, 72),
    maxReschedules: int(0, 5),
    actualAreaMaxOverPct: int(0, 100),
    autoCompleteHours: int(12, 720).nullable(),
    platformFee: z.strictObject({
      pct: twoDecimals(0, 30),
      chargedTo: z.enum(["PROVIDER", "FARMER"]),
    }),
    taxPct: twoDecimals(0, 28),
    rankingWeights: z
      .strictObject({ distance: weight, price: weight, completion: weight, rating: weight })
      .refine(
        (w) => Math.abs(w.distance + w.price + w.completion + w.rating - 1) < 0.001,
        "The ranking weights must add up to 1.",
      ),
  })
  .superRefine((value, ctx) => {
    if (value.minLeadHours > value.maxDaysAhead * 24)
      ctx.addIssue({
        code: "custom",
        path: ["minLeadHours"],
        message: "The minimum lead time must be shorter than the booking horizon.",
      });
  });
export type BookingSettings = z.infer<typeof bookingSettingsSchema>;

export const defaultBookingSettings: BookingSettings = {
  acceptWindowMinutes: 120,
  acceptBeforeSlotMinutes: 60,
  paymentWindowMinutes: 120,
  advancePct: 30,
  enabledPaymentModes: ["ONLINE_ADVANCE", "CASH_ON_COMPLETION"],
  allowCashBalance: true,
  priceTolerancePct: 10,
  maxOpenRequestsPerPlotOperationDate: 1,
  minLeadHours: 12,
  maxDaysAhead: 60,
  rescheduleExpiryHours: 12,
  maxReschedules: 2,
  actualAreaMaxOverPct: 20,
  autoCompleteHours: null,
  platformFee: { pct: 0, chargedTo: "PROVIDER" },
  taxPct: 0,
  rankingWeights: { distance: 0.4, price: 0.3, completion: 0.3, rating: 0 },
};

type Client = Prisma.TransactionClient | typeof database;

/**
 * Current settings: the stored value over the defaults. Stored values are validated on write; if
 * a stored value no longer parses (e.g. after a schema change) the defaults are used and the
 * problem is logged, so bookings never run on half-valid rules.
 */
export async function getBookingSettings(client: Client = database): Promise<BookingSettings> {
  const row = await client.appSetting.findUnique({ where: { key: BOOKING_SETTINGS_KEY } });
  if (!row) return defaultBookingSettings;
  const parsed = bookingSettingsSchema.safeParse({
    ...defaultBookingSettings,
    ...(row.value as object),
  });
  if (parsed.success) return parsed.data;
  logger.error(
    { issues: parsed.error.issues.map((i) => i.path.join(".")) },
    "Stored booking settings are invalid; using defaults",
  );
  return defaultBookingSettings;
}

export async function readForAdmin() {
  const row = await database.appSetting.findUnique({
    where: { key: BOOKING_SETTINGS_KEY },
    select: { updatedAt: true, updatedById: true },
  });
  return {
    settings: await getBookingSettings(),
    defaults: defaultBookingSettings,
    updatedAt: row?.updatedAt ?? null,
  };
}

export async function update(user: UserSummary, input: BookingSettings, details: RequestDetails) {
  await database.$transaction(async (tx) => {
    const before = await getBookingSettings(tx);
    const changed = (Object.keys(input) as (keyof BookingSettings)[]).filter(
      (key) => JSON.stringify(before[key]) !== JSON.stringify(input[key]),
    );
    const value = input as unknown as Prisma.InputJsonObject;
    await tx.appSetting.upsert({
      where: { key: BOOKING_SETTINGS_KEY },
      create: { key: BOOKING_SETTINGS_KEY, value, updatedById: user.id },
      update: { value, updatedById: user.id },
    });
    await audit(tx, details, "BOOKING_SETTINGS_UPDATED", user.id, {
      entityType: "setting",
      metadata: { key: BOOKING_SETTINGS_KEY, changed },
    });
  });
  return readForAdmin();
}
