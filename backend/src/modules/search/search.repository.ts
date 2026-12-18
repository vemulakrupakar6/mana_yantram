import { Prisma } from "@prisma/client";
import { database } from "../../config/database.js";
import { MIDDAY_MINUTE, MIN_SLOT_MINUTES, type Slot } from "../../common/time/ist.js";
import type { PricingBasis, TravelMode } from "../pricing/pricing.js";

type Client = Prisma.TransactionClient | typeof database;

/** The largest coverage radius a provider may set (providers.schema.ts), used as the index bound. */
export const MAX_COVERAGE_RADIUS_M = 100_000;

export interface EligibilityInput {
  /** The signed-in farmer's user id: their own provider account is never listed. */
  userId: string;
  plotId: string;
  operationId: string;
  categoryId?: string;
  /** IST date key and ISO weekday of the requested day. */
  date: string;
  weekday: number;
  slot: Slot;
  /** The slot must not start before this instant (minimum lead time). */
  earliestStart: Date;
  maxDistanceM?: number;
  providerTypes?: string[];
  serviceId?: string;
  /** Leave this provider out (alternatives after a rejection or expiry). */
  excludeProviderId?: string;
  bbox?: { west: number; south: number; east: number; north: number };
  limit: number;
}
export interface EligibleRow {
  serviceId: string;
  pricingBasis: PricingBasis;
  ratePaise: number;
  minChargePaise: number;
  travelMode: TravelMode;
  travelFlatPaise: number | null;
  travelPerKmPaise: number | null;
  freeRadiusKm: string | null;
  workRateAcresPerHour: string;
  equipmentId: string;
  categoryId: string;
  make: string;
  model: string;
  year: number;
  providerId: string;
  providerName: string;
  providerType: string;
  approvedAt: Date | null;
  villageId: string;
  /** Base location rounded to two decimals (about 1 km); the exact base is never returned. */
  approxLat: number;
  approxLng: number;
  distanceM: number;
  dayStartMinute: number;
  dayEndMinute: number;
  startsAt: Date;
  endsAt: Date;
  freeUnits: number;
  /** From provider_booking_stats (0 when the provider has no bookings yet). */
  accepted: number;
  completed: number;
}

/**
 * Services that can serve the plot on the date and slot (implementation plan §7, FR-SRC-01/02):
 *
 * - provider APPROVED with the equipment ACTIVE (listableProviderWhere semantics), category and
 *   operation active, service active for the operation;
 * - coverage: RADIUS within the provider's radius of the plot, or AREAS naming the plot's village
 *   or its mandal;
 * - working hours on that weekday, with the slot clipped to them at least MIN_SLOT_MINUTES long
 *   (the same rule as slotWindow() in common/time/ist.ts);
 * - at least one ACTIVE unit with no availability block and no ACTIVE job assignment in the slot
 *   window (freeUnitIds() applies the same test to every window of a multi-day job);
 * - not the farmer's own provider account.
 *
 * The two coverage modes are separate branches of a UNION so each can use its index (GIST on the
 * provider location, b-tree on coverage village/mandal). Results are ordered by distance.
 */
export async function eligibleServices(input: EligibilityInput, client: Client = database) {
  const typeFilter = input.providerTypes?.length
    ? Prisma.sql`AND p.type::text IN (${Prisma.join(input.providerTypes)})`
    : Prisma.empty;
  const categoryFilter = input.categoryId
    ? Prisma.sql`AND e.category_id = ${input.categoryId}::uuid`
    : Prisma.empty;
  const serviceFilter = input.serviceId
    ? Prisma.sql`AND s.id = ${input.serviceId}::uuid`
    : Prisma.empty;
  const distanceFilter =
    input.maxDistanceM !== undefined
      ? Prisma.sql`AND ST_DWithin(p.location, plot.location, ${input.maxDistanceM})`
      : Prisma.empty;
  const excludeFilter = input.excludeProviderId
    ? Prisma.sql`AND p.id <> ${input.excludeProviderId}::uuid`
    : Prisma.empty;
  const bboxFilter = input.bbox
    ? Prisma.sql`AND p.base_longitude BETWEEN ${input.bbox.west} AND ${input.bbox.east}
                 AND p.base_latitude BETWEEN ${input.bbox.south} AND ${input.bbox.north}`
    : Prisma.empty;

  return client.$queryRaw<EligibleRow[]>`
    WITH plot AS (
      SELECT fp.location, fp.village_id, v.mandal_id
      FROM farmer_plots fp JOIN villages v ON v.id = fp.village_id
      WHERE fp.id = ${input.plotId}::uuid
    ),
    covering AS (
      SELECT p.id FROM providers p, plot
      WHERE p.status = 'APPROVED' AND p.coverage_mode = 'RADIUS'
        AND ST_DWithin(p.location, plot.location, ${MAX_COVERAGE_RADIUS_M})
        AND ST_DWithin(p.location, plot.location, p.coverage_radius_km * 1000)
      UNION
      SELECT c.provider_id FROM provider_coverage_areas c, plot
      WHERE c.village_id = plot.village_id OR c.mandal_id = plot.mandal_id
    )
    SELECT
      s.id AS "serviceId", s.pricing_basis::text AS "pricingBasis", s.rate_paise AS "ratePaise",
      s.min_charge_paise AS "minChargePaise", s.travel_mode::text AS "travelMode",
      s.travel_flat_paise AS "travelFlatPaise", s.travel_per_km_paise AS "travelPerKmPaise",
      s.free_radius_km::text AS "freeRadiusKm",
      s.work_rate_acres_per_hour::text AS "workRateAcresPerHour",
      e.id AS "equipmentId", e.category_id AS "categoryId", e.make, e.model, e.year,
      p.id AS "providerId", p.name AS "providerName", p.type::text AS "providerType",
      p.approved_at AS "approvedAt", p.village_id AS "villageId",
      round(p.base_latitude, 2)::float8 AS "approxLat",
      round(p.base_longitude, 2)::float8 AS "approxLng",
      ST_Distance(p.location, plot.location)::float8 AS "distanceM",
      wh.start_minute AS "dayStartMinute", wh.end_minute AS "dayEndMinute",
      win.starts_at AS "startsAt", win.ends_at AS "endsAt",
      units.free::int AS "freeUnits",
      coalesce(st.accepted, 0) AS "accepted", coalesce(st.completed, 0) AS "completed"
    FROM covering
    JOIN providers p ON p.id = covering.id AND p.status = 'APPROVED'
    CROSS JOIN plot
    JOIN equipment e ON e.provider_id = p.id AND e.status = 'ACTIVE'
    JOIN service_categories sc ON sc.id = e.category_id AND sc.is_active
    JOIN equipment_services s ON s.equipment_id = e.id AND s.is_active
    JOIN operations o ON o.id = s.operation_id AND o.is_active
    LEFT JOIN provider_booking_stats st ON st.provider_id = p.id
    JOIN provider_working_hours wh ON wh.provider_id = p.id AND wh.weekday = ${input.weekday}
    CROSS JOIN LATERAL (
      SELECT
        CASE WHEN ${input.slot}::text = 'AFTERNOON' THEN GREATEST(wh.start_minute, ${MIDDAY_MINUTE}::int)
             ELSE wh.start_minute END AS start_minute,
        CASE WHEN ${input.slot}::text = 'MORNING' THEN LEAST(wh.end_minute, ${MIDDAY_MINUTE}::int)
             ELSE wh.end_minute END AS end_minute
    ) w
    CROSS JOIN LATERAL (
      SELECT
        (${input.date}::date + make_interval(mins => w.start_minute)) AT TIME ZONE 'Asia/Kolkata' AS starts_at,
        (${input.date}::date + make_interval(mins => w.end_minute)) AT TIME ZONE 'Asia/Kolkata' AS ends_at
    ) win
    CROSS JOIN LATERAL (
      SELECT count(*) AS free FROM equipment_units u
      WHERE u.equipment_id = e.id AND u.status = 'ACTIVE'
        AND NOT EXISTS (
          SELECT 1 FROM availability_blocks b
          WHERE b.equipment_unit_id = u.id AND b.starts_at < win.ends_at AND b.ends_at > win.starts_at
        )
        AND NOT EXISTS (
          SELECT 1 FROM job_assignments a
          WHERE a.equipment_unit_id = u.id AND a.status = 'ACTIVE'
            AND a.starts_at < win.ends_at AND a.ends_at > win.starts_at
        )
    ) units
    WHERE s.operation_id = ${input.operationId}::uuid
      AND p.user_id <> ${input.userId}::uuid
      AND w.end_minute - w.start_minute >= ${MIN_SLOT_MINUTES}::int
      AND win.starts_at >= ${input.earliestStart}::timestamptz
      AND units.free > 0
      ${categoryFilter} ${typeFilter} ${serviceFilter} ${excludeFilter} ${distanceFilter} ${bboxFilter}
    ORDER BY "distanceM", s.id
    LIMIT ${input.limit}
  `;
}

/**
 * ACTIVE units of the equipment that are free (no availability block, no ACTIVE assignment) in
 * every one of the windows, in a stable order. Pass `onlyUnitId` to test a single unit.
 */
export async function freeUnitIds(
  client: Client,
  equipmentId: string,
  windows: { startsAt: Date; endsAt: Date }[],
  onlyUnitId?: string,
  /** Ignore this booking's own reservations (moving or swapping it). */
  excludeBookingId?: string,
): Promise<string[]> {
  if (windows.length === 0) return [];
  const ranges = Prisma.join(
    windows.map(
      (w) => Prisma.sql`tstzrange(${w.startsAt}::timestamptz, ${w.endsAt}::timestamptz, '[)')`,
    ),
  );
  const only = onlyUnitId ? Prisma.sql`AND u.id = ${onlyUnitId}::uuid` : Prisma.empty;
  const exclude = excludeBookingId
    ? Prisma.sql`AND a.booking_id <> ${excludeBookingId}::uuid`
    : Prisma.empty;
  const rows = await client.$queryRaw<{ id: string }[]>`
    SELECT u.id FROM equipment_units u
    WHERE u.equipment_id = ${equipmentId}::uuid AND u.status = 'ACTIVE' ${only}
      AND NOT EXISTS (
        SELECT 1 FROM availability_blocks b, unnest(ARRAY[${ranges}]) AS r(range)
        WHERE b.equipment_unit_id = u.id AND tstzrange(b.starts_at, b.ends_at, '[)') && r.range
      )
      AND NOT EXISTS (
        SELECT 1 FROM job_assignments a, unnest(ARRAY[${ranges}]) AS r(range)
        WHERE a.equipment_unit_id = u.id AND a.status = 'ACTIVE' ${exclude}
          AND tstzrange(a.starts_at, a.ends_at, '[)') && r.range
      )
    ORDER BY u.unit_label, u.id
  `;
  return rows.map((r) => r.id);
}

/** Village, mandal and district names for a set of villages (one query, not one per row). */
export async function placeNames(villageIds: string[], client: Client = database) {
  const rows = await client.village.findMany({
    where: { id: { in: [...new Set(villageIds)] } },
    select: {
      id: true,
      nameEn: true,
      nameTe: true,
      mandal: {
        select: {
          id: true,
          nameEn: true,
          nameTe: true,
          district: { select: { id: true, nameEn: true, nameTe: true } },
        },
      },
    },
  });
  return new Map(
    rows.map((v) => [
      v.id,
      {
        village: { id: v.id, nameEn: v.nameEn, nameTe: v.nameTe },
        mandal: { id: v.mandal.id, nameEn: v.mandal.nameEn, nameTe: v.mandal.nameTe },
        district: v.mandal.district,
      },
    ]),
  );
}
