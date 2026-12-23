import { z } from "zod";

export const jobOtpPurposes = ["START", "COMPLETE"] as const;
export const issueJobOtpSchema = z.strictObject({ purpose: z.enum(jobOtpPurposes) });
export type IssueJobOtpInput = z.infer<typeof issueJobOtpSchema>;

/** What the operator types: the six digits the farmer read out. */
export const jobOtpCodeSchema = z.string().regex(/^\d{6}$/, "Enter the 6-digit code.");
