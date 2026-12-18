import { Prisma } from "@prisma/client";
import { database } from "../../config/database.js";
import { AppError } from "../../common/errors/app-error.js";
import type { UserSummary } from "../auth/auth.types.js";
import { lockBooking, notFound } from "../bookings/bookings.repository.js";

/**
 * Shared pieces of scheduling (implementation plan §10): who may work a booking, whether they are
 * free, and moving a booking's reservation in one step. The exclusion constraints on
 * job_assignments stay the final guard; these checks give the friendly error first.
 */
type Tx = Prisma.TransactionClient;
type Client = Tx | typeof database;
export interface Span {
  startsAt: Date;
  endsAt: Date;
}
export interface Crew {
  operatorId: string | null;
  selfOperated: boolean;
}

export const conflict = (code: string, message: string, field?: string) =>
  new AppError(409, code, message, field ? [{ field, message }] : []);
export const invalid = (field: string, message: string) =>
  new AppError(422, "VALIDATION_ERROR", message, [{ field, message }]);

/** Locks the booking and checks the caller is its farmer or provider; anything else is a 404. */
export async function lockFor(tx: Tx, id: string, user: UserSummary, role: "FARMER" | "PROVIDER") {
  const booking = await lockBooking(tx, id);
  const party = role === "FARMER" ? booking?.farmer : booking?.provider;
  if (!booking || party?.userId !== user.id) throw notFound();
  return booking;
}

/** The booking's live reservation rows, first window first. */
export function activeAssignments(client: Client, bookingId: string) {
  return client.jobAssignment.findMany({
    where: { bookingId, status: "ACTIVE" },
    orderBy: { startsAt: "asc" },
    select: {
      id: true,
      equipmentUnitId: true,
      operatorId: true,
      selfOperated: true,
      startsAt: true,
      endsAt: true,
      operator: { select: { id: true, fullName: true, userId: true } },
    },
  });
}

/** Serialises everything that reserves one operator (same idea as the per-unit locks). */
export async function lockOperator(tx: Tx, operatorId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"operator:" + operatorId}))`;
}

/**
 * An operator who may work this booking: active, with an active account, belonging to the
 * provider and allowed on this machine. Anything else is a validation error on `operatorId`.
 */
export async function eligibleOperator(
  client: Client,
  providerId: string,
  equipmentId: string,
  operatorId: string,
) {
  const operator = await client.operator.findFirst({
    where: {
      id: operatorId,
      providerId,
      status: "ACTIVE",
      user: { status: "ACTIVE" },
      equipment: { some: { equipmentId } },
    },
    select: { id: true, fullName: true, userId: true },
  });
  if (!operator)
    throw invalid("operatorId", "Choose an active operator who is allowed on this machine.");
  return operator;
}

const ranges = (spans: Span[]) =>
  Prisma.join(
    spans.map(
      (w) => Prisma.sql`tstzrange(${w.startsAt}::timestamptz, ${w.endsAt}::timestamptz, '[)')`,
    ),
  );

/** Which of these operators already work another booking during any of the spans. */
export async function busyOperatorIds(
  client: Client,
  operatorIds: string[],
  spans: Span[],
  excludeBookingId: string,
): Promise<Set<string>> {
  if (operatorIds.length === 0 || spans.length === 0) return new Set();
  const rows = await client.$queryRaw<{ id: string }[]>`
    SELECT DISTINCT a.operator_id AS id
    FROM job_assignments a, unnest(ARRAY[${ranges(spans)}]) AS r(range)
    WHERE a.operator_id IN (${Prisma.join(operatorIds.map((id) => Prisma.sql`${id}::uuid`))})
      AND a.status = 'ACTIVE' AND a.booking_id <> ${excludeBookingId}::uuid
      AND tstzrange(a.starts_at, a.ends_at, '[)') && r.range`;
  return new Set(rows.map((r) => r.id));
}

/**
 * Moves the booking's reservation: the current rows are released and one row per span is created
 * on `unitId` with the crew. Releasing first means the booking never conflicts with itself.
 */
export async function replaceAssignments(
  tx: Tx,
  bookingId: string,
  unitId: string,
  spans: Span[],
  crew: Crew,
  reason: "REASSIGNED" | "RESCHEDULED",
) {
  await tx.jobAssignment.updateMany({
    where: { bookingId, status: "ACTIVE" },
    data: { status: "RELEASED", releasedReason: reason },
  });
  await tx.jobAssignment.createMany({
    data: spans.map((w) => ({
      bookingId,
      equipmentUnitId: unitId,
      operatorId: crew.operatorId,
      selfOperated: crew.selfOperated,
      startsAt: w.startsAt,
      endsAt: w.endsAt,
    })),
  });
}

/** True while the unit, operator or machine still has reserved work that has not ended. */
export async function hasFutureWork(
  client: Client,
  where: Prisma.JobAssignmentWhereInput,
  now = new Date(),
) {
  return (
    (await client.jobAssignment.count({
      where: { ...where, status: "ACTIVE", endsAt: { gt: now } },
    })) > 0
  );
}
