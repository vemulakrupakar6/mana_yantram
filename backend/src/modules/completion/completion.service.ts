import type { BookingActor, PricingBasis, Prisma } from "@prisma/client";
import { database } from "../../config/database.js";
import { logger } from "../../config/logger.js";
import { istInstant } from "../../common/time/ist.js";
import { audit } from "../auth/auth.repository.js";
import type { RequestDetails, UserSummary } from "../auth/auth.types.js";
import { notify, type NotifyInput } from "../notifications/notifications.service.js";
import { createCancellationRefunds, sendRefundsFor } from "../payments/payments.service.js";
import { price, type Price } from "../pricing/pricing.js";
import { assertTransition } from "../bookings/booking-machine.js";
import {
  bumpStats,
  dateKeyOf,
  lockBooking,
  notFound,
  priceSnapshotOf,
  recordEvent,
  releaseAssignments,
  systemDetails,
  updateBooking,
  type LockedBooking,
  type PriceSnapshot,
} from "../bookings/bookings.repository.js";
import { withdrawPendingReschedules } from "../scheduling/reschedule.service.js";
import { conflict, invalid, lockFor } from "../scheduling/reservations.js";
import { balanceDue, closeIfSettled } from "./settlement.js";
import { attachFile, present } from "../files/files.service.js";
import { otpInvalid, verifyJobOtp } from "../job-otp/job-otp.service.js";
import { JOB_PHOTOS_MAX, JOB_PHOTOS_MIN } from "./completion.schema.js";
import type {
  CashInput,
  CompletionProof,
  DisputeInput,
  SubmitWorkInput,
} from "./completion.schema.js";

/**
 * Completion (implementation plan §11, FR-EXE reduced): the crew starts the job and submits the
 * actual work, the final bill is computed from the booking's snapshot, the farmer confirms (or the
 * system after `autoCompleteHours`, if enabled) or disputes, and the balance is paid online or in
 * cash. The booking closes once nothing is due. Every job is also proven on site, whoever works it
 * (the provider or the assigned operator): the farmer's start code to begin, and before/after photos
 * plus the farmer's completion code to close. No GPS or offline mode.
 */
type Tx = Prisma.TransactionClient;
type Crew = "PROVIDER" | "OPERATOR";
const BATCH = 100;

/** The snapshot as completion extends it. */
export interface CompletedSnapshot extends PriceSnapshot {
  finalPrice?: Price;
  finalQuantity?: { basis: PricingBasis; quantityH: number };
}
const snapshotOf = (b: { priceSnapshot: Prisma.JsonValue }) =>
  priceSnapshotOf(b) as CompletedSnapshot;

/** Work may start from the start of the booked day (IST). */
export const startableFrom = (b: { preferredDate: Date }) => istInstant(dateKeyOf(b.preferredDate));

/** The largest actual quantity accepted, in hundredths of the basis unit. */
export function actualLimitH(snap: PriceSnapshot) {
  return Math.floor((snap.quantity.quantityH * (100 + snap.settings.actualAreaMaxOverPct)) / 100);
}

/** Cash for the balance is accepted for cash bookings, and for online ones when allowed. */
export const cashAllowed = (b: { paymentMode: string; priceSnapshot: Prisma.JsonValue }) =>
  b.paymentMode === "CASH_ON_COMPLETION" || priceSnapshotOf(b).settings.allowCashBalance;

/** Locks the booking for its provider, or for the operator assigned to it now; else a 404. */
async function lockForCrew(tx: Tx, id: string, user: UserSummary, role: Crew) {
  if (role === "PROVIDER") return lockFor(tx, id, user, "PROVIDER");
  const booking = await lockBooking(tx, id);
  const assigned =
    booking &&
    (await tx.jobAssignment.count({
      where: { bookingId: id, status: "ACTIVE", operator: { userId: user.id } },
    })) > 0;
  if (!booking || !assigned) throw notFound();
  return booking;
}
const bookingNotice = (
  booking: LockedBooking,
  userIds: string[],
  event: NotifyInput["event"],
  params: NotifyInput["params"] = {},
): NotifyInput[] =>
  [...new Set(userIds)].map((userId) => ({
    userId,
    event,
    params: { bookingNo: booking.bookingNo, ...params },
    entityType: "booking",
    entityId: booking.id,
  }));

/* ----------------------------------- start ----------------------------------- */

/**
 * FR-EXE-04 (reduced): the assigned operator or the provider starts the job on the booked day, with
 * the start code the farmer issued.
 */
export async function startJob(
  user: UserSummary,
  id: string,
  role: Crew,
  details: RequestDetails,
  startOtp: string,
) {
  const now = new Date();
  const wrongCode = await database.$transaction(async (tx) => {
    const booking = await lockForCrew(tx, id, user, role);
    const to = assertTransition(booking.status, "start", role, booking);
    if (now < startableFrom(booking))
      throw conflict("TOO_EARLY_TO_START", "The job can be started on the booked day.");
    if (!(await verifyJobOtp(tx, booking, "START", startOtp, now))) return true;
    await withdrawPendingReschedules(tx, id, now);
    await updateBooking(tx, booking, { status: to, startedAt: now });
    await recordEvent(tx, {
      bookingId: id,
      action: "start",
      fromStatus: booking.status,
      toStatus: to,
      actorUserId: user.id,
      actorRole: role,
    });
    await audit(tx, details, "JOB_STARTED", user.id, {
      entityType: "booking",
      entityId: id,
      metadata: { otpVerified: true },
    });
    await notify(
      tx,
      bookingNotice(
        booking,
        role === "OPERATOR"
          ? [booking.farmer.userId, booking.provider.userId]
          : [booking.farmer.userId],
        "JOB_STARTED",
      ),
    );
    return false;
  });
  // A wrong code is counted inside the transaction (which committed); the caller is told now.
  if (wrongCode) throw otpInvalid();
}

/* -------------------------------- submit work -------------------------------- */

const basisField = {
  ACRE: "actualAreaAcres",
  HOUR: "actualHours",
  DAY: "actualDays",
} as const satisfies Record<PricingBasis, keyof SubmitWorkInput>;

/**
 * FR-EXE-05/06 (reduced): the crew records the work actually done (in the booking's pricing unit,
 * at most `actualAreaMaxOverPct` above what was booked). The final bill is priced from the
 * booking's snapshot (rate card, distance, rules) with the confirmed adjustment and chemical.
 */
export async function submitWork(
  user: UserSummary,
  id: string,
  role: Crew,
  input: SubmitWorkInput,
  details: RequestDetails,
  proof: CompletionProof,
) {
  const now = new Date();
  const wrongCode = await database.$transaction(async (tx) => {
    const booking = await lockForCrew(tx, id, user, role);
    const to = assertTransition(booking.status, "submitWork", role, booking);
    const snap = snapshotOf(booking);
    const basis = booking.pricingBasis;
    const field = basisField[basis];
    const value = input[field];
    if (value === undefined)
      throw invalid(
        field,
        basis === "ACRE"
          ? "Give the area worked."
          : basis === "HOUR"
            ? "Give the hours worked."
            : "Give the days worked.",
      );
    const quantityH = Math.round(value * 100);
    const limit = actualLimitH(snap);
    if (quantityH > limit)
      throw invalid(field, `At most ${limit / 100} can be recorded for this booking.`);
    let finalPrice: Price;
    try {
      finalPrice = price({
        card: snap.card,
        quantity: { basis, quantityH },
        distanceM: snap.distanceM,
        adjustmentPaise: booking.adjustmentPaise,
        chemicalPaise: booking.chemicalPaise,
        rules: snap.rules,
        paymentMode: booking.paymentMode,
      });
    } catch (error) {
      if (error instanceof RangeError)
        throw invalid(field, "With the agreed price change this amount of work cannot be billed.");
      throw error;
    }
    if (!(await verifyJobOtp(tx, booking, "COMPLETE", proof.completionOtp, now))) return true;
    await attachJobPhotos(tx, user, id, proof);
    const hours = snap.settings.autoCompleteHours;
    await updateBooking(tx, booking, {
      status: to,
      workSubmittedAt: now,
      actualAreaAcres: basis === "ACRE" ? (quantityH / 100).toFixed(2) : null,
      actualHours: basis === "HOUR" ? (quantityH / 100).toFixed(2) : null,
      actualDays: basis === "DAY" ? quantityH / 100 : null,
      workRemarks: input.remarks || null,
      finalAmountPaise: finalPrice.totalPaise,
      autoCompleteAt: hours ? new Date(now.getTime() + hours * 3_600_000) : null,
      priceSnapshot: {
        ...snap,
        finalPrice,
        finalQuantity: { basis, quantityH },
      } as unknown as Prisma.InputJsonObject,
    });
    await recordEvent(tx, {
      bookingId: id,
      action: "submitWork",
      fromStatus: booking.status,
      toStatus: to,
      actorUserId: user.id,
      actorRole: role,
      reason: input.remarks || null,
      meta: { basis, quantityH, finalPaise: finalPrice.totalPaise, ...proofMeta(proof) },
    });
    await audit(tx, details, "WORK_SUBMITTED", user.id, {
      entityType: "booking",
      entityId: id,
      metadata: { basis, quantityH, finalPaise: finalPrice.totalPaise, ...proofMeta(proof) },
    });
    await notify(
      tx,
      bookingNotice(
        booking,
        role === "OPERATOR"
          ? [booking.farmer.userId, booking.provider.userId]
          : [booking.farmer.userId],
        "WORK_SUBMITTED",
        { amountPaise: finalPrice.totalPaise },
      ),
    );
    return false;
  });
  if (wrongCode) throw otpInvalid();
}

/** Counts only; the code itself never goes into the timeline or the audit log. */
const proofMeta = (proof: CompletionProof) => ({
  otpVerified: true,
  photos: { before: proof.beforePhotoIds.length, after: proof.afterPhotoIds.length },
});

/** Claims the crew's uploaded files for this booking and records which are before and after. */
async function attachJobPhotos(
  tx: Tx,
  user: UserSummary,
  bookingId: string,
  proof: CompletionProof,
) {
  const groups = [
    ["BEFORE", proof.beforePhotoIds],
    ["AFTER", proof.afterPhotoIds],
  ] as const;
  for (const [kind, ids] of groups)
    for (const [sortOrder, fileId] of ids.entries()) {
      await attachFile(tx, {
        fileId,
        userId: user.id,
        bucket: "JOB_PHOTO",
        entityType: "booking",
        entityId: bookingId,
      });
      await tx.jobPhoto.create({ data: { fileId, bookingId, kind, sortOrder } });
    }
}

/** The job photos as a booking view selects them. */
export const jobPhotosSelect = {
  orderBy: [{ kind: "asc" }, { sortOrder: "asc" }],
  select: {
    kind: true,
    file: {
      select: { id: true, originalName: true, mimeType: true, sizeBytes: true, bucket: true },
    },
  },
} satisfies Prisma.Booking$jobPhotosArgs;
type JobPhotoRow = Prisma.JobPhotoGetPayload<{ select: (typeof jobPhotosSelect)["select"] }>;

/** What closing a job takes (the photo limits) and the photos recorded for it. */
export function jobProof(photos: JobPhotoRow[]) {
  return {
    proof: { photosMin: JOB_PHOTOS_MIN, photosMax: JOB_PHOTOS_MAX },
    photos: {
      before: photos.filter((p) => p.kind === "BEFORE").map((p) => present(p.file)),
      after: photos.filter((p) => p.kind === "AFTER").map((p) => present(p.file)),
    },
  };
}

/* -------------------------------- completion --------------------------------- */

/**
 * WORK_SUBMITTED → COMPLETED (farmer confirms, or auto-complete): the units are freed, and the
 * money is settled: a balance is due, nothing is due (closed at once), or the over-paid advance is
 * refunded. Returns whether refunds were created (sent after commit).
 */
async function completeLocked(
  tx: Tx,
  booking: LockedBooking,
  input: {
    action: "confirm" | "autoComplete";
    actor: BookingActor;
    actorUserId?: string;
    details: RequestDetails;
    now: Date;
  },
) {
  const to = assertTransition(booking.status, input.action, input.actor, booking);
  const balance = (await balanceDue(tx, booking)) ?? 0;
  await updateBooking(tx, booking, {
    status: to,
    completedAt: input.now,
    autoCompleteAt: null,
    paymentStatus: balance > 0 ? "BALANCE_DUE" : balance < 0 ? "REFUND_PENDING" : "PAID",
  });
  await releaseAssignments(tx, booking.id, "COMPLETED");
  if (balance < 0)
    await createCancellationRefunds(tx, booking, -balance, "OVERPAID_ADVANCE", {
      finalPaise: booking.finalAmountPaise,
      paidOnlinePaise: booking.paidOnlinePaise,
    });
  await bumpStats(tx, booking.providerId, "completed");
  await recordEvent(tx, {
    bookingId: booking.id,
    action: input.action,
    fromStatus: booking.status,
    toStatus: to,
    actorUserId: input.actorUserId,
    actorRole: input.actor,
    meta: { balancePaise: balance },
  });
  await audit(tx, input.details, "BOOKING_COMPLETED", input.actorUserId, {
    entityType: "booking",
    entityId: booking.id,
    metadata: { by: input.actor, balancePaise: balance },
  });
  const messages = bookingNotice(
    booking,
    input.actor === "SYSTEM"
      ? [booking.farmer.userId, booking.provider.userId]
      : [booking.provider.userId],
    "BOOKING_COMPLETED",
  );
  if (balance > 0)
    messages.push(
      ...bookingNotice(booking, [booking.farmer.userId], "BALANCE_DUE", { amountPaise: balance }),
    );
  if (balance < 0)
    messages.push(
      ...bookingNotice(booking, [booking.farmer.userId], "REFUND_INITIATED", {
        amountPaise: -balance,
      }),
    );
  await notify(tx, messages);
  if (balance === 0) await closeIfSettled(tx, booking.id, input.details, input.now);
  return balance < 0;
}

/** FR-EXE-07: the farmer confirms the work and the final bill. */
export async function confirmCompletion(user: UserSummary, id: string, details: RequestDetails) {
  const refunds = await database.$transaction(async (tx) => {
    const booking = await lockFor(tx, id, user, "FARMER");
    return completeLocked(tx, booking, {
      action: "confirm",
      actor: "FARMER",
      actorUserId: user.id,
      details,
      now: new Date(),
    });
  });
  if (refunds) await sendRefundsFor(id);
}

/** Auto-completes one booking if its time has come (skips it while someone else holds it). */
export async function autoCompleteDue(id: string, now = new Date(), details = systemDetails()) {
  const refunds = await database.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM bookings WHERE id = ${id}::uuid AND status = 'WORK_SUBMITTED'
        AND auto_complete_at <= ${now}::timestamptz
      FOR UPDATE SKIP LOCKED`;
    if (rows.length === 0) return null;
    const booking = (await lockBooking(tx, id))!;
    return completeLocked(tx, booking, { action: "autoComplete", actor: "SYSTEM", details, now });
  });
  if (refunds) await sendRefundsFor(id);
  return refunds !== null;
}

/** Scheduler task (only does anything when auto-complete is switched on in the settings). */
export async function autoComplete(now = new Date()) {
  const due = await database.booking.findMany({
    where: { status: "WORK_SUBMITTED", autoCompleteAt: { lte: now } },
    orderBy: { autoCompleteAt: "asc" },
    take: BATCH,
    select: { id: true },
  });
  let changed = 0;
  for (const { id } of due) {
    try {
      if (await autoCompleteDue(id, now)) changed++;
    } catch (error) {
      logger.error(
        { bookingId: id, error: error instanceof Error ? error.message : String(error) },
        "Could not auto-complete a booking",
      );
    }
  }
  return changed;
}

/* ---------------------------------- disputes ---------------------------------- */

/** The farmer disagrees with the submitted work or bill. The booking is parked (D6). */
export async function disputeWork(
  user: UserSummary,
  id: string,
  input: DisputeInput,
  details: RequestDetails,
) {
  await database.$transaction(async (tx) => {
    const booking = await lockFor(tx, id, user, "FARMER");
    const to = assertTransition(booking.status, "dispute", "FARMER", booking);
    await parkDisputed(tx, booking, to, "dispute", user.id, input.reason, details);
  });
}

/** The farmer says the cash the provider recorded was not paid. */
export async function disputeCash(
  user: UserSummary,
  id: string,
  input: DisputeInput,
  details: RequestDetails,
) {
  await database.$transaction(async (tx) => {
    const booking = await lockFor(tx, id, user, "FARMER");
    if (booking.paymentStatus !== "CASH_RECORDED")
      throw conflict("INVALID_STATE", "No cash payment is waiting for your confirmation.");
    const to = assertTransition(booking.status, "disputeCash", "FARMER", booking);
    await parkDisputed(tx, booking, to, "disputeCash", user.id, input.reason, details);
  });
}

async function parkDisputed(
  tx: Tx,
  booking: LockedBooking,
  to: LockedBooking["status"],
  action: "dispute" | "disputeCash",
  userId: string,
  reason: string,
  details: RequestDetails,
) {
  await updateBooking(tx, booking, { status: to, disputeReason: reason, autoCompleteAt: null });
  await releaseAssignments(tx, booking.id, "DISPUTED");
  await recordEvent(tx, {
    bookingId: booking.id,
    action,
    fromStatus: booking.status,
    toStatus: to,
    actorUserId: userId,
    actorRole: "FARMER",
    reason,
  });
  await audit(tx, details, "BOOKING_DISPUTED", userId, {
    entityType: "booking",
    entityId: booking.id,
    metadata: { action },
  });
  await notify(tx, bookingNotice(booking, [booking.provider.userId], "DISPUTE_RAISED"));
}

/* ------------------------------------ cash ------------------------------------ */

/** The provider records the balance received in cash; the farmer then confirms it. */
export async function recordCash(
  user: UserSummary,
  id: string,
  input: CashInput,
  details: RequestDetails,
) {
  const now = new Date();
  await database.$transaction(async (tx) => {
    const booking = await lockFor(tx, id, user, "PROVIDER");
    if (booking.status !== "COMPLETED" || booking.paymentStatus !== "BALANCE_DUE")
      throw conflict("INVALID_STATE", "No balance is due on this booking.");
    if (!cashAllowed(booking))
      throw conflict("CASH_NOT_ALLOWED", "The balance of this booking is paid online.");
    const due = (await balanceDue(tx, booking)) ?? 0;
    if (input.amountPaise !== due)
      throw invalid(
        "amountPaise",
        `Record the full balance of ${(due / 100).toFixed(2)} rupees received in cash.`,
      );
    // A pending online payment for the balance is no longer wanted; a late capture is refunded.
    await tx.paymentOrder.updateMany({
      where: { bookingId: id, purpose: "BALANCE", status: "CREATED" },
      data: { status: "ABANDONED", nextPollAt: null },
    });
    await updateBooking(tx, booking, {
      paymentStatus: "CASH_RECORDED",
      cashCollectedPaise: input.amountPaise,
      cashRecordedAt: now,
    });
    await recordEvent(tx, {
      bookingId: id,
      action: "cashRecorded",
      fromStatus: booking.status,
      toStatus: booking.status,
      actorUserId: user.id,
      actorRole: "PROVIDER",
      meta: { amountPaise: input.amountPaise },
    });
    await audit(tx, details, "CASH_RECORDED", user.id, {
      entityType: "booking",
      entityId: id,
      metadata: { amountPaise: input.amountPaise },
    });
    await notify(
      tx,
      bookingNotice(booking, [booking.farmer.userId], "CASH_RECORDED", {
        amountPaise: input.amountPaise,
      }),
    );
  });
}

/** The farmer confirms paying the recorded cash: nothing is due, the booking closes. */
export async function confirmCash(user: UserSummary, id: string, details: RequestDetails) {
  const now = new Date();
  await database.$transaction(async (tx) => {
    const booking = await lockFor(tx, id, user, "FARMER");
    if (booking.status !== "COMPLETED" || booking.paymentStatus !== "CASH_RECORDED")
      throw conflict("INVALID_STATE", "No cash payment is waiting for your confirmation.");
    await updateBooking(tx, booking, { paymentStatus: "PAID", cashConfirmedAt: now });
    await recordEvent(tx, {
      bookingId: id,
      action: "cashConfirmed",
      fromStatus: booking.status,
      toStatus: booking.status,
      actorUserId: user.id,
      actorRole: "FARMER",
      meta: { amountPaise: booking.cashCollectedPaise },
    });
    await audit(tx, details, "CASH_CONFIRMED", user.id, {
      entityType: "booking",
      entityId: id,
      metadata: { amountPaise: booking.cashCollectedPaise },
    });
    await notify(tx, bookingNotice(booking, [booking.provider.userId], "CASH_CONFIRMED"));
    await closeIfSettled(tx, id, details, now);
  });
}

/* ------------------------------------ views ------------------------------------ */

/**
 * The completion part of a booking view, and the money actions this party may take now. `start`
 * is withdrawn until the booked day so the screen never offers a button that would be refused.
 */
export async function completionSummary(
  row: {
    id: string;
    status: LockedBooking["status"];
    paymentStatus: LockedBooking["paymentStatus"];
    paymentMode: LockedBooking["paymentMode"];
    preferredDate: Date;
    pricingBasis: PricingBasis;
    priceSnapshot: Prisma.JsonValue;
    finalAmountPaise: number | null;
    paidOnlinePaise: number;
    cashCollectedPaise: number;
    startedAt: Date | null;
    workSubmittedAt: Date | null;
    completedAt: Date | null;
    closedAt: Date | null;
    autoCompleteAt: Date | null;
    cashRecordedAt: Date | null;
    cashConfirmedAt: Date | null;
    workRemarks: string | null;
    disputeReason: string | null;
    jobPhotos: JobPhotoRow[];
  },
  actor: BookingActor,
  actions: string[],
  now = new Date(),
) {
  const snap = snapshotOf(row);
  const balance = await balanceDue(database, { ...row });
  const extra: string[] = [];
  const completed = row.status === "COMPLETED";
  if (actor === "FARMER" && completed && row.paymentStatus === "BALANCE_DUE")
    extra.push("payBalance");
  if (actor === "FARMER" && completed && row.paymentStatus === "CASH_RECORDED")
    extra.push("confirmCash", "disputeCash");
  if (actor === "PROVIDER" && completed && row.paymentStatus === "BALANCE_DUE" && cashAllowed(row))
    extra.push("recordCash");
  const early = now < startableFrom(row);
  return {
    completion: {
      startedAt: row.startedAt,
      workSubmittedAt: row.workSubmittedAt,
      completedAt: row.completedAt,
      closedAt: row.closedAt,
      autoCompleteAt: row.autoCompleteAt,
      startableFrom: startableFrom(row),
      /** What may be recorded as done: the booked quantity and the upper bound (basis units). */
      limits: {
        basis: row.pricingBasis,
        booked: snap.quantity.quantityH / 100,
        max: actualLimitH(snap) / 100,
      },
      actual: snap.finalQuantity
        ? { basis: snap.finalQuantity.basis, value: snap.finalQuantity.quantityH / 100 }
        : null,
      remarks: row.workRemarks,
      ...jobProof(row.jobPhotos),
      finalPrice: snap.finalPrice ?? null,
      finalAmountPaise: row.finalAmountPaise,
      /** Still owed after the work (negative: being refunded); null before the final bill. */
      balancePaise: balance,
      cash: {
        allowed: cashAllowed(row),
        collectedPaise: row.cashCollectedPaise,
        recordedAt: row.cashRecordedAt,
        confirmedAt: row.cashConfirmedAt,
      },
      disputeReason: row.disputeReason,
    },
    allowedActions: [...actions.filter((a) => !(a === "start" && early)), ...extra],
  };
}
