import { database } from "../../config/database.js";
import { AppError } from "../../common/errors/app-error.js";
import { addDays, istInstant } from "../../common/time/ist.js";
import type { UserSummary } from "../auth/auth.types.js";
import { notFound } from "../bookings/bookings.repository.js";
import type { CalendarQuery } from "./scheduling.schema.js";

const names = { select: { id: true, nameEn: true, nameTe: true } } as const;

/**
 * FR-SCH-02: the provider's calendar for at most 31 IST days: every unit, the reserved work on it
 * (with booking, operation, village and crew) and the blocked periods. Optionally one unit.
 */
export async function providerCalendar(user: UserSummary, q: CalendarQuery) {
  const provider = await database.provider.findUnique({
    where: { userId: user.id },
    select: { id: true },
  });
  if (!provider)
    throw new AppError(409, "PROFILE_REQUIRED", "Complete your provider profile first.");
  const start = istInstant(q.from);
  const end = istInstant(addDays(q.to, 1));
  const units = await database.equipmentUnit.findMany({
    where: { equipment: { providerId: provider.id }, ...(q.unitId ? { id: q.unitId } : {}) },
    orderBy: [{ equipment: { createdAt: "asc" } }, { unitLabel: "asc" }, { id: "asc" }],
    select: {
      id: true,
      unitLabel: true,
      status: true,
      equipment: {
        select: {
          id: true,
          make: true,
          model: true,
          status: true,
          category: { select: { id: true, code: true, nameEn: true, nameTe: true } },
        },
      },
    },
  });
  if (q.unitId && units.length === 0) throw notFound();
  const unitIds = units.map((u) => u.id);
  const overlap = { startsAt: { lt: end }, endsAt: { gt: start } };
  const [assignments, blocks] = await Promise.all([
    database.jobAssignment.findMany({
      where: { equipmentUnitId: { in: unitIds }, status: "ACTIVE", ...overlap },
      orderBy: [{ startsAt: "asc" }, { id: "asc" }],
      select: {
        id: true,
        equipmentUnitId: true,
        startsAt: true,
        endsAt: true,
        selfOperated: true,
        operator: { select: { id: true, fullName: true } },
        booking: {
          select: {
            id: true,
            bookingNo: true,
            status: true,
            slot: true,
            operation: { select: { id: true, code: true, nameEn: true, nameTe: true } },
            village: names,
            farmer: { select: { fullName: true } },
          },
        },
      },
    }),
    database.availabilityBlock.findMany({
      where: { equipmentUnitId: { in: unitIds }, ...overlap },
      orderBy: [{ startsAt: "asc" }, { id: "asc" }],
      select: { id: true, equipmentUnitId: true, startsAt: true, endsAt: true, reason: true },
    }),
  ]);
  return {
    from: q.from,
    to: q.to,
    units,
    assignments: assignments.map(({ equipmentUnitId, booking, ...a }) => ({
      ...a,
      unitId: equipmentUnitId,
      booking: {
        id: booking.id,
        bookingNo: booking.bookingNo,
        status: booking.status,
        slot: booking.slot,
        operation: booking.operation,
        village: booking.village,
        farmerName: booking.farmer.fullName,
      },
    })),
    blocks: blocks.map(({ equipmentUnitId, ...b }) => ({ ...b, unitId: equipmentUnitId })),
  };
}
