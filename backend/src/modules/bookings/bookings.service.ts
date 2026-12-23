import { jobOtpSummary } from "../job-otp/job-otp.service.js";
import type { BookingActor, BookingStatus, Prisma } from "@prisma/client";
import { database } from "../../config/database.js";
import { AppError } from "../../common/errors/app-error.js";
import { toHundredths } from "../../common/money.js";
import { audit } from "../auth/auth.repository.js";
import type { RequestDetails, UserSummary } from "../auth/auth.types.js";
import { notify } from "../notifications/notifications.service.js";
import { paymentsOf, sendRefundsFor } from "../payments/payments.service.js";
import { adjustmentLimit, price } from "../pricing/pricing.js";
import { approxKm, quote } from "../pricing/pricing.service.js";
import { freeUnitIds } from "../search/search.repository.js";
import { search } from "../search/search.service.js";
import { applyCancel, settleDeadlines } from "./booking-actions.js";
import { expirePendingFor, rescheduleSummary } from "../scheduling/reschedule.service.js";
import {
  autoCompleteDue,
  completionSummary,
  jobPhotosSelect,
} from "../completion/completion.service.js";
import {
  allowedActions,
  assertTransition,
  buckets,
  LOCATION_VISIBLE,
  OPEN_STATUSES,
} from "./booking-machine.js";
import type {
  AcceptInput,
  AdminListQuery,
  CreateBookingInput,
  ListQuery,
} from "./bookings.schema.js";
import { maskMobile } from "../farmers/farmers.service.js";
import { jurisdictionWhere } from "../rbac/jurisdiction.js";
import {
  bumpStats,
  cancellationSnapshotOf,
  dateKeyOf,
  lockBooking,
  lockUnits,
  mapReservationConflict,
  nextBookingNo,
  notFound,
  priceSnapshotOf,
  recordEvent,
  updateBooking,
  windowsOf,
  type CancellationSnapshot,
  type LockedBooking,
  type PriceSnapshot,
} from "./bookings.repository.js";
import { scheduleProblemMessages } from "./schedule.js";

type Tx = Prisma.TransactionClient;
const conflict = (code: string, message: string, field?: string) =>
  new AppError(409, code, message, field ? [{ field, message }] : []);

/* --------------------------------- identity --------------------------------- */

async function farmerIdOf(userId: string) {
  const farmer = await database.farmer.findUnique({ where: { userId }, select: { id: true } });
  if (!farmer) throw new AppError(409, "PROFILE_REQUIRED", "Complete your farmer profile first.");
  return farmer.id;
}
async function providerIdOf(userId: string) {
  const provider = await database.provider.findUnique({ where: { userId }, select: { id: true } });
  if (!provider)
    throw new AppError(409, "PROFILE_REQUIRED", "Complete your provider profile first.");
  return provider.id;
}
/** Locks the booking and checks the caller is its farmer or provider; anything else is a 404. */
async function lockOwned(tx: Tx, id: string, user: UserSummary, role: "FARMER" | "PROVIDER") {
  const booking = await lockBooking(tx, id);
  const party = role === "FARMER" ? booking?.farmer : booking?.provider;
  if (!booking || party?.userId !== user.id) throw notFound();
  return booking;
}

/* ---------------------------------- create ---------------------------------- */

/**
 * FR-BKG-01..07: a farmer requests a service. The price is computed by the server through the same
 * quote as the estimate and snapshotted with the cancellation rule; no unit is reserved until the
 * provider accepts.
 */
export async function createBooking(
  user: UserSummary,
  input: CreateBookingInput,
  details: RequestDetails,
) {
  const now = new Date();
  const id = await database.$transaction(async (tx) => {
    const q = await quote(tx, user, input);
    if (!q.availability?.available || q.availability.schedule.length === 0) {
      const reason = q.availability?.reason ?? "UNAVAILABLE";
      throw conflict(
        "SLOT_UNAVAILABLE",
        scheduleProblemMessages[reason],
        reason === "NEEDS_FULL_DAY" ? "slot" : "date",
      );
    }
    if (input.cropId) {
      const crop = await tx.crop.findFirst({ where: { id: input.cropId, isActive: true } });
      if (!crop)
        throw new AppError(422, "VALIDATION_ERROR", "Choose a crop from the list.", [
          { field: "cropId", message: "Choose a crop from the list." },
        ]);
    }
    const settings = q.settings;

    // FR-BKG-07: one open request per plot, operation and date (configurable). The advisory lock
    // makes two simultaneous requests for the same plot queue up behind each other.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"plot:" + q.plot.id}))`;
    const open = await tx.booking.count({
      where: {
        plotId: q.plot.id,
        operationId: q.service.operationId,
        preferredDate: new Date(input.date + "T00:00:00Z"),
        status: { in: OPEN_STATUSES },
      },
    });
    if (open >= settings.maxOpenRequestsPerPlotOperationDate)
      throw conflict(
        "DUPLICATE_REQUEST",
        "You already have an open booking for this work on this plot and date.",
      );

    const schedule = q.availability.schedule;
    const firstStart = schedule[0].startsAt;
    const acceptDeadline = new Date(
      Math.min(
        now.getTime() + settings.acceptWindowMinutes * 60_000,
        firstStart.getTime() - settings.acceptBeforeSlotMinutes * 60_000,
      ),
    );
    if (acceptDeadline.getTime() <= now.getTime() + 60_000)
      throw conflict(
        "TOO_LATE_TO_REQUEST",
        "It is too late to request this slot. Choose a later date.",
        "date",
      );

    const plot = await tx.farmerPlot.findUniqueOrThrow({
      where: { id: q.plot.id },
      select: { latitude: true, longitude: true, farmerId: true },
    });
    const district = await tx.district.findUniqueOrThrow({
      where: { id: q.plot.districtId },
      select: { id: true, lgdCode: true },
    });
    const snapshot: PriceSnapshot = {
      version: 1,
      card: q.rateCard,
      quantity: q.quantity,
      distanceM: q.distanceM,
      rules: {
        platformFee: settings.platformFee,
        taxPct: settings.taxPct,
        advancePct: settings.advancePct,
      },
      price: q.price,
      schedule: schedule.map((w) => ({
        date: w.date,
        startsAt: w.startsAt.toISOString(),
        endsAt: w.endsAt.toISOString(),
      })),
      settings: {
        priceTolerancePct: settings.priceTolerancePct,
        paymentWindowMinutes: settings.paymentWindowMinutes,
        allowCashBalance: settings.allowCashBalance,
        actualAreaMaxOverPct: settings.actualAreaMaxOverPct,
        rescheduleExpiryHours: settings.rescheduleExpiryHours,
        maxReschedules: settings.maxReschedules,
        autoCompleteHours: settings.autoCompleteHours,
      },
    };
    const cancellation: CancellationSnapshot = {
      ruleId: q.rule.id,
      scope: q.rule.scope,
      tiers: q.rule.tiers,
    };
    const booking = await tx.booking.create({
      data: {
        bookingNo: await nextBookingNo(tx, district, now),
        farmerId: plot.farmerId,
        providerId: q.service.providerId,
        equipmentId: q.service.equipmentId,
        equipmentServiceId: q.service.id,
        operationId: q.service.operationId,
        cropId: input.cropId,
        plotId: q.plot.id,
        districtId: q.plot.districtId,
        mandalId: q.plot.mandalId,
        villageId: q.plot.villageId,
        plotLatitude: plot.latitude,
        plotLongitude: plot.longitude,
        distanceM: Math.round(q.distanceM),
        pricingBasis: q.rateCard.pricingBasis,
        requestedAreaAcres: (input.areaAcres ?? q.plot.extentH / 100).toFixed(2),
        requestedHours:
          q.quantity.basis === "HOUR" ? (q.quantity.quantityH / 100).toFixed(2) : null,
        requestedDays: q.quantity.basis === "DAY" ? q.quantity.quantityH / 100 : null,
        preferredDate: new Date(input.date + "T00:00:00Z"),
        slot: input.slot,
        slotStartsAt: firstStart,
        slotEndsAt: schedule[schedule.length - 1].endsAt,
        chemicalBy: input.chemicalBy,
        instructions: input.instructions || null,
        paymentMode: q.paymentMode,
        estimatePaise: q.price.totalPaise,
        advancePaise: q.price.advancePaise,
        priceSnapshot: snapshot as unknown as Prisma.InputJsonObject,
        cancellationSnapshot: cancellation as unknown as Prisma.InputJsonObject,
        acceptDeadline,
      },
      select: { id: true, bookingNo: true },
    });
    await recordEvent(tx, {
      bookingId: booking.id,
      action: "create",
      fromStatus: null,
      toStatus: "REQUESTED",
      actorUserId: user.id,
      actorRole: "FARMER",
    });
    await audit(tx, details, "BOOKING_CREATED", user.id, {
      entityType: "booking",
      entityId: booking.id,
      metadata: { bookingNo: booking.bookingNo, estimatePaise: q.price.totalPaise },
    });
    await bumpStats(tx, q.service.providerId, "requested");
    const provider = await tx.provider.findUniqueOrThrow({
      where: { id: q.service.providerId },
      select: { userId: true },
    });
    await notify(tx, {
      userId: provider.userId,
      event: "BOOKING_REQUESTED",
      params: { bookingNo: booking.bookingNo },
      entityType: "booking",
      entityId: booking.id,
    });
    return booking.id;
  });
  return farmerView(user, id);
}

/* ------------------------------ provider actions ------------------------------ */

/** FR-ACC-03/04: accept, optionally adjusting the price, and reserve a unit for every window. */
export async function acceptBooking(
  user: UserSummary,
  id: string,
  input: AcceptInput,
  details: RequestDetails,
) {
  await settleDeadlines(id);
  const now = new Date();
  try {
    await database.$transaction(async (tx) => {
      const booking = await lockOwned(tx, id, user, "PROVIDER");
      const to = assertTransition(booking.status, "accept", "PROVIDER", booking);
      if (booking.acceptDeadline <= now)
        throw conflict("REQUEST_EXPIRED", "This request has expired.");
      if (booking.provider.status !== "APPROVED")
        throw conflict("PROVIDER_NOT_ACTIVE", "Your provider account is not active.");
      const snap = priceSnapshotOf(booking);
      if (input.chemicalPaise > 0 && booking.chemicalBy !== "PROVIDER")
        throw new AppError(422, "VALIDATION_ERROR", "The farmer brings the chemical.", [
          { field: "chemicalPaise", message: "The farmer did not ask you to supply the chemical." },
        ]);
      const limit = adjustmentLimit(
        snap.price.basePaise,
        snap.price.travelPaise,
        snap.settings.priceTolerancePct,
      );
      if (Math.abs(input.adjustmentPaise) > limit)
        throw new AppError(422, "VALIDATION_ERROR", "The adjustment is too large.", [
          {
            field: "adjustmentPaise",
            message: `The adjustment can be at most ${(limit / 100).toFixed(2)} rupees either way.`,
          },
        ]);
      const confirmed = price({
        card: snap.card,
        quantity: snap.quantity,
        distanceM: snap.distanceM,
        adjustmentPaise: input.adjustmentPaise,
        chemicalPaise: input.chemicalPaise,
        rules: snap.rules,
        paymentMode: booking.paymentMode,
      });

      // Reserve one unit for every window. Locks first (sorted), then the free check; the
      // exclusion constraint is the final guard against a race the check could miss.
      const equipment = await tx.equipment.findUnique({
        where: { id: booking.equipmentId },
        select: { status: true, units: { where: { status: "ACTIVE" }, select: { id: true } } },
      });
      if (!equipment || equipment.status !== "ACTIVE")
        throw conflict("EQUIPMENT_INACTIVE", "This machine is not active any more.");
      const candidates = equipment.units.map((u) => u.id);
      if (input.unitId && !candidates.includes(input.unitId))
        throw new AppError(422, "VALIDATION_ERROR", "Choose one of this machine's active units.", [
          { field: "unitId", message: "Choose one of this machine's active units." },
        ]);
      await lockUnits(tx, input.unitId ? [input.unitId] : candidates);
      const windows = windowsOf(booking);
      const [unitId] = await freeUnitIds(tx, booking.equipmentId, windows, input.unitId);
      if (!unitId)
        throw conflict(
          "UNIT_NOT_AVAILABLE",
          "No unit of this machine is free for this time. Reject the request or free a unit.",
        );
      await tx.jobAssignment.createMany({
        data: windows.map((w) => ({
          bookingId: booking.id,
          equipmentUnitId: unitId,
          startsAt: w.startsAt,
          endsAt: w.endsAt,
        })),
      });

      const online = booking.paymentMode === "ONLINE_ADVANCE";
      const paymentDeadline = online
        ? new Date(
            Math.min(
              now.getTime() + snap.settings.paymentWindowMinutes * 60_000,
              booking.slotStartsAt.getTime(),
            ),
          )
        : null;
      await updateBooking(tx, booking, {
        status: to,
        paymentStatus: online ? "ADVANCE_DUE" : "NOT_DUE",
        adjustmentPaise: input.adjustmentPaise,
        chemicalPaise: input.chemicalPaise,
        confirmedTotalPaise: confirmed.totalPaise,
        advancePaise: confirmed.advancePaise,
        paymentDeadline,
        priceSnapshot: { ...snap, confirmedPrice: confirmed } as unknown as Prisma.InputJsonObject,
      });
      await recordEvent(tx, {
        bookingId: booking.id,
        action: "accept",
        fromStatus: booking.status,
        toStatus: to,
        actorUserId: user.id,
        actorRole: "PROVIDER",
        reason: input.note || null,
        meta: {
          unitId,
          adjustmentPaise: input.adjustmentPaise,
          chemicalPaise: input.chemicalPaise,
          totalPaise: confirmed.totalPaise,
        },
      });
      await audit(tx, details, "BOOKING_ACCEPTED", user.id, {
        entityType: "booking",
        entityId: booking.id,
        metadata: { unitId, totalPaise: confirmed.totalPaise },
      });
      await bumpStats(tx, booking.providerId, "accepted");
      await notify(tx, {
        userId: booking.farmer.userId,
        event: online ? "BOOKING_ACCEPTED_PAY_ADVANCE" : "BOOKING_CONFIRMED",
        params: { bookingNo: booking.bookingNo },
        entityType: "booking",
        entityId: booking.id,
      });
    });
  } catch (error) {
    mapReservationConflict(error);
  }
  return providerView(user, id);
}

/** FR-ACC-02: decline with a reason from the master list. */
export async function rejectBooking(
  user: UserSummary,
  id: string,
  input: { reasonCode: string; note?: string },
  details: RequestDetails,
) {
  await settleDeadlines(id);
  await database.$transaction(async (tx) => {
    const booking = await lockOwned(tx, id, user, "PROVIDER");
    const to = assertTransition(booking.status, "reject", "PROVIDER", booking);
    const reason = await tx.rejectionReason.findFirst({
      where: { code: input.reasonCode, isActive: true },
    });
    if (!reason)
      throw new AppError(422, "VALIDATION_ERROR", "Choose a reason from the list.", [
        { field: "reasonCode", message: "Choose a reason from the list." },
      ]);
    await updateBooking(tx, booking, {
      status: to,
      rejectReasonCode: reason.code,
      rejectNote: input.note ?? null,
    });
    await recordEvent(tx, {
      bookingId: booking.id,
      action: "reject",
      fromStatus: booking.status,
      toStatus: to,
      actorUserId: user.id,
      actorRole: "PROVIDER",
      reason: input.note ?? null,
      meta: { reasonCode: reason.code },
    });
    await audit(tx, details, "BOOKING_REJECTED", user.id, {
      entityType: "booking",
      entityId: booking.id,
      metadata: { reasonCode: reason.code },
    });
    await bumpStats(tx, booking.providerId, "rejected");
    await notify(tx, {
      userId: booking.farmer.userId,
      event: "BOOKING_REJECTED",
      params: { bookingNo: booking.bookingNo },
      entityType: "booking",
      entityId: booking.id,
    });
  });
  return providerView(user, id);
}

/** Cancellation by either party (refund rules in booking-actions.cancellationMoney). */
export async function cancelBooking(
  user: UserSummary,
  id: string,
  role: "FARMER" | "PROVIDER",
  input: { reason: string; weather?: boolean },
  details: RequestDetails,
) {
  await settleDeadlines(id);
  await database.$transaction(async (tx) => {
    const booking = await lockOwned(tx, id, user, role);
    await applyCancel(tx, booking, {
      actor: role,
      actorUserId: user.id,
      reason: input.reason,
      weather: role === "PROVIDER" ? input.weather : false,
      details,
      now: new Date(),
    });
  });
  // Refunds created by the cancellation go to the gateway now; the poller retries failures.
  await sendRefundsFor(id);
  return role === "FARMER" ? farmerView(user, id) : providerView(user, id);
}

/* ----------------------------------- reads ----------------------------------- */

const names = { select: { id: true, nameEn: true, nameTe: true } } as const;
const detailInclude = {
  farmer: {
    select: { id: true, userId: true, fullName: true, user: { select: { mobile: true } } },
  },
  provider: { select: { id: true, userId: true, name: true, type: true, mobile: true } },
  equipment: {
    select: {
      id: true,
      make: true,
      model: true,
      year: true,
      category: { select: { id: true, code: true, nameEn: true, nameTe: true } },
    },
  },
  operation: { select: { id: true, code: true, nameEn: true, nameTe: true } },
  crop: { select: { id: true, code: true, nameEn: true, nameTe: true } },
  plot: { select: { id: true, surveyNo: true } },
  village: names,
  mandal: names,
  district: names,
  rejectReason: { select: { code: true, nameEn: true, nameTe: true } },
  events: {
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      action: true,
      fromStatus: true,
      toStatus: true,
      actorRole: true,
      reason: true,
      createdAt: true,
    },
  },
  assignments: {
    where: { status: "ACTIVE" },
    orderBy: { startsAt: "asc" },
    select: {
      startsAt: true,
      endsAt: true,
      selfOperated: true,
      unit: { select: { id: true, unitLabel: true } },
      operator: { select: { id: true, fullName: true, user: { select: { mobile: true } } } },
    },
  },
  jobPhotos: jobPhotosSelect,
} satisfies Prisma.BookingInclude;
type DetailRow = Prisma.BookingGetPayload<{ include: typeof detailInclude }>;

function common(row: DetailRow, actor: BookingActor) {
  const snap = priceSnapshotOf(row);
  return {
    id: row.id,
    bookingNo: row.bookingNo,
    version: row.version,
    status: row.status,
    paymentStatus: row.paymentStatus,
    paymentMode: row.paymentMode,
    operation: row.operation,
    equipment: row.equipment,
    crop: row.crop,
    place: { village: row.village, mandal: row.mandal, district: row.district },
    request: {
      equipmentServiceId: row.equipmentServiceId,
      pricingBasis: row.pricingBasis,
      areaAcres: Number(row.requestedAreaAcres),
      hours: row.requestedHours === null ? null : Number(row.requestedHours),
      days: row.requestedDays,
      date: dateKeyOf(row.preferredDate),
      slot: row.slot,
      chemicalBy: row.chemicalBy,
      instructions: row.instructions,
    },
    schedule: snap.schedule,
    price: {
      estimate: snap.price,
      confirmed: snap.confirmedPrice ?? null,
      totalPaise: row.confirmedTotalPaise ?? row.estimatePaise,
      advancePaise: row.advancePaise,
      quantity: {
        basis: snap.quantity.basis,
        value: snap.quantity.quantityH / 100,
        derived: snap.quantity.derived,
      },
    },
    money: {
      paidOnlinePaise: row.paidOnlinePaise,
      cashCollectedPaise: row.cashCollectedPaise,
      refundedPaise: row.refundedPaise,
      cancellationFeePaise: row.cancellationFeePaise,
    },
    cancellationTerms:
      row.paymentMode === "CASH_ON_COMPLETION" ? null : cancellationSnapshotOf(row),
    distanceKm: approxKm(row.distanceM),
    deadlines: { acceptBy: row.acceptDeadline, payBy: row.paymentDeadline },
    rejection: row.rejectReason ? { reason: row.rejectReason, note: row.rejectNote } : null,
    cancellation: row.cancelledAt
      ? {
          byRole: row.cancelledByRole,
          reason: row.cancelReason,
          at: row.cancelledAt,
          weatherWaiver: row.weatherWaiver,
        }
      : null,
    timeline: row.events,
    crew: crewOf(row),
    allowedActions: allowedActions(row.status, actor),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** Who works the job: from SCHEDULED, the assigned operator or the provider themselves. */
function crewOf(row: DetailRow) {
  const first = row.assignments[0];
  if (!first || (!first.operator && !first.selfOperated)) return null;
  const visible = LOCATION_VISIBLE.includes(row.status);
  return {
    selfOperated: first.selfOperated,
    operator: first.operator
      ? {
          id: first.operator.id,
          name: first.operator.fullName,
          mobile: visible ? first.operator.user.mobile : null,
        }
      : null,
  };
}
/** Adds the reschedule state and the reschedule actions this party may take. */
async function withReschedule<T extends { allowedActions: string[] }>(
  view: T,
  row: DetailRow,
  actor: "FARMER" | "PROVIDER",
) {
  const { reschedule, actions } = await rescheduleSummary(row, actor);
  const done = await completionSummary(row, actor, [...view.allowedActions, ...actions]);
  return { ...view, reschedule, ...done };
}

async function loadDetail(where: Prisma.BookingWhereInput) {
  const row = await database.booking.findFirst({ where, include: detailInclude });
  if (!row) throw notFound();
  return row;
}

/** The farmer's view: provider contact only once the booking is confirmed. */
export async function farmerView(user: UserSummary, id: string) {
  const row = await loadDetail({ id, farmer: { userId: user.id } });
  const visible = LOCATION_VISIBLE.includes(row.status);
  return withReschedule(
    {
      ...common(row, "FARMER"),
      payments: await paymentsOf(row.id),
      /** Whether the farmer can ask for a start or completion code now (never the code itself). */
      jobOtp: await jobOtpSummary(row),
      plot: row.plot,
      provider: {
        id: row.provider.id,
        name: row.provider.name,
        type: row.provider.type,
        mobile: visible ? row.provider.mobile : null,
      },
    },
    row,
    "FARMER",
  );
}
/**
 * The provider's view (implementation plan §8.2): village, distance, crop, area and instructions on
 * a request; the farmer's mobile, the plot pin and a directions link only from CONFIRMED.
 */
export async function providerView(user: UserSummary, id: string) {
  const row = await loadDetail({ id, provider: { userId: user.id } });
  const visible = LOCATION_VISIBLE.includes(row.status);
  const lat = Number(row.plotLatitude);
  const lng = Number(row.plotLongitude);
  const snap = priceSnapshotOf(row);
  return withReschedule(
    {
      ...common(row, "PROVIDER"),
      payments: await paymentsOf(row.id),
      farmer: { name: row.farmer.fullName, mobile: visible ? row.farmer.user.mobile : null },
      plot: {
        surveyNo: row.plot.surveyNo,
        location: visible
          ? {
              lat,
              lng,
              directionsUrl: `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`,
            }
          : null,
      },
      reservedUnits: row.assignments,
      /** How far the provider may move the price at acceptance (FR-ACC-04), either way. */
      adjustmentLimitPaise: adjustmentLimit(
        snap.price.basePaise,
        snap.price.travelPaise,
        snap.settings.priceTolerancePct,
      ),
    },
    row,
    "PROVIDER",
  );
}

const listSelect = {
  id: true,
  bookingNo: true,
  status: true,
  paymentStatus: true,
  paymentMode: true,
  preferredDate: true,
  slot: true,
  estimatePaise: true,
  confirmedTotalPaise: true,
  acceptDeadline: true,
  paymentDeadline: true,
  createdAt: true,
  operation: { select: { id: true, code: true, nameEn: true, nameTe: true } },
  village: names,
  provider: { select: { id: true, name: true } },
  farmer: { select: { fullName: true } },
} satisfies Prisma.BookingSelect;

async function list(where: Prisma.BookingWhereInput, q: ListQuery, actor: BookingActor) {
  const filter: Prisma.BookingWhereInput = q.bucket
    ? { AND: [where, { status: { in: buckets[q.bucket] as BookingStatus[] } }] }
    : where;
  const [rows, total] = await Promise.all([
    database.booking.findMany({
      where: filter,
      select: listSelect,
      orderBy:
        q.bucket === "requests"
          ? [{ acceptDeadline: "asc" }, { id: "asc" }]
          : [{ createdAt: "desc" }, { id: "desc" }],
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
    }),
    database.booking.count({ where: filter }),
  ]);
  return {
    items: rows.map(
      ({ provider, farmer, preferredDate, estimatePaise, confirmedTotalPaise, ...r }) => ({
        ...r,
        date: dateKeyOf(preferredDate),
        totalPaise: confirmedTotalPaise ?? estimatePaise,
        ...(actor === "FARMER" ? { provider } : { farmer: { name: farmer.fullName } }),
        allowedActions: allowedActions(r.status, actor),
      }),
    ),
    page: q.page,
    pageSize: q.pageSize,
    total,
  };
}
export async function listForFarmer(user: UserSummary, q: ListQuery) {
  return list({ farmerId: await farmerIdOf(user.id) }, q, "FARMER");
}
export async function listForProvider(user: UserSummary, q: ListQuery) {
  return list({ providerId: await providerIdOf(user.id) }, q, "PROVIDER");
}

/** Detail reads settle a passed deadline first, so nobody sees a request that already lapsed. */
export async function getForFarmer(user: UserSummary, id: string) {
  await settleDeadlines(id);
  await expirePendingFor(id);
  await autoCompleteDue(id);
  return farmerView(user, id);
}
export async function getForProvider(user: UserSummary, id: string) {
  await settleDeadlines(id);
  await expirePendingFor(id);
  await autoCompleteDue(id);
  return providerView(user, id);
}

/**
 * FR-ACC-02/03: after a rejection or expiry, the same search on the same plot, work, date and slot
 * without that provider. A date that can no longer be booked gives no results and says so.
 */
export async function alternatives(user: UserSummary, id: string) {
  const row = await database.booking.findFirst({
    where: { id, farmer: { userId: user.id } },
    select: {
      status: true,
      providerId: true,
      plotId: true,
      operationId: true,
      preferredDate: true,
      slot: true,
      requestedAreaAcres: true,
    },
  });
  if (!row) throw notFound();
  if (row.status !== "REJECTED" && row.status !== "EXPIRED")
    throw conflict("INVALID_STATE", "Alternatives are offered after a rejection or expiry.");
  const query = {
    plotId: row.plotId,
    operationId: row.operationId,
    date: dateKeyOf(row.preferredDate),
    slot: row.slot,
    areaAcres: toHundredths(row.requestedAreaAcres) / 100,
    sort: "recommended" as const,
    page: 1,
  };
  try {
    return { ...(await search(user, query, row.providerId)), dateUnavailable: false };
  } catch (error) {
    if (
      error instanceof AppError &&
      error.errors.some((e) => e.field === "date" || e.field === "areaAcres")
    )
      return {
        items: [],
        page: 1,
        pageSize: 20,
        total: 0,
        truncated: false,
        query,
        dateUnavailable: true,
      };
    throw error;
  }
}

/* ---------------------------- admin monitor (read-only) ---------------------------- */

/**
 * FR-ADM-05 (read-only): officers see bookings in their jurisdiction (district or mandal of the
 * plot), filter them, and open one with its timeline, money and any dispute. No actions.
 */
export async function adminList(user: UserSummary, q: AdminListQuery) {
  const where: Prisma.BookingWhereInput = {
    AND: [
      jurisdictionWhere(user),
      q.status ? { status: q.status } : {},
      q.districtId ? { districtId: q.districtId } : {},
      q.from || q.to
        ? {
            preferredDate: {
              ...(q.from ? { gte: new Date(q.from + "T00:00:00Z") } : {}),
              ...(q.to ? { lte: new Date(q.to + "T00:00:00Z") } : {}),
            },
          }
        : {},
      q.bookingNo ? { bookingNo: { startsWith: q.bookingNo.toUpperCase() } } : {},
    ],
  };
  const [rows, total] = await Promise.all([
    database.booking.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
      select: { ...listSelect, district: names, disputeReason: true },
    }),
    database.booking.count({ where }),
  ]);
  return {
    items: rows.map(
      ({ farmer, preferredDate, estimatePaise, confirmedTotalPaise, disputeReason, ...r }) => ({
        ...r,
        date: dateKeyOf(preferredDate),
        totalPaise: confirmedTotalPaise ?? estimatePaise,
        farmer: { name: farmer.fullName },
        disputed: Boolean(disputeReason),
      }),
    ),
    page: q.page,
    pageSize: q.pageSize,
    total,
  };
}

export async function adminView(user: UserSummary, id: string) {
  const row = await database.booking.findFirst({
    where: { AND: [{ id }, jurisdictionWhere(user)] },
    include: detailInclude,
  });
  if (!row) throw notFound();
  const lat = Number(row.plotLatitude);
  const lng = Number(row.plotLongitude);
  // Helpdesk staff see mobile numbers masked, as on the farmer pages (plan §14).
  const phone = user.roles.includes("HELPDESK") ? maskMobile : (m: string | null) => m;
  const base = common(row, "ADMIN");
  const view = {
    ...base,
    crew: base.crew?.operator
      ? {
          ...base.crew,
          operator: { ...base.crew.operator, mobile: phone(base.crew.operator.mobile) },
        }
      : base.crew,
    payments: await paymentsOf(row.id),
    farmer: { name: row.farmer.fullName, mobile: phone(row.farmer.user.mobile) },
    provider: { id: row.provider.id, name: row.provider.name, mobile: phone(row.provider.mobile) },
    plot: { surveyNo: row.plot.surveyNo, location: { lat, lng } },
    reservedUnits: row.assignments.map((a) =>
      a.operator
        ? { ...a, operator: { ...a.operator, user: { mobile: phone(a.operator.user.mobile) } } }
        : a,
    ),
    disputeReason: row.disputeReason,
  };
  const { reschedule } = await rescheduleSummary(row, "FARMER");
  const done = await completionSummary(row, "ADMIN", []);
  return { ...view, reschedule, completion: done.completion, allowedActions: [] };
}

export type { LockedBooking };
