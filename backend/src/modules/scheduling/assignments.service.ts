import { database } from "../../config/database.js";
import { audit } from "../auth/auth.repository.js";
import type { RequestDetails, UserSummary } from "../auth/auth.types.js";
import { notify, type NotifyInput } from "../notifications/notifications.service.js";
import { freeUnitIds } from "../search/search.repository.js";
import { assertTransition } from "../bookings/booking-machine.js";
import {
  dateKeyOf,
  lockUnits,
  mapReservationConflict,
  notFound,
  recordEvent,
  updateBooking,
} from "../bookings/bookings.repository.js";
import {
  activeAssignments,
  busyOperatorIds,
  conflict,
  eligibleOperator,
  invalid,
  lockFor,
  lockOperator,
  replaceAssignments,
} from "./reservations.js";
import type { AssignInput } from "./scheduling.schema.js";

/**
 * FR-SCH-01..03: the provider puts an operator (or themselves) on a confirmed booking, and may move
 * it to another unit of the same machine. CONFIRMED → SCHEDULED is "assign"; changing either on a
 * SCHEDULED booking is "reassign". Every window of a multi-day job gets the same unit and crew.
 */
export async function assignBooking(
  user: UserSummary,
  id: string,
  input: AssignInput,
  details: RequestDetails,
) {
  try {
    await database.$transaction(async (tx) => {
      const booking = await lockFor(tx, id, user, "PROVIDER");
      const action = booking.status === "SCHEDULED" ? "reassign" : "assign";
      const to = assertTransition(booking.status, action, "PROVIDER", booking);
      if (booking.provider.status !== "APPROVED")
        throw conflict("PROVIDER_NOT_ACTIVE", "Your provider account is not active.");
      const current = await activeAssignments(tx, id);
      if (current.length === 0)
        throw conflict("NO_RESERVATION", "This booking has no reserved machine. Contact support.");
      const spans = current.map((a) => ({ startsAt: a.startsAt, endsAt: a.endsAt }));
      const fromUnitId = current[0].equipmentUnitId;
      const unitId = input.unitId ?? fromUnitId;
      const operator = input.operatorId
        ? await eligibleOperator(tx, booking.providerId, booking.equipmentId, input.operatorId)
        : null;
      const crew = { operatorId: operator?.id ?? null, selfOperated: !operator };
      const before = current[0];
      const sameCrew =
        before.operatorId === crew.operatorId && before.selfOperated === crew.selfOperated;
      if (action === "reassign" && sameCrew && unitId === fromUnitId) return; // nothing to change

      if (unitId !== fromUnitId) {
        const unit = await tx.equipmentUnit.findFirst({
          where: { id: unitId, equipmentId: booking.equipmentId, status: "ACTIVE" },
          select: { id: true },
        });
        if (!unit) throw invalid("unitId", "Choose one of this machine's active units.");
        await lockUnits(tx, [fromUnitId, unitId]);
        const [free] = await freeUnitIds(tx, booking.equipmentId, spans, unitId, booking.id);
        if (!free)
          throw conflict(
            "UNIT_NOT_AVAILABLE",
            "That unit is not free for this booking's time.",
            "unitId",
          );
      }
      if (operator) {
        await lockOperator(tx, operator.id);
        if ((await busyOperatorIds(tx, [operator.id], spans, booking.id)).size > 0)
          throw conflict(
            "OPERATOR_BUSY",
            "That operator already has a job at this time.",
            "operatorId",
          );
      }

      if (unitId !== fromUnitId)
        await replaceAssignments(tx, booking.id, unitId, spans, crew, "REASSIGNED");
      else
        await tx.jobAssignment.updateMany({
          where: { bookingId: booking.id, status: "ACTIVE" },
          data: crew,
        });
      await updateBooking(tx, booking, { status: to });
      await recordEvent(tx, {
        bookingId: booking.id,
        action,
        fromStatus: booking.status,
        toStatus: to,
        actorUserId: user.id,
        actorRole: "PROVIDER",
        meta: {
          unitId,
          ...(unitId !== fromUnitId ? { previousUnitId: fromUnitId } : {}),
          operatorId: crew.operatorId,
          selfOperated: crew.selfOperated,
        },
      });
      await audit(
        tx,
        details,
        action === "assign" ? "BOOKING_ASSIGNED" : "BOOKING_REASSIGNED",
        user.id,
        {
          entityType: "booking",
          entityId: booking.id,
          metadata: { unitId, operatorId: crew.operatorId, selfOperated: crew.selfOperated },
        },
      );
      const params = {
        bookingNo: booking.bookingNo,
        date: dateKeyOf(booking.preferredDate),
        operatorName: operator?.fullName ?? null,
      };
      const messages: NotifyInput[] = [];
      if (!sameCrew || action === "assign")
        messages.push({
          userId: booking.farmer.userId,
          event: "OPERATOR_ASSIGNED",
          params,
          entityType: "booking",
          entityId: booking.id,
        });
      if (operator && operator.id !== before.operatorId)
        messages.push({
          userId: operator.userId,
          event: "OPERATOR_ASSIGNED",
          params,
          entityType: "booking",
          entityId: booking.id,
        });
      await notify(tx, messages);
    });
  } catch (error) {
    mapReservationConflict(error);
  }
}

/**
 * What the assign dialog offers: the machine's active units and the provider's operators allowed
 * on it, each marked free or busy for this booking's windows (other bookings only).
 */
export async function assignOptions(user: UserSummary, id: string) {
  const booking = await database.booking.findFirst({
    where: { id, provider: { userId: user.id } },
    select: { id: true, equipmentId: true, providerId: true },
  });
  if (!booking) throw notFound();
  const current = await activeAssignments(database, id);
  const spans = current.map((a) => ({ startsAt: a.startsAt, endsAt: a.endsAt }));
  const [units, operators] = await Promise.all([
    database.equipmentUnit.findMany({
      where: { equipmentId: booking.equipmentId, status: "ACTIVE" },
      orderBy: [{ unitLabel: "asc" }, { id: "asc" }],
      select: { id: true, unitLabel: true, registrationNo: true },
    }),
    database.operator.findMany({
      where: {
        providerId: booking.providerId,
        status: "ACTIVE",
        user: { status: "ACTIVE" },
        equipment: { some: { equipmentId: booking.equipmentId } },
      },
      orderBy: [{ fullName: "asc" }, { id: "asc" }],
      select: { id: true, fullName: true },
    }),
  ]);
  const free = new Set(
    spans.length ? await freeUnitIds(database, booking.equipmentId, spans, undefined, id) : [],
  );
  const busy = await busyOperatorIds(
    database,
    operators.map((o) => o.id),
    spans,
    id,
  );
  return {
    current: current[0]
      ? {
          unitId: current[0].equipmentUnitId,
          operatorId: current[0].operatorId,
          selfOperated: current[0].selfOperated,
        }
      : null,
    units: units.map((u) => ({ ...u, free: free.has(u.id) })),
    operators: operators.map((o) => ({ ...o, busy: busy.has(o.id) })),
  };
}
