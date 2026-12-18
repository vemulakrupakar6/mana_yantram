import { randomUUID } from "node:crypto";
import type { BookingActor, BookingStatus, Prisma } from "@prisma/client";
import { AppError } from "../../common/errors/app-error.js";
import { istDateKey } from "../../common/time/ist.js";
import { isExclusionViolation } from "../../utils/pg-errors.js";
import type { RequestDetails } from "../auth/auth.types.js";
import type { Price, PricingRules, Quantity, RateCard } from "../pricing/pricing.js";
import type { Tier } from "../cancellation-rules/cancellation-policy.js";

type Tx = Prisma.TransactionClient;
export const notFound = () => new AppError(404, "NOT_FOUND", "Resource not found.");
/** Background tasks have no HTTP request; each run gets its own id for the audit log. */
export const systemDetails = (): RequestDetails => ({ requestId: randomUUID() });

/* --------------------------------- snapshots -------------------------------- */

/** What the booking was priced with. Stored as JSON; never recomputed from live data. */
export interface PriceSnapshot {
  version: 1;
  card: RateCard;
  quantity: Quantity;
  distanceM: number;
  rules: PricingRules;
  /** The estimate at request time. */
  price: Price;
  /** The price confirmed at acceptance (adjustment and chemical included). */
  confirmedPrice?: Price;
  schedule: { date: string; startsAt: string; endsAt: string }[];
  settings: {
    priceTolerancePct: number;
    paymentWindowMinutes: number;
    allowCashBalance: boolean;
    actualAreaMaxOverPct: number;
    rescheduleExpiryHours: number;
    maxReschedules: number;
    autoCompleteHours: number | null;
  };
}
export interface CancellationSnapshot {
  ruleId: string;
  scope: string;
  tiers: Tier[];
}
export const priceSnapshotOf = (b: { priceSnapshot: Prisma.JsonValue }) =>
  b.priceSnapshot as unknown as PriceSnapshot;
export const cancellationSnapshotOf = (b: { cancellationSnapshot: Prisma.JsonValue }) =>
  b.cancellationSnapshot as unknown as CancellationSnapshot;
export const windowsOf = (b: { priceSnapshot: Prisma.JsonValue }) =>
  priceSnapshotOf(b).schedule.map((w) => ({
    date: w.date,
    startsAt: new Date(w.startsAt),
    endsAt: new Date(w.endsAt),
  }));

/* ---------------------------------- locking --------------------------------- */

/** Row lock on the booking for the rest of the transaction; null when it does not exist. */
export async function lockBooking(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${id}::uuid FOR UPDATE`;
  return tx.booking.findUnique({ where: { id }, include: partiesInclude });
}
export const partiesInclude = {
  farmer: { select: { id: true, userId: true } },
  provider: { select: { id: true, userId: true, status: true } },
} satisfies Prisma.BookingInclude;
export type LockedBooking = NonNullable<Awaited<ReturnType<typeof lockBooking>>>;

/**
 * Advisory locks on units, always in sorted order so two transactions never wait on each other in
 * a cycle. Same key as availability.service, so blocks and reservations are serialised per unit.
 */
export async function lockUnits(tx: Tx, unitIds: string[]) {
  for (const id of [...new Set(unitIds)].sort())
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"unit:" + id}))`;
}

/* ---------------------------------- writes ---------------------------------- */

/**
 * Guarded update: applies only if the booking is still at the version and status that were read
 * under the lock, and bumps the version. A mismatch means someone else changed it first.
 */
export async function updateBooking(
  tx: Tx,
  booking: { id: string; version: number; status: BookingStatus },
  data: Prisma.BookingUncheckedUpdateManyInput,
) {
  const result = await tx.booking.updateMany({
    where: { id: booking.id, version: booking.version, status: booking.status },
    data: { ...data, version: { increment: 1 } },
  });
  if (result.count !== 1)
    throw new AppError(
      409,
      "CONFLICT_RETRY",
      "This booking was just changed. Reload and try again.",
    );
}
export function recordEvent(
  tx: Tx,
  input: {
    bookingId: string;
    action: string;
    fromStatus: BookingStatus | null;
    toStatus: BookingStatus;
    actorUserId?: string;
    actorRole: BookingActor;
    reason?: string | null;
    meta?: Prisma.InputJsonObject;
  },
) {
  return tx.bookingEvent.create({ data: input });
}
type StatField =
  "requested" | "accepted" | "rejected" | "expired" | "cancelledByProvider" | "completed";
export function bumpStats(tx: Tx, providerId: string, field: StatField) {
  return tx.providerBookingStats.upsert({
    where: { providerId },
    create: { providerId, [field]: 1 },
    update: { [field]: { increment: 1 } },
  });
}
export function releaseAssignments(tx: Tx, bookingId: string, reason: string) {
  return tx.jobAssignment.updateMany({
    where: { bookingId, status: "ACTIVE" },
    data: { status: "RELEASED", releasedReason: reason },
  });
}

/** `MY-<district LGD>-<YYMMDD IST>-<00001>`, sequential per district and IST day. */
export async function nextBookingNo(tx: Tx, district: { id: string; lgdCode: string }, now: Date) {
  const day = istDateKey(now);
  const [{ lastSeq }] = await tx.$queryRaw<{ lastSeq: number }[]>`
    INSERT INTO booking_counters (district_id, day, last_seq)
    VALUES (${district.id}::uuid, ${day}::date, 1)
    ON CONFLICT (district_id, day) DO UPDATE SET last_seq = booking_counters.last_seq + 1
    RETURNING last_seq AS "lastSeq"
  `;
  return `MY-${district.lgdCode}-${day.slice(2).replaceAll("-", "")}-${String(lastSeq).padStart(5, "0")}`;
}

/** Maps the unit/operator exclusion constraints to the API's 409 codes. */
export function mapReservationConflict(error: unknown): never {
  if (isExclusionViolation(error, "ex_assignment_unit"))
    throw new AppError(
      409,
      "UNIT_NOT_AVAILABLE",
      "That machine was just booked for this time. Choose another machine or reject the request.",
    );
  if (isExclusionViolation(error, "ex_assignment_operator"))
    throw new AppError(409, "OPERATOR_BUSY", "That operator already has a job at this time.");
  throw error;
}

export const dateKeyOf = (d: Date) => d.toISOString().slice(0, 10);
