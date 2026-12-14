import type { Prisma } from "@prisma/client";
import type { RequestDetails } from "../auth/auth.types.js";
import { audit } from "../auth/auth.repository.js";
import { assertTransition } from "../bookings/booking-machine.js";
import { lockBooking, recordEvent, updateBooking } from "../bookings/bookings.repository.js";

/**
 * Money owed on a finished job (implementation plan §6): the final bill less what was paid online
 * (net of refunds that were not refused by the gateway) and the cash recorded. Negative means the
 * farmer paid too much and is refunded (OVERPAID_ADVANCE). Kept free of the payments module so
 * both payments and completion can use it.
 */
type Client = Pick<Prisma.TransactionClient, "refund">;
export async function refundedOrPendingPaise(client: Client, bookingId: string) {
  const { _sum } = await client.refund.aggregate({
    where: { bookingId, status: { not: "FAILED" } },
    _sum: { amountPaise: true },
  });
  return _sum.amountPaise ?? 0;
}
export function balanceOf(
  booking: { finalAmountPaise: number | null; paidOnlinePaise: number; cashCollectedPaise: number },
  refundsPaise: number,
) {
  if (booking.finalAmountPaise === null) return null;
  return (
    booking.finalAmountPaise - (booking.paidOnlinePaise - refundsPaise) - booking.cashCollectedPaise
  );
}
export async function balanceDue(
  client: Client,
  booking: {
    id: string;
    finalAmountPaise: number | null;
    paidOnlinePaise: number;
    cashCollectedPaise: number;
  },
) {
  return balanceOf(booking, await refundedOrPendingPaise(client, booking.id));
}

/**
 * COMPLETED → CLOSED once nothing is due (payment status PAID). Called inside the transaction that
 * settled the last money: balance paid online, cash confirmed, overpayment refunded, or a job that
 * owed nothing at completion. Does nothing in any other state. Returns true when it closed.
 */
export async function closeIfSettled(
  tx: Prisma.TransactionClient,
  bookingId: string,
  details: RequestDetails,
  now = new Date(),
) {
  const booking = await lockBooking(tx, bookingId);
  if (!booking || booking.status !== "COMPLETED" || booking.paymentStatus !== "PAID") return false;
  const to = assertTransition(booking.status, "close", "SYSTEM", booking);
  await updateBooking(tx, booking, { status: to, closedAt: now });
  await recordEvent(tx, {
    bookingId,
    action: "close",
    fromStatus: booking.status,
    toStatus: to,
    actorRole: "SYSTEM",
  });
  await audit(tx, details, "BOOKING_CLOSED", undefined, {
    entityType: "booking",
    entityId: bookingId,
  });
  return true;
}
