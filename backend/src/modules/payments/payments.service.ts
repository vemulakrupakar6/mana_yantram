import type { BookingStatus, PaymentPurpose, Prisma, RefundReason } from "@prisma/client";
import { z } from "zod";
import { AppError } from "../../common/errors/app-error.js";
import { database } from "../../config/database.js";
import { env } from "../../config/env.js";
import { logger } from "../../config/logger.js";
import { isUniqueViolation } from "../../utils/pg-errors.js";
import { audit } from "../auth/auth.repository.js";
import type { RequestDetails, UserSummary } from "../auth/auth.types.js";
import { settleDeadlines } from "../bookings/booking-actions.js";
import { assertTransition } from "../bookings/booking-machine.js";
import {
  lockBooking,
  notFound,
  recordEvent,
  systemDetails,
  updateBooking,
  type LockedBooking,
} from "../bookings/bookings.repository.js";
import { notify } from "../notifications/notifications.service.js";
import { balanceDue, closeIfSettled } from "../completion/settlement.js";
import { fakeGateway, gateway, GatewayError, type GatewayPayment } from "./gateway.js";

type Tx = Prisma.TransactionClient;
const MINUTE = 60_000;
const BATCH = 100;
/** Orders are polled about 1, 2, 5 and 10 minutes after creation, then every 10 minutes. */
const POLL_OFFSETS_MIN = [1, 2, 5, 10];
/** How long after the payment deadline an order is still polled for a late capture. */
const ORDER_GRACE_MS = 30 * MINUTE;
/** An unpaid balance order is polled this long before a new one is needed. */
const BALANCE_ORDER_TTL_MS = 24 * 60 * MINUTE;
/** A booking whose deadline passed this long ago is cancelled even if the gateway is down. */
export const GATEWAY_CHECK_GIVE_UP_MS = 30 * MINUTE;
/** Statuses in which money paid online is no longer kept: refunds settle the payment status. */
const ENDED: BookingStatus[] = ["CANCELLED", "EXPIRED", "REJECTED"];

export const createOrderSchema = z.strictObject({
  bookingId: z.uuid(),
  /** The advance to confirm a booking, or the balance after the work (same path). */
  purpose: z.enum(["ADVANCE", "BALANCE"]),
});
export const verifySchema = z.strictObject({
  razorpayPaymentId: z.string().regex(/^[A-Za-z0-9_]{6,64}$/),
  razorpaySignature: z.string().regex(/^[a-f0-9]{64}$/i),
});

const gatewayDown = () =>
  new AppError(
    502,
    "PAYMENT_GATEWAY_UNAVAILABLE",
    "The payment service is not responding. Try again in a minute.",
  );
const nextPoll = (createdAt: Date, pollCount: number) =>
  new Date(
    pollCount < POLL_OFFSETS_MIN.length
      ? createdAt.getTime() + POLL_OFFSETS_MIN[pollCount] * MINUTE
      : Date.now() + 10 * MINUTE,
  );
/** Keeps only gateway fields that are safe to store (no card, VPA, email or phone). */
const safeRaw = (p: GatewayPayment) => ({
  id: p.id,
  orderId: p.orderId,
  status: p.status,
  method: p.method,
  amount: p.amountPaise,
  currency: p.currency,
  createdAt: p.createdAt,
});

/* ----------------------------------- orders ---------------------------------- */

type Payable = Pick<
  LockedBooking,
  | "id"
  | "status"
  | "paymentStatus"
  | "paymentDeadline"
  | "advancePaise"
  | "finalAmountPaise"
  | "paidOnlinePaise"
  | "cashCollectedPaise"
>;
const nothingDue = () => new AppError(409, "INVALID_STATE", "This booking has nothing to pay now.");
/** What the farmer may pay now for this purpose; the amount always comes from the server. */
async function payableAmount(
  client: Tx | typeof database,
  booking: Payable,
  purpose: PaymentPurpose,
  now: Date,
) {
  if (purpose === "ADVANCE") {
    if (booking.status !== "AWAITING_ADVANCE" || booking.paymentStatus !== "ADVANCE_DUE")
      throw nothingDue();
    if (!booking.paymentDeadline || booking.paymentDeadline <= now)
      throw new AppError(409, "PAYMENT_WINDOW_CLOSED", "The time to pay the advance has passed.");
    return booking.advancePaise;
  }
  if (booking.status !== "COMPLETED" || booking.paymentStatus !== "BALANCE_DUE") throw nothingDue();
  const due = await balanceDue(client, booking);
  if (!due || due <= 0) throw nothingDue();
  return due;
}
type OrderRow = Prisma.PaymentOrderGetPayload<{
  include: { booking: { select: { bookingNo: true; paymentDeadline: true } } };
}>;
function presentOrder(order: OrderRow) {
  return {
    orderId: order.id,
    gateway: gateway().name,
    gatewayOrderId: order.gatewayOrderId,
    keyId: gateway().keyId,
    amountPaise: order.amountPaise,
    currency: order.currency,
    purpose: order.purpose,
    status: order.status,
    bookingId: order.bookingId,
    bookingNo: order.booking.bookingNo,
    payBy: order.booking.paymentDeadline,
  };
}
const orderInclude = { booking: { select: { bookingNo: true, paymentDeadline: true } } } as const;

/**
 * FR-ACC-05: a Razorpay order for the advance. The amount comes from the booking, never the
 * browser. An open order for the same booking and purpose is reused, so a retried or doubled
 * "Pay" never creates a second one. The gateway call happens outside any transaction.
 */
export async function createOrder(
  user: UserSummary,
  input: { bookingId: string; purpose: PaymentPurpose },
  details: RequestDetails,
) {
  await settleDeadlines(input.bookingId);
  const now = new Date();
  const booking = await database.booking.findFirst({
    where: { id: input.bookingId, farmer: { userId: user.id } },
  });
  if (!booking) throw notFound();
  const amountPaise = await payableAmount(database, booking, input.purpose, now);
  const open = () =>
    database.paymentOrder.findFirst({
      where: { bookingId: booking.id, purpose: input.purpose, status: "CREATED" },
      include: orderInclude,
    });
  const existing = await open();
  if (existing?.amountPaise === amountPaise) return presentOrder(existing);
  // An open order for a different amount (the balance changed) is never paid into.
  if (existing)
    await database.paymentOrder.updateMany({
      where: { id: existing.id, status: "CREATED" },
      data: { status: "ABANDONED", nextPollAt: null },
    });

  let created: { id: string; amountPaise: number; currency: string };
  try {
    created = await gateway().createOrder({
      amountPaise,
      receipt: booking.bookingNo,
      notes: { bookingId: booking.id, purpose: input.purpose },
    });
  } catch (error) {
    logger.error(
      { bookingId: booking.id, error: error instanceof Error ? error.message : String(error) },
      "Payment order could not be created",
    );
    throw gatewayDown();
  }
  if (created.amountPaise !== amountPaise || created.currency !== "INR") throw gatewayDown();
  try {
    const id = await database.$transaction(async (tx) => {
      const locked = await lockBooking(tx, booking.id);
      if (!locked) throw notFound();
      const at = new Date();
      if ((await payableAmount(tx, locked, input.purpose, at)) !== amountPaise)
        throw new AppError(409, "CONFLICT_RETRY", "The amount due just changed. Try again.");
      const order = await tx.paymentOrder.create({
        data: {
          bookingId: locked.id,
          purpose: input.purpose,
          amountPaise,
          gateway: gateway().name,
          gatewayOrderId: created.id,
          expiresAt:
            input.purpose === "ADVANCE"
              ? new Date(locked.paymentDeadline!.getTime() + ORDER_GRACE_MS)
              : new Date(at.getTime() + BALANCE_ORDER_TTL_MS),
          nextPollAt: nextPoll(new Date(), 0),
        },
      });
      await audit(tx, details, "PAYMENT_ORDER_CREATED", user.id, {
        entityType: "booking",
        entityId: locked.id,
        metadata: { paymentOrderId: order.id, amountPaise, purpose: input.purpose },
      });
      return order.id;
    });
    return presentOrder(
      await database.paymentOrder.findUniqueOrThrow({ where: { id }, include: orderInclude }),
    );
  } catch (error) {
    // Another request created the open order first; theirs wins and this gateway order is unused.
    if (isUniqueViolation(error, "uq_payment_order_open")) {
      const winner = await open();
      if (winner) return presentOrder(winner);
    }
    throw error;
  }
}

/* ------------------------------ applying captures ----------------------------- */

export type CaptureOutcome = "applied" | "duplicate" | "late" | "exception";

/**
 * The single, idempotent way a captured payment reaches a booking: used by verify, the poller and
 * (later) the webhook. A second call with the same gateway payment id changes nothing.
 * - Advance due and the booking still awaiting it → CONFIRMED.
 * - Booking no longer payable (cancelled, timed out, already paid) → the money is refunded in full.
 * - Amount, currency or order mismatch → recorded as a payment exception; booking unchanged.
 */
export async function applyCapturedPayment(
  orderId: string,
  payment: GatewayPayment,
  details: RequestDetails = systemDetails(),
): Promise<CaptureOutcome> {
  const outcome = await database.$transaction(async (tx): Promise<CaptureOutcome> => {
    // Lock order: the booking, then its payment order: the same order as every booking write
    // (recording cash, cancelling), which lock the booking and then touch its orders. The other
    // way round two writers deadlock. An order's booking never changes, so reading it first is safe.
    const { bookingId } = await tx.paymentOrder.findUniqueOrThrow({
      where: { id: orderId },
      select: { bookingId: true },
    });
    const booking = (await lockBooking(tx, bookingId))!;
    await tx.$queryRaw`SELECT id FROM payment_orders WHERE id = ${orderId}::uuid FOR UPDATE`;
    const order = await tx.paymentOrder.findUniqueOrThrow({ where: { id: orderId } });
    if (await tx.paymentTransaction.findUnique({ where: { gatewayPaymentId: payment.id } }))
      return "duplicate";
    const mismatch =
      payment.orderId !== order.gatewayOrderId
        ? "ORDER_MISMATCH"
        : payment.currency !== order.currency
          ? "CURRENCY_MISMATCH"
          : payment.amountPaise !== order.amountPaise
            ? "AMOUNT_MISMATCH"
            : null;
    if (mismatch) {
      await tx.paymentException.createMany({
        data: [
          {
            bookingId: order.bookingId,
            paymentOrderId: order.id,
            gatewayPaymentId: payment.id,
            kind: mismatch,
            detail: { expected: order.amountPaise, ...safeRaw(payment) },
          },
        ],
        skipDuplicates: true,
      });
      logger.error(
        { bookingId: order.bookingId, paymentOrderId: order.id, kind: mismatch },
        "Captured payment does not match its order",
      );
      return "exception";
    }
    const txn = await tx.paymentTransaction.create({
      data: {
        paymentOrderId: order.id,
        bookingId: order.bookingId,
        gatewayPaymentId: payment.id,
        method: payment.method?.slice(0, 30) ?? null,
        amountPaise: payment.amountPaise,
        currency: payment.currency,
        raw: safeRaw(payment),
      },
    });
    const firstCapture = order.status !== "PAID";
    if (firstCapture)
      await tx.paymentOrder.update({
        where: { id: order.id },
        data: { status: "PAID", paidAt: new Date(), nextPollAt: null },
      });
    const params = { bookingNo: booking.bookingNo };
    const payable =
      firstCapture &&
      order.purpose === "ADVANCE" &&
      booking.status === "AWAITING_ADVANCE" &&
      booking.paymentStatus === "ADVANCE_DUE";
    if (payable) {
      const to = assertTransition(booking.status, "advancePaid", "SYSTEM", booking);
      await updateBooking(tx, booking, {
        status: to,
        paymentStatus: "ADVANCE_PAID",
        paidOnlinePaise: { increment: payment.amountPaise },
        paymentDeadline: null,
      });
      await recordEvent(tx, {
        bookingId: booking.id,
        action: "advancePaid",
        fromStatus: booking.status,
        toStatus: to,
        actorRole: "SYSTEM",
        meta: { paymentTransactionId: txn.id, amountPaise: payment.amountPaise },
      });
      await audit(tx, details, "PAYMENT_CAPTURED", undefined, {
        entityType: "booking",
        entityId: booking.id,
        metadata: { paymentTransactionId: txn.id, amountPaise: payment.amountPaise },
      });
      await notify(tx, [
        {
          userId: booking.farmer.userId,
          event: "PAYMENT_RECEIVED",
          params,
          entityType: "booking",
          entityId: booking.id,
        },
        {
          userId: booking.provider.userId,
          event: "BOOKING_CONFIRMED",
          params,
          entityType: "booking",
          entityId: booking.id,
        },
      ]);
      return "applied";
    }
    const balancePayable =
      firstCapture &&
      order.purpose === "BALANCE" &&
      booking.status === "COMPLETED" &&
      booking.paymentStatus === "BALANCE_DUE" &&
      payment.amountPaise === (await balanceDue(tx, booking));
    if (balancePayable) {
      await updateBooking(tx, booking, {
        paymentStatus: "PAID",
        paidOnlinePaise: { increment: payment.amountPaise },
      });
      await recordEvent(tx, {
        bookingId: booking.id,
        action: "balancePaid",
        fromStatus: booking.status,
        toStatus: booking.status,
        actorRole: "SYSTEM",
        meta: { paymentTransactionId: txn.id, amountPaise: payment.amountPaise },
      });
      await audit(tx, details, "PAYMENT_CAPTURED", undefined, {
        entityType: "booking",
        entityId: booking.id,
        metadata: {
          paymentTransactionId: txn.id,
          amountPaise: payment.amountPaise,
          purpose: "BALANCE",
        },
      });
      await notify(
        tx,
        [booking.farmer.userId, booking.provider.userId].map((userId) => ({
          userId,
          event: "PAYMENT_RECEIVED" as const,
          params,
          entityType: "booking",
          entityId: booking.id,
        })),
      );
      await closeIfSettled(tx, booking.id, details);
      return "applied";
    }
    // Not payable any more: keep the record, refund all of it.
    await updateBooking(tx, booking, {
      paidOnlinePaise: { increment: payment.amountPaise },
      ...(ENDED.includes(booking.status) ? { paymentStatus: "REFUND_PENDING" as const } : {}),
    });
    await tx.refund.create({
      data: {
        bookingId: booking.id,
        paymentTransactionId: txn.id,
        amountPaise: payment.amountPaise,
        reason: "LATE_PAYMENT",
        ruleSnapshot: { bookingStatus: booking.status },
        nextPollAt: new Date(),
      },
    });
    await recordEvent(tx, {
      bookingId: booking.id,
      action: "latePayment",
      fromStatus: booking.status,
      toStatus: booking.status,
      actorRole: "SYSTEM",
      meta: { paymentTransactionId: txn.id, amountPaise: payment.amountPaise },
    });
    await audit(tx, details, "PAYMENT_LATE_REFUND", undefined, {
      entityType: "booking",
      entityId: booking.id,
      metadata: { paymentTransactionId: txn.id, amountPaise: payment.amountPaise },
    });
    await notify(tx, {
      userId: booking.farmer.userId,
      event: "LATE_PAYMENT_REFUNDED",
      params,
      entityType: "booking",
      entityId: booking.id,
    });
    return "late";
  });
  if (outcome === "late") {
    const order = await database.paymentOrder.findUniqueOrThrow({ where: { id: orderId } });
    await sendRefundsFor(order.bookingId);
  }
  return outcome;
}

/** Captures an authorized payment if needed and applies it. Non-captured payments are ignored. */
async function settlePayment(orderId: string, payment: GatewayPayment, details?: RequestDetails) {
  const current = payment.status === "authorized" ? await gateway().capture(payment) : payment;
  return current.status === "captured" ? applyCapturedPayment(orderId, current, details) : null;
}

/* ------------------------------- verify and status ---------------------------- */

async function ownOrder(user: UserSummary, id: string) {
  const order = await database.paymentOrder.findFirst({
    where: { id, booking: { farmer: { userId: user.id } } },
    include: orderInclude,
  });
  if (!order) throw notFound();
  return order;
}
async function bookingPaymentView(bookingId: string) {
  return database.booking.findUniqueOrThrow({
    where: { id: bookingId },
    select: { id: true, status: true, paymentStatus: true, paidOnlinePaise: true },
  });
}

/**
 * Checkout success: check the signature, then ask the gateway for the payment itself (order,
 * amount, currency, captured) before applying it. The signature alone is never trusted.
 */
export async function verifyPayment(
  user: UserSummary,
  orderId: string,
  input: z.infer<typeof verifySchema>,
  details: RequestDetails,
) {
  const order = await ownOrder(user, orderId);
  if (
    !gateway().verifyCheckoutSignature(
      order.gatewayOrderId,
      input.razorpayPaymentId,
      input.razorpaySignature,
    )
  ) {
    logger.warn({ paymentOrderId: order.id }, "Checkout signature did not verify");
    throw new AppError(422, "PAYMENT_SIGNATURE_INVALID", "The payment could not be verified.", [
      { field: "razorpaySignature", message: "The payment could not be verified." },
    ]);
  }
  let outcome: CaptureOutcome | null;
  try {
    const payment = await gateway().fetchPayment(input.razorpayPaymentId);
    outcome =
      payment.orderId === order.gatewayOrderId
        ? await settlePayment(order.id, payment, details)
        : "exception";
  } catch (error) {
    if (!(error instanceof GatewayError)) throw error;
    logger.error(
      { paymentOrderId: order.id, error: error.message },
      "Payment could not be fetched",
    );
    // The poller will pick the capture up; the browser shows "pending".
    outcome = null;
  }
  return orderStatusView(order.id, outcome);
}

async function orderStatusView(orderId: string, outcome: CaptureOutcome | null = null) {
  const order = await database.paymentOrder.findUniqueOrThrow({ where: { id: orderId } });
  return {
    orderId: order.id,
    status: order.status,
    outcome,
    booking: await bookingPaymentView(order.bookingId),
  };
}

/** The pay screen polls this after Checkout closes; an open order is checked with the gateway. */
export async function orderStatus(user: UserSummary, orderId: string) {
  const order = await ownOrder(user, orderId);
  let outcome: CaptureOutcome | null = null;
  if (order.status === "CREATED" && Date.now() - order.updatedAt.getTime() > 3_000) {
    try {
      outcome = await pollOrder(order.id);
    } catch (error) {
      logger.warn(
        { paymentOrderId: order.id, error: error instanceof Error ? error.message : String(error) },
        "Order status check failed",
      );
    }
  }
  return orderStatusView(order.id, outcome);
}

/* ----------------------------------- polling ---------------------------------- */

/**
 * Asks the gateway about one open order and applies any capture. Afterwards the order is
 * rescheduled, or abandoned once its grace period has passed. Throws on gateway errors.
 */
export async function pollOrder(orderId: string, now = new Date()): Promise<CaptureOutcome | null> {
  const order = await database.paymentOrder.findUnique({ where: { id: orderId } });
  if (!order || order.status !== "CREATED") return null;
  let outcome: CaptureOutcome | null = null;
  for (const payment of await gateway().fetchOrderPayments(order.gatewayOrderId)) {
    const result = await settlePayment(order.id, payment);
    if (result && outcome !== "applied") outcome = result;
  }
  const expired = now >= order.expiresAt;
  await database.paymentOrder.updateMany({
    where: { id: order.id, status: "CREATED" },
    data: {
      pollCount: { increment: 1 },
      nextPollAt: expired ? null : nextPoll(order.createdAt, order.pollCount + 1),
      ...(expired ? { status: "ABANDONED" as const } : {}),
    },
  });
  return outcome;
}

/** The final gateway check before an unpaid booking is cancelled. Throws on gateway errors. */
export async function pollBookingOrders(bookingId: string) {
  const orders = await database.paymentOrder.findMany({
    where: { bookingId, status: "CREATED" },
    select: { id: true },
  });
  for (const { id } of orders) await pollOrder(id);
}

/** Scheduler task: open orders that are due a check. */
export async function pollPayments(now = new Date()) {
  const due = await database.paymentOrder.findMany({
    where: { status: "CREATED", nextPollAt: { lte: now } },
    orderBy: { nextPollAt: "asc" },
    take: BATCH,
    select: { id: true },
  });
  let applied = 0;
  for (const { id } of due) {
    try {
      if ((await pollOrder(id, now)) === "applied") applied++;
    } catch (error) {
      logger.error(
        { paymentOrderId: id, error: error instanceof Error ? error.message : String(error) },
        "Payment order poll failed",
      );
    }
  }
  return applied;
}

/* ----------------------------------- refunds ---------------------------------- */

/**
 * Creates the refund rows for a cancellation inside the cancelling transaction, spread over the
 * booking's captured payments (newest first, net of earlier refunds). Sent after commit.
 */
export async function createCancellationRefunds(
  tx: Tx,
  booking: { id: string },
  refundPaise: number,
  reason: RefundReason,
  ruleSnapshot: Prisma.InputJsonObject,
) {
  let remaining = refundPaise;
  const txns = await tx.paymentTransaction.findMany({
    where: { bookingId: booking.id },
    orderBy: { capturedAt: "desc" },
    include: { refunds: { where: { status: { not: "FAILED" } }, select: { amountPaise: true } } },
  });
  for (const txn of txns) {
    if (remaining <= 0) break;
    const left = txn.amountPaise - txn.refunds.reduce((sum, r) => sum + r.amountPaise, 0);
    const amount = Math.min(left, remaining);
    if (amount <= 0) continue;
    await tx.refund.create({
      data: {
        bookingId: booking.id,
        paymentTransactionId: txn.id,
        amountPaise: amount,
        reason,
        ruleSnapshot,
        nextPollAt: new Date(),
      },
    });
    remaining -= amount;
  }
  if (remaining > 0)
    logger.error({ bookingId: booking.id, remaining }, "Refund exceeds the captured payments");
}

const backoff = (attempts: number) => new Date(Date.now() + Math.min(2 ** attempts, 60) * MINUTE);

/** Sends a pending refund to the gateway, or checks on one already sent. Never throws. */
export async function processRefund(refundId: string) {
  const refund = await database.refund.findUnique({
    where: { id: refundId },
    include: { transaction: { select: { gatewayPaymentId: true } } },
  });
  if (!refund || refund.status !== "PENDING") return;
  const paymentId = refund.transaction.gatewayPaymentId;
  try {
    let result;
    if (refund.gatewayRefundId)
      result = await gateway().fetchRefund(paymentId, refund.gatewayRefundId);
    else {
      // A previous attempt may have reached the gateway and lost its answer: look before resending.
      const earlier =
        refund.attempts > 0
          ? (await gateway().listRefunds(paymentId)).find((r) => r.refundRef === refund.id)
          : undefined;
      result =
        earlier ??
        (await gateway().refund({
          paymentId,
          amountPaise: refund.amountPaise,
          refundRef: refund.id,
        }));
      await database.refund.updateMany({
        where: { id: refund.id, status: "PENDING" },
        data: { gatewayRefundId: result.id },
      });
    }
    if (result.status === "pending")
      await database.refund.updateMany({
        where: { id: refund.id, status: "PENDING" },
        data: {
          attempts: { increment: 1 },
          nextPollAt: backoff(refund.attempts + 1),
          lastError: null,
        },
      });
    else await settleRefund(refund.id, result.status === "processed" ? "PROCESSED" : "FAILED");
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
    logger.error(
      { bookingId: refund.bookingId, refundId: refund.id, error: message },
      "Refund attempt failed",
    );
    await database.refund.updateMany({
      where: { id: refund.id, status: "PENDING" },
      data: {
        attempts: { increment: 1 },
        nextPollAt: backoff(refund.attempts + 1),
        lastError: message,
      },
    });
  }
}

/** Applies the gateway's final answer on a refund, once. */
async function settleRefund(refundId: string, status: "PROCESSED" | "FAILED") {
  const details = systemDetails();
  await database.$transaction(async (tx) => {
    // Booking first, then the refund (the lock order used everywhere; see applyCapturedPayment).
    const target = await tx.refund.findUnique({
      where: { id: refundId },
      select: { bookingId: true },
    });
    if (!target) return;
    const booking = (await lockBooking(tx, target.bookingId))!;
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM refunds WHERE id = ${refundId}::uuid AND status = 'PENDING' FOR UPDATE`;
    if (rows.length === 0) return;
    const refund = await tx.refund.update({
      where: { id: refundId },
      data: { status, processedAt: status === "PROCESSED" ? new Date() : null, nextPollAt: null },
    });
    const params = { bookingNo: booking.bookingNo };
    let closeAfter = false;
    if (status === "PROCESSED") {
      const refunded = booking.refundedPaise + refund.amountPaise;
      const pending = await tx.refund.count({
        where: { bookingId: booking.id, status: "PENDING" },
      });
      // A finished job whose over-payment is now back with the farmer owes nothing more.
      const overpaymentSettled =
        booking.status === "COMPLETED" &&
        booking.paymentStatus === "REFUND_PENDING" &&
        pending === 0;
      await updateBooking(tx, booking, {
        refundedPaise: refunded,
        ...(ENDED.includes(booking.status) && pending === 0
          ? {
              paymentStatus:
                refunded >= booking.paidOnlinePaise
                  ? ("REFUNDED" as const)
                  : ("PARTIALLY_REFUNDED" as const),
            }
          : overpaymentSettled
            ? { paymentStatus: "PAID" as const }
            : {}),
      });
      closeAfter = overpaymentSettled;
    } else
      logger.error({ bookingId: booking.id, refundId }, "The gateway reported a failed refund");
    await recordEvent(tx, {
      bookingId: booking.id,
      action: status === "PROCESSED" ? "refundProcessed" : "refundFailed",
      fromStatus: booking.status,
      toStatus: booking.status,
      actorRole: "SYSTEM",
      meta: { refundId, amountPaise: refund.amountPaise },
    });
    await audit(
      tx,
      details,
      status === "PROCESSED" ? "REFUND_PROCESSED" : "REFUND_FAILED",
      undefined,
      {
        entityType: "booking",
        entityId: booking.id,
        metadata: { refundId, amountPaise: refund.amountPaise },
      },
    );
    await notify(tx, {
      userId: booking.farmer.userId,
      event: status === "PROCESSED" ? "REFUND_PROCESSED" : "REFUND_FAILED",
      params,
      entityType: "booking",
      entityId: booking.id,
    });
    if (closeAfter) await closeIfSettled(tx, booking.id, details);
  });
}

/** After a commit that created refunds: send them now rather than at the next poll. */
export async function sendRefundsFor(bookingId: string) {
  const pending = await database.refund.findMany({
    where: { bookingId, status: "PENDING", gatewayRefundId: null },
    select: { id: true },
  });
  for (const { id } of pending) await processRefund(id);
}

/** Scheduler task: pending refunds due to be sent or checked. */
export async function pollRefunds(now = new Date()) {
  const due = await database.refund.findMany({
    where: { status: "PENDING", nextPollAt: { lte: now } },
    orderBy: { nextPollAt: "asc" },
    take: BATCH,
    select: { id: true },
  });
  for (const { id } of due) await processRefund(id);
  return due.length;
}

/* ------------------------------ views and dev aids ----------------------------- */

/** Payments and refunds for a booking's detail view (no gateway ids beyond the last digits). */
export async function paymentsOf(bookingId: string) {
  const [transactions, refunds] = await Promise.all([
    database.paymentTransaction.findMany({
      where: { bookingId },
      orderBy: { capturedAt: "asc" },
      select: {
        id: true,
        amountPaise: true,
        method: true,
        capturedAt: true,
        order: { select: { purpose: true } },
      },
    }),
    database.refund.findMany({
      where: { bookingId },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        amountPaise: true,
        reason: true,
        status: true,
        createdAt: true,
        processedAt: true,
      },
    }),
  ]);
  return {
    transactions: transactions.map(({ order, ...t }) => ({ ...t, purpose: order.purpose })),
    refunds,
  };
}

/**
 * Development and browser tests with the fake gateway only: stands in for Checkout and returns
 * what Checkout would hand the browser. Not mounted unless the fake gateway is configured.
 */
export async function fakeCheckout(user: UserSummary, orderId: string) {
  if (env.PAYMENT_GATEWAY !== "fake" || env.NODE_ENV === "production") throw notFound();
  const order = await ownOrder(user, orderId);
  const { paymentId, signature } = fakeGateway().pay(order.gatewayOrderId);
  return { razorpayPaymentId: paymentId, razorpaySignature: signature };
}
