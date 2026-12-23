import { z } from "zod";
import { jobOtpCodeSchema } from "../job-otp/job-otp.schema.js";

const twoDecimals = (min: number, max: number) =>
  z
    .number()
    .min(min)
    .max(max)
    .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, "Use at most two decimals.");

const workShape = {
  actualAreaAcres: twoDecimals(0.01, 1000).optional(),
  actualHours: twoDecimals(0.25, 240).optional(),
  actualDays: z.number().int().min(1).max(30).optional(),
  remarks: z.string().trim().max(1000).optional(),
};
const exactlyOneActual = (v: {
  actualAreaAcres?: number;
  actualHours?: number;
  actualDays?: number;
}) => [v.actualAreaAcres, v.actualHours, v.actualDays].filter((x) => x !== undefined).length === 1;
const oneActualIssue = {
  path: ["actualAreaAcres"],
  message: "Give the work done: area, hours or days.",
};

/** Photos the crew uploads when closing a job, per kind (before and after the work). */
export const JOB_PHOTOS_MIN = 1;
export const JOB_PHOTOS_MAX = 5;
const photoIds = z
  .array(z.uuid())
  .min(JOB_PHOTOS_MIN, "Add at least one photo.")
  .max(JOB_PHOTOS_MAX);
/**
 * The crew (the provider or the assigned operator) closes a job with the work, the before and after
 * photos (uploaded beforehand as JOB_PHOTO files) and the completion code the farmer read out.
 */
export const submitWorkSchema = z
  .strictObject({
    ...workShape,
    beforePhotoIds: photoIds,
    afterPhotoIds: photoIds,
    completionOtp: jobOtpCodeSchema,
  })
  .refine(exactlyOneActual, oneActualIssue)
  .refine(
    (v) =>
      new Set([...v.beforePhotoIds, ...v.afterPhotoIds]).size ===
      v.beforePhotoIds.length + v.afterPhotoIds.length,
    {
      path: ["afterPhotoIds"],
      message: "Use each photo only once.",
    },
  );
export type SubmitWorkRequest = z.infer<typeof submitWorkSchema>;
/** What closing a job takes on top of the work itself. */
export type CompletionProof = Pick<
  SubmitWorkRequest,
  "beforePhotoIds" | "afterPhotoIds" | "completionOtp"
>;
/** The work itself: exactly one actual, matching the booking's pricing basis (checked by the service). */
export type SubmitWorkInput = Omit<SubmitWorkRequest, keyof CompletionProof>;
/** Splits a submit-work body into the work and the proof. */
export function splitProof({
  beforePhotoIds,
  afterPhotoIds,
  completionOtp,
  ...work
}: SubmitWorkRequest): { work: SubmitWorkInput; proof: CompletionProof } {
  return { work, proof: { beforePhotoIds, afterPhotoIds, completionOtp } };
}

/** Starting a job (by the provider or the assigned operator) needs the farmer's start code. */
export const startJobSchema = z.strictObject({ otp: jobOtpCodeSchema });
export type StartJobInput = z.infer<typeof startJobSchema>;

export const disputeSchema = z.strictObject({ reason: z.string().trim().min(10).max(1000) });
export type DisputeInput = z.infer<typeof disputeSchema>;

export const cashSchema = z.strictObject({
  /** The cash taken from the farmer; must equal the balance shown. */
  amountPaise: z.number().int().min(1).max(100_000_000),
});
export type CashInput = z.infer<typeof cashSchema>;
