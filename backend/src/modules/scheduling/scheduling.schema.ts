import { z } from "zod";
import { daysBetween, dateKeySchema, slots } from "../../common/time/ist.js";

export const assignSchema = z
  .strictObject({
    /** One of the provider's operators allowed on this machine… */
    operatorId: z.uuid().optional(),
    /** …or the provider works the job themselves. */
    selfOperated: z.literal(true).optional(),
    /** Move the reservation to this unit of the same machine (unit swap). */
    unitId: z.uuid().optional(),
  })
  .refine((v) => Boolean(v.operatorId) !== Boolean(v.selfOperated), {
    path: ["operatorId"],
    message: "Choose an operator, or say you will operate the machine yourself.",
  });
export type AssignInput = z.infer<typeof assignSchema>;

export const rescheduleSchema = z.strictObject({
  date: dateKeySchema,
  slot: z.enum(slots),
  reason: z.string().trim().min(3).max(500),
  /** Bad weather: once accepted, a later cancellation carries no fee. */
  weather: z.boolean().default(false),
});
export type RescheduleInput = z.infer<typeof rescheduleSchema>;

export const respondSchema = z.strictObject({
  accept: z.boolean(),
  note: z.string().trim().max(500).optional(),
});
export type RespondInput = z.infer<typeof respondSchema>;

export const MAX_CALENDAR_DAYS = 31;
export const calendarSchema = z
  .object({ from: dateKeySchema, to: dateKeySchema, unitId: z.uuid().optional() })
  .refine((q) => q.to >= q.from, { path: ["to"], message: "The end date is before the start." })
  .refine((q) => daysBetween(q.from, q.to) < MAX_CALENDAR_DAYS, {
    path: ["to"],
    message: `Show at most ${MAX_CALENDAR_DAYS} days at a time.`,
  });
export type CalendarQuery = z.infer<typeof calendarSchema>;

export const operatorJobsSchema = z.object({
  bucket: z.enum(["upcoming", "past"]).default("upcoming"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});
export type OperatorJobsQuery = z.infer<typeof operatorJobsSchema>;
