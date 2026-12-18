import { z } from "zod";

const twoDecimals = (min: number, max: number) =>
  z
    .number()
    .min(min)
    .max(max)
    .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, "Use at most two decimals.");

/** Exactly one actual, matching the booking's pricing basis (checked by the service). */
export const submitWorkSchema = z
  .strictObject({
    actualAreaAcres: twoDecimals(0.01, 1000).optional(),
    actualHours: twoDecimals(0.25, 240).optional(),
    actualDays: z.number().int().min(1).max(30).optional(),
    remarks: z.string().trim().max(1000).optional(),
  })
  .refine(
    (v) =>
      [v.actualAreaAcres, v.actualHours, v.actualDays].filter((x) => x !== undefined).length === 1,
    { path: ["actualAreaAcres"], message: "Give the work done: area, hours or days." },
  );
export type SubmitWorkInput = z.infer<typeof submitWorkSchema>;

export const disputeSchema = z.strictObject({ reason: z.string().trim().min(10).max(1000) });
export type DisputeInput = z.infer<typeof disputeSchema>;

export const cashSchema = z.strictObject({
  /** The cash taken from the farmer; must equal the balance shown. */
  amountPaise: z.number().int().min(1).max(100_000_000),
});
export type CashInput = z.infer<typeof cashSchema>;
