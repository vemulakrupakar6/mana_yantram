import type { BookingStatus, Prisma } from "@prisma/client";
import { database } from "../../config/database.js";
import type { UserSummary } from "../auth/auth.types.js";
import { allowedActions, LOCATION_VISIBLE } from "../bookings/booking-machine.js";
import { dateKeyOf, notFound, priceSnapshotOf } from "../bookings/bookings.repository.js";
import {
  actualLimitH,
  jobPhotosSelect,
  jobProof,
  startableFrom,
  type CompletedSnapshot,
} from "../completion/completion.service.js";
import type { OperatorJobsQuery } from "./scheduling.schema.js";

/**
 * The operator portal (FR-SCH-03): the jobs an operator is assigned to now, and the ones they had
 * that were cancelled or finished. A job moved to someone else disappears from their list. Money is
 * not shown; the farmer's mobile and the plot pin only while the job is theirs and confirmed.
 */
const UPCOMING: BookingStatus[] = ["SCHEDULED", "IN_PROGRESS", "WORK_SUBMITTED"];
const PAST: BookingStatus[] = ["COMPLETED", "CLOSED", "DISPUTED", "CANCELLED"];
const names = { select: { id: true, nameEn: true, nameTe: true } } as const;
const labels = { select: { id: true, code: true, nameEn: true, nameTe: true } } as const;

async function operatorOf(user: UserSummary) {
  const operator = await database.operator.findUnique({
    where: { userId: user.id },
    select: { id: true },
  });
  if (!operator) throw notFound();
  return operator.id;
}
/** Jobs that are, or were until they ended, this operator's (not ones handed to someone else). */
const mine = (operatorId: string): Prisma.BookingWhereInput => ({
  assignments: {
    some: {
      operatorId,
      OR: [
        { status: "ACTIVE" },
        { releasedReason: { in: ["CANCELLED", "COMPLETED", "DISPUTED"] } },
      ],
    },
  },
});

export async function listJobs(user: UserSummary, q: OperatorJobsQuery) {
  const operatorId = await operatorOf(user);
  const where: Prisma.BookingWhereInput = {
    ...mine(operatorId),
    status: { in: q.bucket === "upcoming" ? UPCOMING : PAST },
  };
  const order = q.bucket === "upcoming" ? "asc" : "desc";
  const [rows, total] = await Promise.all([
    database.booking.findMany({
      where,
      orderBy: [{ slotStartsAt: order }, { id: order }],
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
      select: {
        id: true,
        bookingNo: true,
        status: true,
        preferredDate: true,
        slot: true,
        slotStartsAt: true,
        slotEndsAt: true,
        operation: labels,
        equipment: { select: { id: true, make: true, model: true } },
        village: names,
        mandal: names,
        farmer: { select: { fullName: true } },
      },
    }),
    database.booking.count({ where }),
  ]);
  return {
    items: rows.map(({ preferredDate, farmer, ...r }) => ({
      ...r,
      date: dateKeyOf(preferredDate),
      farmer: { name: farmer.fullName },
    })),
    page: q.page,
    pageSize: q.pageSize,
    total,
  };
}

export async function getJob(user: UserSummary, id: string) {
  const operatorId = await operatorOf(user);
  const row = await database.booking.findFirst({
    where: { id, ...mine(operatorId) },
    select: {
      id: true,
      bookingNo: true,
      status: true,
      preferredDate: true,
      slot: true,
      pricingBasis: true,
      requestedAreaAcres: true,
      requestedHours: true,
      requestedDays: true,
      chemicalBy: true,
      instructions: true,
      plotLatitude: true,
      plotLongitude: true,
      priceSnapshot: true,
      startedAt: true,
      workSubmittedAt: true,
      workRemarks: true,
      jobPhotos: jobPhotosSelect,
      operation: labels,
      crop: labels,
      equipment: { select: { id: true, make: true, model: true, category: labels } },
      village: names,
      mandal: names,
      district: names,
      plot: { select: { surveyNo: true } },
      farmer: { select: { fullName: true, user: { select: { mobile: true } } } },
      provider: { select: { name: true, mobile: true } },
      assignments: {
        where: { operatorId, status: "ACTIVE" },
        orderBy: { startsAt: "asc" },
        select: { startsAt: true, endsAt: true, unit: { select: { id: true, unitLabel: true } } },
      },
    },
  });
  if (!row) throw notFound();
  const current = row.assignments.length > 0;
  const visible = current && LOCATION_VISIBLE.includes(row.status);
  const lat = Number(row.plotLatitude);
  const lng = Number(row.plotLongitude);
  return {
    id: row.id,
    bookingNo: row.bookingNo,
    status: row.status,
    date: dateKeyOf(row.preferredDate),
    slot: row.slot,
    windows: row.assignments.map((a) => ({ startsAt: a.startsAt, endsAt: a.endsAt })),
    unit: row.assignments[0]?.unit ?? null,
    operation: row.operation,
    crop: row.crop,
    equipment: row.equipment,
    place: { village: row.village, mandal: row.mandal, district: row.district },
    work: {
      pricingBasis: row.pricingBasis,
      areaAcres: Number(row.requestedAreaAcres),
      hours: row.requestedHours === null ? null : Number(row.requestedHours),
      days: row.requestedDays,
      chemicalBy: row.chemicalBy,
      instructions: row.instructions,
    },
    farmer: { name: row.farmer.fullName, mobile: visible ? row.farmer.user.mobile : null },
    provider: row.provider,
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
    completion: {
      startedAt: row.startedAt,
      workSubmittedAt: row.workSubmittedAt,
      startableFrom: startableFrom(row),
      limits: {
        basis: row.pricingBasis,
        booked: priceSnapshotOf(row).quantity.quantityH / 100,
        max: actualLimitH(priceSnapshotOf(row)) / 100,
      },
      actual: actualOf(row),
      remarks: row.workRemarks,
      /** What closing a job takes (with the farmer's codes) and the photos recorded. */
      ...jobProof(row.jobPhotos),
    },
    allowedActions: current
      ? allowedActions(row.status, "OPERATOR").filter(
          (a) => !(a === "start" && new Date() < startableFrom(row)),
        )
      : [],
  };
}

const actualOf = (row: { priceSnapshot: Prisma.JsonValue }) => {
  const q = (row.priceSnapshot as unknown as CompletedSnapshot).finalQuantity;
  return q ? { basis: q.basis, value: q.quantityH / 100 } : null;
};
