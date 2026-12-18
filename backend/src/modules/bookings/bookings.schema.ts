import { z } from "zod";
import { dateKeySchema, slots } from "../../common/time/ist.js";
import { paymentModes } from "../settings/booking-settings.js";
import { areaSchema, daysSchema, hoursSchema } from "../pricing/pricing.service.js";
import { buckets } from "./booking-machine.js";

const reason = z.string().trim().min(3).max(500);

export const createBookingSchema = z.strictObject({
  equipmentServiceId: z.uuid(),
  plotId: z.uuid(),
  cropId: z.uuid().optional(),
  areaAcres: areaSchema.optional(),
  hours: hoursSchema.optional(),
  days: daysSchema.optional(),
  date: dateKeySchema,
  slot: z.enum(slots),
  chemicalBy: z.enum(["FARMER", "PROVIDER", "NOT_APPLICABLE"]).default("NOT_APPLICABLE"),
  instructions: z.string().trim().max(500).optional(),
  paymentMode: z.enum(paymentModes),
});
export type CreateBookingInput = z.infer<typeof createBookingSchema>;

export const cancelSchema = z.strictObject({ reason });
export const providerCancelSchema = z.strictObject({
  reason,
  /** Weather makes the provider unable to work: the farmer's fee is waived. */
  weather: z.boolean().default(false),
});
const MAX_PAISE = 100_000_000; // ₹10 lakh, far above any single job
export const acceptSchema = z.strictObject({
  /** The provider's confirmed change to the price (FR-ACC-04), within the tolerance. */
  adjustmentPaise: z.number().int().min(-MAX_PAISE).max(MAX_PAISE).default(0),
  /** Only when the farmer asked the provider to supply the chemical. */
  chemicalPaise: z.number().int().min(0).max(MAX_PAISE).default(0),
  /** Reserve this unit; otherwise the first free unit is reserved. */
  unitId: z.uuid().optional(),
  note: z.string().trim().max(500).optional(),
});
export type AcceptInput = z.infer<typeof acceptSchema>;
export const rejectSchema = z
  .strictObject({
    reasonCode: z.string().trim().min(2).max(40),
    note: z.string().trim().min(3).max(500).optional(),
  })
  .refine((v) => v.reasonCode !== "OTHER" || Boolean(v.note), {
    path: ["note"],
    message: "Explain the reason.",
  });
export const listSchema = z.object({
  bucket: z
    .enum(Object.keys(buckets) as [keyof typeof buckets, ...(keyof typeof buckets)[]])
    .optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});
export type ListQuery = z.infer<typeof listSchema>;

export const adminListSchema = z.object({
  status: z
    .enum([
      "REQUESTED",
      "AWAITING_ADVANCE",
      "CONFIRMED",
      "SCHEDULED",
      "IN_PROGRESS",
      "WORK_SUBMITTED",
      "COMPLETED",
      "CLOSED",
      "DISPUTED",
      "REJECTED",
      "EXPIRED",
      "CANCELLED",
    ])
    .optional(),
  districtId: z.uuid().optional(),
  from: dateKeySchema.optional(),
  to: dateKeySchema.optional(),
  bookingNo: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9-]{3,30}$/, "Use the booking number, e.g. MY-T001-261207-00001.")
    .optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});
export type AdminListQuery = z.infer<typeof adminListSchema>;
