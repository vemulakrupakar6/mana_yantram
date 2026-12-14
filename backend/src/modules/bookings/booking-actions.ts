import type { BookingActor, Prisma } from "@prisma/client";
import { database } from "../../config/database.js";
import { logger } from "../../config/logger.js";
import { percentOf } from "../../common/money.js";
import { audit } from "../auth/auth.repository.js";
import type { RequestDetails } from "../auth/auth.types.js";
import { refundPctFor } from "../cancellation-rules/cancellation-policy.js";
import { notify, type NotificationEvent } from "../notifications/notifications.service.js";
import {
  createCancellationRefunds,
  GATEWAY_CHECK_GIVE_UP_MS,
  pollBookingOrders,
} from "../payments/payments.service.js";
import { withdrawPendingReschedules } from "../scheduling/reschedule.service.js";
import { assertTransition } from "./booking-machine.js";
import {
  bumpStats,
  cancellationSnapshotOf,
  lockBooking,
  recordEvent,
  releaseAssignments,
  systemDetails,
  updateBooking,
  type LockedBooking,
} from "./bookings.repository.js";

type Tx = Prisma.TransactionClient;
const BATCH = 100;

/* ------------------------------ cancellation money ------------------------------ */

/**
 * Refund and fee for a cancellation (implementation plan §5.2), on what was paid online:
 * - before confirmation (REQUESTED, AWAITING_ADVANCE), by the provider, by the system, or with the
 *   weather waiver: everything paid is refunded;
 * - a farmer cancelling a confirmed booking: the tier in force at the slot start, from the rule
 *   snapshotted at booking time.
 * Cash-on-completion bookings carry no money, so both are zero.
 */
export function cancellationMoney(
  booking: Pick<
    LockedBooking,
    "status" | "paidOnlinePaise" | "slotStartsAt" | "weatherWaiver" | "cancellationSnapshot"
  >,
  actor: BookingActor,
  now: Date,
  weather = false,
) {
  const paid = booking.paidOnlinePaise;
  const preConfirmation = booking.status === "REQUESTED" || booking.status === "AWAITING_ADVANCE";
  const hoursBefore = (booking.slotStartsAt.getTime() - now.getTime()) / 3_600_000;
  const refundPct =
    actor !== "FARMER" || preConfirmation || weather || booking.weatherWaiver
      ? 100
      : refundPctFor(cancellationSnapshotOf(booking).tiers, hoursBefore);
  const refundPaise = percentOf(paid, refundPct);
  return { refundPct, refundPaise, feePaise: paid - refundPaise, hoursBefore };
}

/**
 * Cancels inside the caller's transaction: guarded status change, units released, event, audit,
 * stats, notifications, and refund rows for money paid online. The caller sends the refunds after
 * commit (`sendRefundsFor`); the refund poller picks up any it could not send.
 */
export async function applyCancel(
  tx: Tx,
  booking: LockedBooking,
  input: {
    actor: BookingActor;
    actorUserId?: string;
    reason: string;
    action?: "cancel" | "paymentTimeout";
    weather?: boolean;
    details: RequestDetails;
    now: Date;
  },
) {
  const action = input.action ?? "cancel";
  const to = assertTransition(booking.status, action, input.actor, booking);
  const money = cancellationMoney(booking, input.actor, input.now, input.weather);
  await updateBooking(tx, booking, {
    status: to,
    cancelledByRole: input.actor,
    cancelReason: input.reason,
    cancelledAt: input.now,
    weatherWaiver: booking.weatherWaiver || Boolean(input.weather),
    cancellationFeePaise: money.feePaise,
    paymentStatus:
      money.refundPaise > 0 ? "REFUND_PENDING" : booking.paidOnlinePaise > 0 ? "PAID" : "NOT_DUE",
    paymentDeadline: null,
  });
  await releaseAssignments(
    tx,
    booking.id,
    action === "paymentTimeout" ? "PAYMENT_TIMEOUT" : "CANCELLED",
  );
  await withdrawPendingReschedules(tx, booking.id, input.now);
  if (money.refundPaise > 0)
    await createCancellationRefunds(
      tx,
      booking,
      money.refundPaise,
      input.actor === "PROVIDER" ? "PROVIDER_CANCELLED" : "CANCELLATION",
      {
        refundPct: money.refundPct,
        hoursBefore: Math.round(money.hoursBefore * 100) / 100,
        tiers: cancellationSnapshotOf(booking).tiers,
        weatherWaiver: booking.weatherWaiver || Boolean(input.weather),
      },
    );
  await recordEvent(tx, {
    bookingId: booking.id,
    action,
    fromStatus: booking.status,
    toStatus: to,
    actorUserId: input.actorUserId,
    actorRole: input.actor,
    reason: input.reason,
    meta: { refundPct: money.refundPct, refundPaise: money.refundPaise, feePaise: money.feePaise },
  });
  await audit(tx, input.details, "BOOKING_CANCELLED", input.actorUserId, {
    entityType: "booking",
    entityId: booking.id,
    metadata: { by: input.actor, action, refundPaise: money.refundPaise, feePaise: money.feePaise },
  });
  if (input.actor === "PROVIDER" && booking.status !== "REQUESTED")
    await bumpStats(tx, booking.providerId, "cancelledByProvider");
  const params = { bookingNo: booking.bookingNo };
  const event: NotificationEvent =
    action === "paymentTimeout" ? "PAYMENT_TIMEOUT_CANCELLED" : "BOOKING_CANCELLED";
  const recipients =
    input.actor === "FARMER"
      ? [booking.provider.userId]
      : input.actor === "PROVIDER"
        ? [booking.farmer.userId]
        : [booking.farmer.userId, booking.provider.userId];
  await notify(tx, [
    ...recipients.map((userId) => ({
      userId,
      event,
      params,
      entityType: "booking",
      entityId: booking.id,
    })),
    ...(money.refundPaise > 0
      ? [
          {
            userId: booking.farmer.userId,
            event: "REFUND_INITIATED" as const,
            params,
            entityType: "booking",
            entityId: booking.id,
          },
        ]
      : []),
  ]);
  return money;
}

/* -------------------------------- deadlines -------------------------------- */

async function expireLocked(tx: Tx, booking: LockedBooking, details: RequestDetails) {
  const to = assertTransition(booking.status, "expire", "SYSTEM", booking);
  await updateBooking(tx, booking, { status: to });
  await recordEvent(tx, {
    bookingId: booking.id,
    action: "expire",
    fromStatus: booking.status,
    toStatus: to,
    actorRole: "SYSTEM",
  });
  await audit(tx, details, "BOOKING_EXPIRED", undefined, {
    entityType: "booking",
    entityId: booking.id,
  });
  await bumpStats(tx, booking.providerId, "expired");
  await notify(
    tx,
    [booking.farmer.userId, booking.provider.userId].map((userId) => ({
      userId,
      event: "BOOKING_EXPIRED" as const,
      params: { bookingNo: booking.bookingNo },
      entityType: "booking",
      entityId: booking.id,
    })),
  );
}

/**
 * Applies a passed deadline to one booking, if it still applies once locked: an unanswered request
 * expires, an unpaid advance cancels the booking. Safe to call from any number of places at once.
 * Returns true when the booking changed.
 */
export async function settleDeadlines(id: string, now = new Date(), details = systemDetails()) {
  // An unpaid advance gets a final word from the gateway first (outside any transaction): a
  // capture that arrived just before the deadline confirms the booking instead.
  const due = await database.booking.findFirst({
    where: { id, status: "AWAITING_ADVANCE", paymentDeadline: { lte: now } },
    select: { paymentDeadline: true },
  });
  if (due) {
    try {
      await pollBookingOrders(id);
    } catch (error) {
      logger.warn(
        { bookingId: id, error: error instanceof Error ? error.message : String(error) },
        "Final payment check failed",
      );
      // Keep the booking (and its unit) while the gateway is briefly unreachable; after the
      // give-up period cancel anyway: a capture that turns up later is refunded automatically.
      if (now.getTime() - due.paymentDeadline!.getTime() < GATEWAY_CHECK_GIVE_UP_MS) return false;
    }
  }
  return database.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM bookings WHERE id = ${id}::uuid
        AND ((status = 'REQUESTED' AND accept_deadline <= ${now}::timestamptz)
          OR (status = 'AWAITING_ADVANCE' AND payment_deadline <= ${now}::timestamptz))
      FOR UPDATE SKIP LOCKED`;
    if (rows.length === 0) return false;
    const booking = await lockBooking(tx, id);
    if (!booking) return false;
    if (booking.status === "REQUESTED") await expireLocked(tx, booking, details);
    else
      await applyCancel(tx, booking, {
        actor: "SYSTEM",
        action: "paymentTimeout",
        reason: "The advance was not paid in time.",
        details,
        now,
      });
    return true;
  });
}

/** Scheduler task body: settles up to BATCH overdue bookings, each in its own transaction. */
async function sweep(status: "REQUESTED" | "AWAITING_ADVANCE", now: Date) {
  const column = status === "REQUESTED" ? "acceptDeadline" : "paymentDeadline";
  const due = await database.booking.findMany({
    where: { status, [column]: { lte: now } },
    orderBy: { [column]: "asc" },
    take: BATCH,
    select: { id: true },
  });
  let changed = 0;
  for (const { id } of due) {
    try {
      if (await settleDeadlines(id, now)) changed++;
    } catch (error) {
      // One bad row must not stop the rest; the next tick retries it.
      logger.error(
        { bookingId: id, error: error instanceof Error ? error.message : String(error) },
        "Could not settle a booking deadline",
      );
    }
  }
  return changed;
}
export const expireRequests = (now = new Date()) => sweep("REQUESTED", now);
export const cancelUnpaidAdvances = (now = new Date()) => sweep("AWAITING_ADVANCE", now);
