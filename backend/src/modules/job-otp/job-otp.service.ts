import { randomInt } from "node:crypto";
import type { JobOtpPurpose, Prisma } from "@prisma/client";
import { AppError } from "../../common/errors/app-error.js";
import { istInstant } from "../../common/time/ist.js";
import { database } from "../../config/database.js";
import { signWithCurrentKey, verifyMac } from "../../utils/hmac.js";
import { audit } from "../auth/auth.repository.js";
import type { RequestDetails, UserSummary } from "../auth/auth.types.js";
import { dateKeyOf, type LockedBooking } from "../bookings/bookings.repository.js";
import { activeAssignments, conflict, lockFor } from "../scheduling/reservations.js";
import { deliverOtp } from "./otp-delivery.js";

/**
 * Job codes: the farmer reads a six-digit code to whoever works the job (the assigned operator or
 * the provider themselves), who must enter it to start the job and another to close it. The server makes the code; only a keyed HMAC of it is kept, so neither
 * the database, the audit log, the logs nor a stored idempotency response ever holds it. It is
 * returned once, to the farmer who asked for it.
 *
 * A code lives `OTP_TTL_MS`, can be tried `MAX_ATTEMPTS` times and works once; the farmer can
 * issue a new one at any time, which replaces the old one.
 */
type Tx = Prisma.TransactionClient;
export const OTP_TTL_MS = 15 * 60_000;
export const MAX_ATTEMPTS = 5;

const REQUIRED_STATUS = { START: "SCHEDULED", COMPLETE: "IN_PROGRESS" } as const;

/** Binds the code to its booking and purpose, so a stored value cannot be moved to another row. */
const message = (bookingId: string, purpose: JobOtpPurpose, code: string) =>
  `${bookingId}|${purpose}|${code}`;
const newCode = () => String(randomInt(0, 1_000_000)).padStart(6, "0");

/** The farmer asks for a code for the next step of a job that has a crew assigned. */
export async function issueJobOtp(
  user: UserSummary,
  id: string,
  purpose: JobOtpPurpose,
  details: RequestDetails,
) {
  const now = new Date();
  const code = newCode();
  const expiresAt = new Date(now.getTime() + OTP_TTL_MS);
  const booking = await database.$transaction(async (tx) => {
    const booking = await lockFor(tx, id, user, "FARMER");
    if (booking.status !== REQUIRED_STATUS[purpose])
      throw new AppError(409, "INVALID_STATE", "A code is not needed for this booking now.");
    const crew = (await activeAssignments(tx, id))[0];
    if (!crew || (!crew.operatorId && !crew.selfOperated))
      throw new AppError(409, "INVALID_STATE", "No one is assigned to work this job yet.");
    if (purpose === "START" && now < istInstant(dateKeyOf(booking.preferredDate)))
      throw conflict("TOO_EARLY_TO_START", "The job can be started on the booked day.");
    const mac = signWithCurrentKey("job-otp", message(id, purpose, code));
    await tx.jobOtp.upsert({
      where: { bookingId_purpose: { bookingId: id, purpose } },
      create: { bookingId: id, purpose, codeMac: mac.mac, keyId: mac.keyId, expiresAt },
      update: {
        codeMac: mac.mac,
        keyId: mac.keyId,
        issuedAt: now,
        expiresAt,
        attempts: 0,
        consumedAt: null,
      },
    });
    await audit(tx, details, "JOB_OTP_ISSUED", user.id, {
      entityType: "booking",
      entityId: id,
      metadata: { purpose },
    });
    return booking;
  });
  const farmer = await database.user.findUniqueOrThrow({
    where: { id: user.id },
    select: { mobile: true },
  });
  await deliverOtp({
    bookingId: id,
    bookingNo: booking.bookingNo,
    purpose,
    code,
    expiresAt,
    farmerUserId: user.id,
    farmerMobile: farmer.mobile ?? "",
  });
  return { purpose, code, expiresAt };
}

/**
 * Checks the code the crew entered, inside the caller's transaction (so a code is used up only
 * if the step it unlocks succeeds). Call it after the cheap checks and before any write.
 *
 * - No usable code (never issued, used, expired, too many tries): throws 422 OTP_NOT_ACTIVE.
 * - Wrong code: counts the attempt and returns false. The caller must still COMMIT, so the count
 *   is kept, and then throw `otpInvalid()`; nothing else may have been written.
 * - Right code: marks it used and returns true.
 */
export async function verifyJobOtp(
  tx: Tx,
  booking: Pick<LockedBooking, "id">,
  purpose: JobOtpPurpose,
  code: string | undefined,
  now = new Date(),
) {
  if (!code) throw otpField("Enter the 6-digit code from the farmer.");
  await tx.$queryRaw`
    SELECT 1 FROM job_otps WHERE booking_id = ${booking.id}::uuid AND purpose = ${purpose}::"JobOtpPurpose" FOR UPDATE`;
  const row = await tx.jobOtp.findUnique({
    where: { bookingId_purpose: { bookingId: booking.id, purpose } },
  });
  if (!row || row.consumedAt || row.expiresAt <= now || row.attempts >= MAX_ATTEMPTS)
    throw new AppError(
      422,
      "OTP_NOT_ACTIVE",
      "The code has expired or was already used. Ask the farmer for a new one.",
      [{ field: "otp", message: "Ask the farmer for a new code." }],
    );
  if (!verifyMac("job-otp", message(booking.id, purpose, code), row.keyId, row.codeMac)) {
    await tx.jobOtp.update({
      where: { bookingId_purpose: { bookingId: booking.id, purpose } },
      data: { attempts: { increment: 1 } },
    });
    return false;
  }
  await tx.jobOtp.update({
    where: { bookingId_purpose: { bookingId: booking.id, purpose } },
    data: { consumedAt: now },
  });
  return true;
}

export const otpInvalid = () =>
  new AppError(422, "OTP_INVALID", "That code is not correct.", [
    { field: "otp", message: "That code is not correct." },
  ]);
const otpField = (text: string) =>
  new AppError(422, "VALIDATION_ERROR", text, [{ field: "otp", message: text }]);

/**
 * For the farmer's booking screen: whether a code can be asked for now and whether one is still
 * live. Never includes the code.
 */
export async function jobOtpSummary(row: {
  id: string;
  status: string;
  preferredDate: Date;
  assignments: { operator: unknown; selfOperated: boolean }[];
}) {
  const purpose = (Object.keys(REQUIRED_STATUS) as JobOtpPurpose[]).find(
    (p) => REQUIRED_STATUS[p] === row.status,
  );
  const crew = row.assignments[0];
  if (!purpose || !crew || (crew.operator == null && !crew.selfOperated)) return null;
  const now = new Date();
  const otp = await database.jobOtp.findUnique({
    where: { bookingId_purpose: { bookingId: row.id, purpose } },
    select: { expiresAt: true, consumedAt: true, attempts: true },
  });
  const live = otp && !otp.consumedAt && otp.expiresAt > now && otp.attempts < MAX_ATTEMPTS;
  return {
    purpose,
    canIssue: purpose === "COMPLETE" || now >= istInstant(dateKeyOf(row.preferredDate)),
    activeUntil: live ? otp.expiresAt : null,
  };
}
