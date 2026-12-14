import { z } from "zod";
import { database } from "../../config/database.js";
import { AppError } from "../../common/errors/app-error.js";
import { dateKeySchema, isoWeekday, slots } from "../../common/time/ist.js";
import type { UserSummary } from "../auth/auth.types.js";
import { fileUrl } from "../files/files.service.js";
import { getBookingSettings } from "../settings/booking-settings.js";
import { price, resolveQuantity, toRateCard } from "../pricing/pricing.js";
import {
  approxKm,
  areaFor,
  areaSchema,
  assertBookableDate,
  ownPlot,
  pricingRules,
  publicRateCard,
} from "../pricing/pricing.service.js";
import { scoreAll, sortCandidates } from "./ranking.js";
import { eligibleServices, placeNames } from "./search.repository.js";

export const PAGE_SIZE = 20;
export const MAX_PAGES = 10;
/** Candidates priced and ranked per search (implementation plan §7). */
export const MAX_CANDIDATES = 200;
export const MAX_MAP_FEATURES = 500;

const providerTypes = ["INDIVIDUAL", "FPO", "CHC", "AGENCY"] as const;
const csvEnum = <T extends readonly [string, ...string[]]>(values: T) =>
  z
    .string()
    .transform((v) =>
      v
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.enum(values)).max(values.length));

const baseQuery = {
  plotId: z.uuid(),
  operationId: z.uuid(),
  categoryId: z.uuid().optional(),
  date: dateKeySchema,
  slot: z.enum(slots),
  areaAcres: z.coerce.number().pipe(areaSchema).optional(),
  maxDistanceKm: z.coerce.number().int().min(1).max(200).optional(),
  minPricePaise: z.coerce.number().int().min(0).optional(),
  maxPricePaise: z.coerce.number().int().min(0).optional(),
  providerTypes: csvEnum(providerTypes).optional(),
};
const priceRange = (q: { minPricePaise?: number; maxPricePaise?: number }) =>
  q.minPricePaise === undefined ||
  q.maxPricePaise === undefined ||
  q.minPricePaise <= q.maxPricePaise;
export const searchQuerySchema = z
  .object({
    ...baseQuery,
    sort: z.enum(["recommended", "price", "distance"]).default("recommended"),
    page: z.coerce.number().int().min(1).max(MAX_PAGES).default(1),
  })
  .refine(priceRange, { path: ["maxPricePaise"], message: "The maximum is below the minimum." });
const coordinate = (min: number, max: number) => z.number().min(min).max(max);
export const mapQuerySchema = z
  .object({
    ...baseQuery,
    bbox: z
      .string()
      .transform((v) => v.split(",").map(Number))
      .pipe(
        z.tuple([
          coordinate(-180, 180),
          coordinate(-90, 90),
          coordinate(-180, 180),
          coordinate(-90, 90),
        ]),
      )
      .refine(([w, s, e, n]) => w <= e && s <= n, "Use west,south,east,north.")
      .optional(),
  })
  .refine(priceRange, { path: ["maxPricePaise"], message: "The maximum is below the minimum." });
export type SearchQuery = z.infer<typeof searchQuerySchema>;
export type MapQuery = z.infer<typeof mapQuerySchema>;

/* -------------------------------- pipeline -------------------------------- */

/** Accepted jobs needed before a provider's completion rate counts (otherwise neutral). */
export const MIN_JOBS_FOR_RATE = 3;
const completionRate = (s: { accepted: number; completed: number }) =>
  s.accepted >= MIN_JOBS_FOR_RATE ? Math.min(1, s.completed / s.accepted) : null;

type Filters = z.infer<z.ZodObject<typeof baseQuery>>;
/**
 * Eligible services for the plot, priced with the booking engine, filtered by price and scored.
 * The same pipeline feeds the list and the map so both always agree.
 */
async function pipeline(
  user: UserSummary,
  q: Filters,
  limit: number,
  bbox?: { west: number; south: number; east: number; north: number },
  excludeProviderId?: string,
) {
  const settings = await getBookingSettings();
  const plot = await ownPlot(database, user.id, q.plotId);
  const range = assertBookableDate(settings, q.date);
  const areaH = areaFor(plot, q.areaAcres);
  const rows = await eligibleServices({
    userId: user.id,
    plotId: plot.id,
    operationId: q.operationId,
    categoryId: q.categoryId,
    date: q.date,
    weekday: isoWeekday(q.date),
    slot: q.slot,
    earliestStart: range.earliestStart,
    maxDistanceM: q.maxDistanceKm === undefined ? undefined : q.maxDistanceKm * 1000,
    providerTypes: q.providerTypes,
    excludeProviderId,
    bbox,
    limit,
  });
  const rules = pricingRules(settings);
  const priced = rows
    .map((row) => {
      const card = toRateCard(row);
      const quantity = resolveQuantity(card, { areaH }, row.dayEndMinute - row.dayStartMinute);
      // The total does not depend on the payment mode; only the advance does.
      const total = price({
        card,
        quantity,
        distanceM: row.distanceM,
        rules,
        paymentMode: "CASH_ON_COMPLETION",
      }).totalPaise;
      return {
        id: row.serviceId,
        row,
        card,
        quantity,
        distanceM: row.distanceM,
        totalPaise: total,
        completionRate: completionRate(row),
        // Ratings arrive with reviews (SRS §3.10).
        rating: null,
      };
    })
    .filter(
      (c) =>
        (q.minPricePaise === undefined || c.totalPaise >= q.minPricePaise) &&
        (q.maxPricePaise === undefined || c.totalPaise <= q.maxPricePaise),
    );
  return {
    plot,
    areaH,
    candidates: scoreAll(priced, settings.rankingWeights),
    truncated: rows.length >= limit,
  };
}

/** First photo of each equipment, one query. */
async function firstPhotos(equipmentIds: string[]) {
  const photos = await database.equipmentPhoto.findMany({
    where: { equipmentId: { in: [...new Set(equipmentIds)] }, file: { deletedAt: null } },
    orderBy: [{ equipmentId: "asc" }, { sortOrder: "asc" }],
    select: { equipmentId: true, fileId: true },
  });
  const first = new Map<string, string>();
  for (const p of photos)
    if (!first.has(p.equipmentId)) first.set(p.equipmentId, fileUrl(p.fileId));
  return first;
}
async function categoryNames(ids: string[]) {
  const rows = await database.serviceCategory.findMany({
    where: { id: { in: [...new Set(ids)] } },
    select: { id: true, code: true, nameEn: true, nameTe: true },
  });
  return new Map(rows.map((r) => [r.id, r]));
}

/* ---------------------------------- list ---------------------------------- */

/** FR-SRC-01..05: services that can do the job on the plot, date and slot, ranked. */
export async function search(user: UserSummary, q: SearchQuery, excludeProviderId?: string) {
  const { plot, areaH, candidates, truncated } = await pipeline(
    user,
    q,
    MAX_CANDIDATES,
    undefined,
    excludeProviderId,
  );
  const sorted = sortCandidates(candidates, q.sort);
  const pageItems = sorted.slice((q.page - 1) * PAGE_SIZE, q.page * PAGE_SIZE);
  const places = await placeNames(pageItems.map((c) => c.row.villageId));
  const photos = await firstPhotos(pageItems.map((c) => c.row.equipmentId));
  const categories = await categoryNames(pageItems.map((c) => c.row.categoryId));
  const total = Math.min(sorted.length, PAGE_SIZE * MAX_PAGES);
  return {
    items: pageItems.map((c) => present(c, places, photos, categories)),
    page: q.page,
    pageSize: PAGE_SIZE,
    total,
    /** True when more services matched than are ranked (narrow the search to see others). */
    truncated: truncated || sorted.length > total,
    query: { plotId: plot.id, areaAcres: areaH / 100, date: q.date, slot: q.slot, sort: q.sort },
  };
}

type Candidate = Awaited<ReturnType<typeof pipeline>>["candidates"][number];
function present(
  c: Candidate,
  places: Awaited<ReturnType<typeof placeNames>>,
  photos: Map<string, string>,
  categories: Awaited<ReturnType<typeof categoryNames>>,
) {
  const { row } = c;
  return {
    equipmentServiceId: row.serviceId,
    provider: {
      id: row.providerId,
      name: row.providerName,
      type: row.providerType,
      memberSince: row.approvedAt,
      jobsCompleted: row.completed,
      rating: null,
      ...(places.get(row.villageId) ?? { village: null, mandal: null, district: null }),
    },
    equipment: {
      id: row.equipmentId,
      make: row.make,
      model: row.model,
      year: row.year,
      category: categories.get(row.categoryId) ?? null,
      photoUrl: photos.get(row.equipmentId) ?? null,
    },
    rateCard: publicRateCard(c.card),
    distanceKm: approxKm(row.distanceM),
    estimate: {
      basis: c.quantity.basis,
      quantity: c.quantity.quantityH / 100,
      derived: c.quantity.derived,
      estimatedMinutes: c.quantity.minutes,
      totalPaise: c.totalPaise,
    },
    window: { startsAt: row.startsAt, endsAt: row.endsAt },
    freeUnits: row.freeUnits,
    score: c.score,
  };
}

/* ----------------------------------- map ----------------------------------- */

/**
 * FR-SRC-03: the same results as GeoJSON points, one per provider, at the base rounded to about
 * 1 km. Too many matches → a count only, and the client asks the farmer to zoom in or filter.
 */
export async function searchMap(user: UserSummary, q: MapQuery) {
  const bbox = q.bbox
    ? { west: q.bbox[0], south: q.bbox[1], east: q.bbox[2], north: q.bbox[3] }
    : undefined;
  const { candidates } = await pipeline(user, q, MAX_MAP_FEATURES * 4, bbox);
  const byProvider = new Map<string, Candidate[]>();
  for (const c of candidates) {
    const list = byProvider.get(c.row.providerId) ?? [];
    list.push(c);
    byProvider.set(c.row.providerId, list);
  }
  if (byProvider.size > MAX_MAP_FEATURES)
    return {
      type: "FeatureCollection" as const,
      features: [],
      tooMany: true,
      count: byProvider.size,
    };
  const features = [...byProvider.values()].map((services) => {
    const best = sortCandidates(services, "recommended")[0];
    return {
      type: "Feature" as const,
      geometry: { type: "Point" as const, coordinates: [best.row.approxLng, best.row.approxLat] },
      properties: {
        providerId: best.row.providerId,
        providerName: best.row.providerName,
        providerType: best.row.providerType,
        distanceKm: approxKm(best.row.distanceM),
        services: services.length,
        fromPaise: Math.min(...services.map((s) => s.totalPaise)),
        bestServiceId: best.row.serviceId,
      },
    };
  });
  return { type: "FeatureCollection" as const, features, tooMany: false, count: features.length };
}

/* --------------------------------- detail --------------------------------- */

export const detailQuerySchema = z.object({ plotId: z.uuid().optional() });

/**
 * FR-SRC-06: what a farmer may see about a listed service. No mobile number, contact person,
 * address or exact base location; coverage circles are drawn around the rounded point.
 */
export async function serviceDetail(user: UserSummary, serviceId: string, plotId?: string) {
  const service = await database.equipmentService.findFirst({
    where: {
      id: serviceId,
      isActive: true,
      operation: { isActive: true },
      equipment: {
        status: "ACTIVE",
        category: { isActive: true },
        provider: { status: "APPROVED", userId: { not: user.id } },
      },
    },
    select: {
      id: true,
      pricingBasis: true,
      ratePaise: true,
      minChargePaise: true,
      travelMode: true,
      travelFlatPaise: true,
      travelPerKmPaise: true,
      freeRadiusKm: true,
      workRateAcresPerHour: true,
      operation: { select: { id: true, code: true, nameEn: true, nameTe: true } },
      equipment: {
        select: {
          id: true,
          make: true,
          model: true,
          year: true,
          capacityValue: true,
          capacityUnit: true,
          implements: true,
          category: { select: { id: true, code: true, nameEn: true, nameTe: true } },
          photos: {
            where: { file: { deletedAt: null } },
            orderBy: { sortOrder: "asc" },
            select: { fileId: true },
          },
          _count: { select: { units: { where: { status: "ACTIVE" } } } },
          provider: {
            select: {
              id: true,
              name: true,
              type: true,
              approvedAt: true,
              villageId: true,
              bookingStats: { select: { completed: true } },
              coverageMode: true,
              coverageRadiusKm: true,
              workingHours: {
                orderBy: { weekday: "asc" },
                select: { weekday: true, startMinute: true, endMinute: true },
              },
              coverageAreas: {
                select: {
                  mandal: { select: { id: true, nameEn: true, nameTe: true } },
                  village: { select: { id: true, nameEn: true, nameTe: true } },
                },
              },
            },
          },
        },
      },
    },
  });
  if (!service) throw new AppError(404, "NOT_FOUND", "Resource not found.");
  const provider = service.equipment.provider;
  const [geo] = await database.$queryRaw<{ lat: number; lng: number; circle: string | null }[]>`
    SELECT round(base_latitude, 2)::float8 AS lat, round(base_longitude, 2)::float8 AS lng,
      CASE WHEN coverage_mode = 'RADIUS' THEN ST_AsGeoJSON(ST_Buffer(
        ST_SetSRID(ST_MakePoint(round(base_longitude, 2)::float8, round(base_latitude, 2)::float8), 4326)::geography,
        coverage_radius_km * 1000, 'quad_segs=16')::geometry, 5) END AS circle
    FROM providers WHERE id = ${provider.id}::uuid
  `;
  let distanceKm: number | null = null;
  if (plotId) {
    const plot = await ownPlot(database, user.id, plotId);
    const [row] = await database.$queryRaw<{ distanceM: number }[]>`
      SELECT ST_Distance(p.location, fp.location)::float8 AS "distanceM"
      FROM providers p, farmer_plots fp WHERE p.id = ${provider.id}::uuid AND fp.id = ${plot.id}::uuid
    `;
    distanceKm = approxKm(row.distanceM);
  }
  const places = await placeNames([provider.villageId]);
  return {
    equipmentServiceId: service.id,
    operation: service.operation,
    rateCard: publicRateCard(toRateCard(service)),
    equipment: {
      id: service.equipment.id,
      make: service.equipment.make,
      model: service.equipment.model,
      year: service.equipment.year,
      capacityValue: service.equipment.capacityValue?.toString() ?? null,
      capacityUnit: service.equipment.capacityUnit,
      implements: service.equipment.implements,
      category: service.equipment.category,
      photoUrls: service.equipment.photos.map((p) => fileUrl(p.fileId)),
      activeUnits: service.equipment._count.units,
    },
    provider: {
      id: provider.id,
      name: provider.name,
      type: provider.type,
      memberSince: provider.approvedAt,
      jobsCompleted: provider.bookingStats?.completed ?? 0,
      rating: null,
      ...(places.get(provider.villageId) ?? { village: null, mandal: null, district: null }),
      approxLocation: { lat: geo.lat, lng: geo.lng },
      workingHours: provider.workingHours,
      coverage: {
        mode: provider.coverageMode,
        radiusKm: provider.coverageRadiusKm,
        circle: geo.circle ? (JSON.parse(geo.circle) as object) : null,
        areas: provider.coverageAreas.map((a) => ({ mandal: a.mandal, village: a.village })),
      },
    },
    distanceKm,
  };
}
