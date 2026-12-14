import type { BookingActor, BookingStatus, Prisma } from "@prisma/client";
import { database } from "../../config/database.js";
import { logger } from "../../config/logger.js";
import { isUniqueViolation } from "../../utils/pg-errors.js";
import { audit } from "../auth/auth.repository.js";
import type { RequestDetails, UserSummary } from "../auth/auth.types.js";
import { notify, type NotifyInput } from "../notifications/notifications.service.js";
import { assertBookableDate } from "../pricing/pricing.service.js";
import { freeUnitIds } from "../search/search.repository.js";
import { getBookingSettings } from "../settings/booking-settings.js";
import { RESCHEDULABLE } from "../bookings/booking-machine.js";
import {
  dateKeyOf,
  lockUnits,
  mapReservationConflict,
  notFound,
  priceSnapshotOf,
  recordEvent,
  systemDetails,
  updateBooking,
  type LockedBooking,
} from "../bookings/bookings.repository.js";
import { planSchedule, scheduleProblemMessages, type Window } from "../bookings/schedule.js";
import type { Slot } from "../../common/time/ist.js";
import {
  activeAssignments,
  busyOperatorIds,
  conflict,
  invalid,
  lockFor,
  lockOperator,
  replaceAssignments,
} from "./reservations.js";
import type { RescheduleInput, RespondInput } from "./scheduling.schema.js";

/**
 * FR-SCH-04..06: either party asks to move a confirmed booking to another date and slot; the other
 * party accepts or declines. One pending request at a time, at most `maxReschedules` accepted (from
 * the booking's snapshot), and a request lapses after `rescheduleExpiryHours` or at the slot start.
 * Acceptance reserves the new period and releases the old one in one transaction; if the new period
 * is no longer free the answer is 409 and the request stays pending.
 */
type Tx = Prisma.TransactionClient;
type Party = "FARMER" | "PROVIDER";
const BATCH = 100;
const date = (key: string) => new Date(key + "T00:00:00Z");
const other = (role: Party): Party => (role === "FARMER" ? "PROVIDER" : "FARMER");
const userOf = (booking: LockedBooking, role: BookingActor) =>
  role === "FARMER" ? booking.farmer.userId : booking.provider.userId;

/** The windows the job would occupy on the new date and slot, with the provider's current hours. */
async function planMove(tx: Tx, booking: LockedBooking, day: string, slot: Slot, now: Date) {
  const settings = await getBookingSettings(tx);
  const range = assertBookableDate(settings, day, now);
  const hours = await tx.providerWorkingHours.findMany({
    where: { providerId: booking.providerId },
    select: { weekday: true, startMinute: true, endMinute: true },
  });
  const plan = planSchedule(hours, day, slot, priceSnapshotOf(booking).quantity.minutes);
  if ("problem" in plan)
    throw conflict(
      "SLOT_UNAVAILABLE",
      scheduleProblemMessages[plan.problem],
      plan.problem === "NEEDS_FULL_DAY" ? "slot" : "date",
    );
  if (plan.windows[0].startsAt < range.earliestStart)
    throw conflict("SLOT_UNAVAILABLE", scheduleProblemMessages.TOO_SOON, "date");
  return plan.windows;
}

/* ---------------------------------- request ---------------------------------- */

export async function requestReschedule(
  user: UserSummary,
  id: string,
  role: Party,
  input: RescheduleInput,
  details: RequestDetails,
) {
  await expirePendingFor(id);
  const now = new Date();
  try {
    await database.$transaction(async (tx) => {
      const booking = await lockFor(tx, id, user, role);
      if (!RESCHEDULABLE.includes(booking.status))
        throw conflict("INVALID_STATE", "Only a confirmed booking can be moved.");
      if (booking.slotStartsAt <= now)
        throw conflict("TOO_LATE_TO_RESCHEDULE", "The work has already started or is due now.");
      const snap = priceSnapshotOf(booking);
      const [pending, accepted] = await Promise.all([
        tx.bookingReschedule.count({ where: { bookingId: id, status: "PENDING" } }),
        tx.bookingReschedule.count({ where: { bookingId: id, status: "ACCEPTED" } }),
      ]);
      if (pending > 0)
        throw conflict("RESCHEDULE_PENDING", "A request to move this booking is already waiting.");
      if (accepted >= snap.settings.maxReschedules)
        throw conflict(
          "RESCHEDULE_LIMIT",
          "This booking cannot be moved again. Cancel it if the date no longer works.",
        );
      const fromDate = dateKeyOf(booking.preferredDate);
      if (input.date === fromDate && input.slot === booking.slot)
        throw invalid("date", "Choose a different date or slot.");
      const windows = await planMove(tx, booking, input.date, input.slot, now);
      const free = await freeUnitIds(tx, booking.equipmentId, windows, undefined, booking.id);
      if (free.length === 0)
        throw conflict("SLOT_UNAVAILABLE", scheduleProblemMessages.UNAVAILABLE, "date");
      const expiresAt = new Date(
        Math.min(
          now.getTime() + snap.settings.rescheduleExpiryHours * 3_600_000,
          booking.slotStartsAt.getTime(),
          windows[0].startsAt.getTime(),
        ),
      );
      const row = await tx.bookingReschedule.create({
        data: {
          bookingId: id,
          requestedByRole: role,
          requestedByUserId: user.id,
          fromDate: booking.preferredDate,
          fromSlot: booking.slot,
          newDate: date(input.date),
          newSlot: input.slot,
          reason: input.reason,
          isWeather: input.weather,
          expiresAt,
        },
        select: { id: true },
      });
      await recordEvent(tx, {
        bookingId: id,
        action: "rescheduleRequested",
        fromStatus: booking.status,
        toStatus: booking.status,
        actorUserId: user.id,
        actorRole: role,
        reason: input.reason,
        meta: { requestId: row.id, date: input.date, slot: input.slot, weather: input.weather },
      });
      await audit(tx, details, "RESCHEDULE_REQUESTED", user.id, {
        entityType: "booking",
        entityId: id,
        metadata: { requestId: row.id, date: input.date, slot: input.slot },
      });
      await notify(tx, {
        userId: userOf(booking, other(role)),
        event: "RESCHEDULE_REQUESTED",
        params: { bookingNo: booking.bookingNo, date: input.date, slot: input.slot },
        entityType: "booking",
        entityId: id,
      });
    });
  } catch (error) {
    if (isUniqueViolation(error, "uq_booking_reschedule_pending"))
      throw conflict("RESCHEDULE_PENDING", "A request to move this booking is already waiting.");
    throw error;
  }
}

/* ---------------------------------- respond ---------------------------------- */

export async function respondReschedule(
  user: UserSummary,
  id: string,
  requestId: string,
  role: Party,
  input: RespondInput,
  details: RequestDetails,
) {
  await expirePendingFor(id);
  const now = new Date();
  try {
    await database.$transaction(async (tx) => {
      const booking = await lockFor(tx, id, user, role);
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM booking_reschedules
        WHERE id = ${requestId}::uuid AND booking_id = ${id}::uuid FOR UPDATE`;
      if (locked.length === 0) throw notFound();
      const request = await tx.bookingReschedule.findUniqueOrThrow({ where: { id: requestId } });
      if (request.status !== "PENDING" || request.expiresAt <= now)
        throw conflict(
          request.status === "PENDING" || request.status === "EXPIRED"
            ? "RESCHEDULE_EXPIRED"
            : "RESCHEDULE_NOT_PENDING",
          "This request is no longer waiting for an answer.",
        );
      if (request.requestedByRole === role)
        throw conflict("RESCHEDULE_OWN_REQUEST", "The other party answers this request.");
      const resolved = {
        respondedByUserId: user.id,
        respondedAt: now,
        responseNote: input.note || null,
      };
      const newDate = dateKeyOf(request.newDate);
      const params = { bookingNo: booking.bookingNo, date: newDate, slot: request.newSlot };
      const requester = request.requestedByUserId;

      if (!input.accept) {
        await tx.bookingReschedule.update({
          where: { id: requestId },
          data: { status: "DECLINED", ...resolved },
        });
        await recordEvent(tx, {
          bookingId: id,
          action: "rescheduleDeclined",
          fromStatus: booking.status,
          toStatus: booking.status,
          actorUserId: user.id,
          actorRole: role,
          reason: input.note || null,
          meta: { requestId },
        });
        await audit(tx, details, "RESCHEDULE_DECLINED", user.id, {
          entityType: "booking",
          entityId: id,
          metadata: { requestId },
        });
        await notify(tx, {
          userId: requester,
          event: "RESCHEDULE_DECLINED",
          params,
          entityType: "booking",
          entityId: id,
        });
        return;
      }

      if (!RESCHEDULABLE.includes(booking.status))
        throw conflict("INVALID_STATE", "Only a confirmed booking can be moved.");
      const windows = await planMove(tx, booking, newDate, request.newSlot, now);
      const current = await activeAssignments(tx, id);
      const units = await tx.equipmentUnit.findMany({
        where: { equipmentId: booking.equipmentId, status: "ACTIVE" },
        select: { id: true },
      });
      await lockUnits(tx, [...units.map((u) => u.id), ...current.map((a) => a.equipmentUnitId)]);
      const free = await freeUnitIds(tx, booking.equipmentId, windows, undefined, id);
      const keep = current[0]?.equipmentUnitId;
      const unitId = keep && free.includes(keep) ? keep : free[0];
      if (!unitId)
        throw conflict(
          "SLOT_UNAVAILABLE",
          "The machine is no longer free then. Decline, or ask for another date.",
        );

      // Keep the crew if they are free at the new time; otherwise the provider assigns again.
      let crew = {
        operatorId: current[0]?.operatorId ?? null,
        selfOperated: current[0]?.selfOperated ?? false,
      };
      let operatorReleased = false;
      if (crew.operatorId) {
        await lockOperator(tx, crew.operatorId);
        if ((await busyOperatorIds(tx, [crew.operatorId], windows, id)).size > 0) {
          crew = { operatorId: null, selfOperated: false };
          operatorReleased = true;
        }
      }
      const to: BookingStatus =
        booking.status === "SCHEDULED" && operatorReleased ? "CONFIRMED" : booking.status;

      await replaceAssignments(tx, id, unitId, windows, crew, "RESCHEDULED");
      const snap = priceSnapshotOf(booking);
      await updateBooking(tx, booking, {
        status: to,
        preferredDate: request.newDate,
        slot: request.newSlot,
        slotStartsAt: windows[0].startsAt,
        slotEndsAt: windows[windows.length - 1].endsAt,
        weatherWaiver: booking.weatherWaiver || request.isWeather,
        priceSnapshot: {
          ...snap,
          schedule: scheduleOf(windows),
        } as unknown as Prisma.InputJsonObject,
      });
      await tx.bookingReschedule.update({
        where: { id: requestId },
        data: { status: "ACCEPTED", ...resolved },
      });
      await recordEvent(tx, {
        bookingId: id,
        action: "reschedule",
        fromStatus: booking.status,
        toStatus: to,
        actorUserId: user.id,
        actorRole: role,
        reason: input.note || null,
        meta: {
          requestId,
          from: { date: dateKeyOf(booking.preferredDate), slot: booking.slot },
          to: { date: newDate, slot: request.newSlot },
          unitId,
          operatorReleased,
          weather: request.isWeather,
        },
      });
      await audit(tx, details, "BOOKING_RESCHEDULED", user.id, {
        entityType: "booking",
        entityId: id,
        metadata: { requestId, date: newDate, slot: request.newSlot, operatorReleased },
      });
      const messages: NotifyInput[] = [
        {
          userId: requester,
          event: "RESCHEDULE_ACCEPTED",
          params: { ...params, operatorReleased },
          entityType: "booking",
          entityId: id,
        },
      ];
      if (crew.operatorId && current[0]?.operator)
        messages.push({
          userId: current[0].operator.userId,
          event: "RESCHEDULE_ACCEPTED",
          params,
          entityType: "booking",
          entityId: id,
        });
      await notify(tx, messages);
    });
  } catch (error) {
    mapReservationConflict(error);
  }
}

const scheduleOf = (windows: Window[]) =>
  windows.map((w) => ({
    date: w.date,
    startsAt: w.startsAt.toISOString(),
    endsAt: w.endsAt.toISOString(),
  }));

/* ------------------------------ expiry, withdrawal ----------------------------- */

/** Expires one lapsed request (skips it if someone is answering it right now). */
async function expireOne(requestId: string, now: Date, details = systemDetails()) {
  return database.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM booking_reschedules
      WHERE id = ${requestId}::uuid AND status = 'PENDING' AND expires_at <= ${now}::timestamptz
      FOR UPDATE SKIP LOCKED`;
    if (rows.length === 0) return false;
    const request = await tx.bookingReschedule.update({
      where: { id: requestId },
      data: { status: "EXPIRED", respondedAt: now },
      select: {
        bookingId: true,
        requestedByUserId: true,
        newDate: true,
        newSlot: true,
        booking: { select: { bookingNo: true, status: true } },
      },
    });
    await recordEvent(tx, {
      bookingId: request.bookingId,
      action: "rescheduleExpired",
      fromStatus: request.booking.status,
      toStatus: request.booking.status,
      actorRole: "SYSTEM",
      meta: { requestId },
    });
    await audit(tx, details, "RESCHEDULE_EXPIRED", undefined, {
      entityType: "booking",
      entityId: request.bookingId,
      metadata: { requestId },
    });
    await notify(tx, {
      userId: request.requestedByUserId,
      event: "RESCHEDULE_EXPIRED",
      params: {
        bookingNo: request.booking.bookingNo,
        date: dateKeyOf(request.newDate),
        slot: request.newSlot,
      },
      entityType: "booking",
      entityId: request.bookingId,
    });
    return true;
  });
}

async function expireWhere(where: Prisma.BookingRescheduleWhereInput, now: Date) {
  const due = await database.bookingReschedule.findMany({
    where: { ...where, status: "PENDING", expiresAt: { lte: now } },
    orderBy: { expiresAt: "asc" },
    take: BATCH,
    select: { id: true },
  });
  let changed = 0;
  for (const { id } of due) {
    try {
      if (await expireOne(id, now)) changed++;
    } catch (error) {
      logger.error(
        { requestId: id, error: error instanceof Error ? error.message : String(error) },
        "Could not expire a reschedule request",
      );
    }
  }
  return changed;
}
/** Scheduler task: lapsed requests become EXPIRED and the requester is told. */
export const expireReschedules = (now = new Date()) => expireWhere({}, now);
/** Before acting on a booking, settle its own lapsed request (correctness without the scheduler). */
export const expirePendingFor = (bookingId: string, now = new Date()) =>
  expireWhere({ bookingId }, now);

/** A cancelled booking cannot move: its pending request is withdrawn in the same transaction. */
export function withdrawPendingReschedules(tx: Tx, bookingId: string, now: Date) {
  return tx.bookingReschedule.updateMany({
    where: { bookingId, status: "PENDING" },
    data: { status: "WITHDRAWN", respondedAt: now },
  });
}

/* ----------------------------------- views ----------------------------------- */

/**
 * The reschedule part of a booking view: the pending request (if any), how many moves are used and
 * allowed, and which reschedule actions this party may take now.
 */
export async function rescheduleSummary(
  booking: {
    id: string;
    status: BookingStatus;
    slotStartsAt: Date;
    priceSnapshot: Prisma.JsonValue;
  },
  actor: Party,
  now = new Date(),
) {
  const rows = await database.bookingReschedule.findMany({
    where: { bookingId: booking.id },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: {
      id: true,
      requestedByRole: true,
      fromDate: true,
      fromSlot: true,
      newDate: true,
      newSlot: true,
      reason: true,
      isWeather: true,
      status: true,
      expiresAt: true,
      respondedAt: true,
      responseNote: true,
      createdAt: true,
    },
  });
  const max = priceSnapshotOf(booking).settings.maxReschedules;
  const accepted = rows.filter((r) => r.status === "ACCEPTED").length;
  const live = (r: (typeof rows)[number]) => r.status === "PENDING" && r.expiresAt > now;
  const pending = rows.find(live) ?? null;
  const present = (r: (typeof rows)[number]) => ({
    id: r.id,
    requestedBy: r.requestedByRole,
    mine: r.requestedByRole === actor,
    from: { date: dateKeyOf(r.fromDate), slot: r.fromSlot },
    to: { date: dateKeyOf(r.newDate), slot: r.newSlot },
    reason: r.reason,
    weather: r.isWeather,
    status: live(r) ? r.status : r.status === "PENDING" ? "EXPIRED" : r.status,
    expiresAt: r.expiresAt,
    respondedAt: r.respondedAt,
    responseNote: r.responseNote,
    createdAt: r.createdAt,
  });
  const open = RESCHEDULABLE.includes(booking.status) && booking.slotStartsAt > now;
  const actions: ("requestReschedule" | "respondReschedule")[] = [];
  if (open && !pending && accepted < max) actions.push("requestReschedule");
  if (open && pending && pending.requestedByRole !== actor) actions.push("respondReschedule");
  return {
    reschedule: {
      pending: pending ? present(pending) : null,
      accepted,
      max,
      history: rows.filter((r) => !live(r)).map(present),
    },
    actions,
  };
}
