import { randomInt } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { database } from "../../config/database.js";
import { addDays, istDateKey, istInstant, isoWeekday } from "../../common/time/ist.js";
import type { UserSummary } from "../auth/auth.types.js";
import { readableFile } from "../files/files.service.js";
import {
  as,
  cleanupFactories,
  clearLoginLimits,
  provisionFarmer,
  provisionProvider,
  sampleGeo,
  signIn,
} from "../../../tests/factories.js";
import { addEquipment } from "../../../tests/provider-setup.js";

type Geo = Awaited<ReturnType<typeof sampleGeo>>;
let geo: Geo;
let ploughing: string;
let tractor: string;
let farmer: { id: string; token: string };
let plotId: string;
/** Three days out, so the default 12-hour lead time never interferes. */
const date = addDays(istDateKey(new Date()), 3);
const PLOT = { lat: 17.385, lng: 78.4867 };
const mobile = () => "9" + String(randomInt(0, 1e9)).padStart(9, "0");
const allWeek = [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
  weekday,
  startMinute: 360,
  endMinute: 1080,
}));

interface ListedOptions {
  lat?: number;
  lng?: number;
  radiusKm?: number;
  areas?: { villageId?: string; mandalId?: string }[];
  hours?: { weekday: number; startMinute: number; endMinute: number }[];
  ratePaise?: number;
  travel?: {
    travelMode: "FLAT" | "PER_KM";
    travelFlatPaise?: number;
    travelPerKmPaise?: number;
    freeRadiusKm?: number;
  };
  units?: number;
  userId?: string;
  type?: "INDIVIDUAL" | "FPO" | "CHC" | "AGENCY";
}
/** An APPROVED provider with one tractor offering ploughing at ₹ratePaise per acre. */
async function listed(options: ListedOptions = {}) {
  const userId = options.userId ?? (await provisionProvider()).id;
  const village = geo.mandal.villages[0];
  const provider = await database.provider.create({
    data: {
      providerNo: "TP" + randomInt(0, 1e9),
      userId,
      type: options.type ?? "INDIVIDUAL",
      name: "Listed " + randomInt(0, 1e6),
      contactPerson: "Secret Person",
      mobile: mobile(),
      addressLine: "Secret address",
      districtId: geo.district.id,
      mandalId: geo.mandal.id,
      villageId: village.id,
      baseLatitude: options.lat ?? 17.4,
      baseLongitude: options.lng ?? 78.5,
      coverageMode: options.areas ? "AREAS" : "RADIUS",
      coverageRadiusKm: options.areas ? null : (options.radiusKm ?? 25),
      status: "APPROVED",
      approvedAt: new Date(),
      workingHours: { create: options.hours ?? allWeek },
      coverageAreas: options.areas ? { create: options.areas } : undefined,
    },
  });
  const equipment = await addEquipment(provider.id, "TRACTOR", options.units ?? 1);
  const service = await database.equipmentService.create({
    data: {
      equipmentId: equipment.id,
      operationId: ploughing,
      pricingBasis: "ACRE",
      ratePaise: options.ratePaise ?? 100_000,
      workRateAcresPerHour: 1,
      ...options.travel,
    },
  });
  return { provider, equipment, service, userId };
}
const search = (params: Record<string, string | number | undefined>, token = farmer.token) => {
  const query = new URLSearchParams(
    Object.entries({ plotId, operationId: ploughing, date, slot: "MORNING", ...params })
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => [k, String(v)]),
  );
  return as(token).get("/search/services?" + query.toString());
};
const ids = (body: { data: { items: { equipmentServiceId: string }[] } }) =>
  body.data.items.map((i) => i.equipmentServiceId);

beforeAll(async () => {
  geo = await sampleGeo();
  ploughing = (await database.operation.findUniqueOrThrow({ where: { code: "PLOUGHING" } })).id;
  tractor = (await database.serviceCategory.findUniqueOrThrow({ where: { code: "TRACTOR" } })).id;
  const user = await provisionFarmer();
  const { token } = await signIn(user.username);
  farmer = { id: user.id, token };
  const cropId = (await database.crop.findFirstOrThrow({ where: { code: "PADDY" } })).id;
  await as(token)
    .post("/farmers/me")
    .send({
      fullName: "Ravi Kumar",
      relationType: "FATHER",
      relativeName: "Suresh Kumar",
      gender: "MALE",
      mobile: mobile(),
      districtId: geo.district.id,
      mandalId: geo.mandal.id,
      villageId: geo.mandal.villages[0].id,
      preferredLanguage: "en",
      notifications: { sms: true, inApp: true, push: false },
    })
    .expect(201);
  plotId = (
    await as(token)
      .post("/farmers/me/plots")
      .send({
        surveyNo: "12/A",
        extentAcres: 2.5,
        villageId: geo.mandal.villages[0].id,
        latitude: PLOT.lat,
        longitude: PLOT.lng,
        crops: [{ cropId, season: "KHARIF", year: new Date().getFullYear() }],
      })
      .expect(201)
  ).body.data.id;
});
beforeEach(async () => {
  await clearLoginLimits();
  await database.appSetting.deleteMany({ where: { key: "booking" } });
});
afterAll(async () => {
  await database.appSetting.deleteMany({ where: { key: "booking" } });
  await cleanupFactories();
});

describe("search eligibility", () => {
  it("lists providers whose radius or areas cover the plot, and nothing else", async () => {
    const near = await listed(); // ~2 km away, 25 km radius
    const far = await listed({ lat: 17.9, lng: 78.5, radiusKm: 25 }); // ~57 km away
    const byVillage = await listed({
      lat: 18.5,
      areas: [{ villageId: geo.mandal.villages[0].id }],
    });
    const byMandal = await listed({ lat: 18.5, areas: [{ mandalId: geo.mandal.id }] });
    const otherArea = await listed({ areas: [{ villageId: geo.mandal.villages[1].id }] });
    const result = await search({}).expect(200);
    const found = ids(result.body);
    expect(found).toEqual(
      expect.arrayContaining([near.service.id, byVillage.service.id, byMandal.service.id]),
    );
    expect(found).not.toContain(far.service.id);
    expect(found).not.toContain(otherArea.service.id);
    const item = result.body.data.items.find(
      (i: { equipmentServiceId: string }) => i.equipmentServiceId === near.service.id,
    );
    expect(item).toMatchObject({
      provider: { name: near.provider.name, type: "INDIVIDUAL", jobsCompleted: 0 },
      equipment: { make: "Mahindra", category: { code: "TRACTOR" } },
      rateCard: { pricingBasis: "ACRE", ratePaise: 100_000 },
      estimate: { basis: "ACRE", quantity: 2.5, totalPaise: 250_000, estimatedMinutes: 150 },
      window: {
        startsAt: istInstant(date, 360).toISOString(),
        endsAt: istInstant(date, 780).toISOString(),
      },
    });
    expect(item.distanceKm).toBeGreaterThan(1);
    expect(item.distanceKm).toBeLessThan(3);
    // Contact details and the exact base never appear in results.
    expect(JSON.stringify(result.body)).not.toMatch(/Secret|17\.4,|baseLatitude|mobile/);
  });

  it("drops unapproved providers, inactive equipment or services, and other operations", async () => {
    const suspended = await listed();
    await database.provider.update({
      where: { id: suspended.provider.id },
      data: { status: "SUSPENDED" },
    });
    const inactiveEquipment = await listed();
    await database.equipment.update({
      where: { id: inactiveEquipment.equipment.id },
      data: { status: "INACTIVE" },
    });
    const inactiveService = await listed();
    await database.equipmentService.update({
      where: { id: inactiveService.service.id },
      data: { isActive: false },
    });
    const found = ids((await search({}).expect(200)).body);
    for (const hidden of [suspended, inactiveEquipment, inactiveService])
      expect(found).not.toContain(hidden.service.id);
    const harrowing = await database.operation.findFirstOrThrow({
      where: { code: { not: "PLOUGHING" }, categories: { some: { categoryId: tractor } } },
    });
    const other = ids((await search({ operationId: harrowing.id }).expect(200)).body);
    expect(other).not.toContain(suspended.service.id);
  });

  it("needs working hours on the day, a long enough slot, and a free unit", async () => {
    const weekday = isoWeekday(date);
    const closed = await listed({ hours: allWeek.filter((h) => h.weekday !== weekday) });
    const shortAfternoon = await listed({
      hours: allWeek.map((h) => (h.weekday === weekday ? { ...h, endMinute: 810 } : h)),
    });
    const oneOfTwoBlocked = await listed({ units: 2 });
    const allBlocked = await listed({ units: 1 });
    const block = (unitId: string, userId: string) =>
      database.availabilityBlock.create({
        data: {
          equipmentUnitId: unitId,
          startsAt: istInstant(date, 600),
          endsAt: istInstant(date, 660),
          reason: "Repair",
          createdById: userId,
        },
      });
    await block(oneOfTwoBlocked.equipment.units[0].id, oneOfTwoBlocked.userId);
    await block(allBlocked.equipment.units[0].id, allBlocked.userId);

    const morning = (await search({ slot: "MORNING" }).expect(200)).body;
    expect(ids(morning)).not.toContain(closed.service.id);
    expect(ids(morning)).toContain(shortAfternoon.service.id);
    expect(ids(morning)).toContain(oneOfTwoBlocked.service.id);
    expect(ids(morning)).not.toContain(allBlocked.service.id);
    const free = morning.data.items.find(
      (i: { equipmentServiceId: string }) => i.equipmentServiceId === oneOfTwoBlocked.service.id,
    );
    expect(free.freeUnits).toBe(1);

    // 13:00–13:30 is shorter than an hour, so no afternoon slot; the morning block does not matter.
    const afternoon = ids((await search({ slot: "AFTERNOON" }).expect(200)).body);
    expect(afternoon).not.toContain(shortAfternoon.service.id);
    expect(afternoon).toContain(allBlocked.service.id);
  });

  it("never lists the farmer's own provider account", async () => {
    const own = await listed({ userId: farmer.id });
    expect(ids((await search({}).expect(200)).body)).not.toContain(own.service.id);
    await as(farmer.token)
      .get("/search/services/" + own.service.id)
      .expect(404);
  });
});

describe("search filters, ranking and validation", () => {
  it("filters by distance, price and provider type, and sorts", async () => {
    // A plot of its own far from every other fixture: pages hold 20 results, and the shared test
    // database has many ₹1,000 providers around the suite plot that would push these off page 1.
    const lat = 25 + randomInt(0, 1_000_000) / 1e6;
    const lng = 75 + randomInt(0, 1_000_000) / 1e6;
    const isolated = (
      await as(farmer.token)
        .post("/farmers/me/plots")
        .send({
          surveyNo: "ISO/" + randomInt(0, 1e6),
          extentAcres: 2.5,
          villageId: geo.mandal.villages[0].id,
          latitude: lat,
          longitude: lng,
          crops: [],
        })
        .expect(201)
    ).body.data.id as string;
    const cheapFar = await listed({ lat: lat + 0.115, lng, ratePaise: 50_000, type: "FPO" }); // ~13 km
    const dearNear = await listed({
      lat: lat + 0.005,
      lng: lng + 0.0133,
      ratePaise: 200_000,
      type: "CHC",
    }); // ~1.4 km
    const mine = [cheapFar.service.id, dearNear.service.id];
    const here = (params: Record<string, string | number>) =>
      search({ plotId: isolated, ...params });
    const ordered = async (params: Record<string, string | number>) =>
      ids((await here(params).expect(200)).body).filter((id) => mine.includes(id));
    expect(await ordered({ sort: "price" })).toEqual([cheapFar.service.id, dearNear.service.id]);
    expect(await ordered({ sort: "distance" })).toEqual([dearNear.service.id, cheapFar.service.id]);
    expect(await ordered({ maxDistanceKm: 5 })).toEqual([dearNear.service.id]);
    expect(await ordered({ maxPricePaise: 200_000 })).toEqual([cheapFar.service.id]);
    expect(await ordered({ minPricePaise: 200_000 })).toEqual([dearNear.service.id]);
    expect(await ordered({ providerTypes: "FPO,AGENCY" })).toEqual([cheapFar.service.id]);
    // A smaller area is priced for that area.
    const half = (await here({ areaAcres: 1, sort: "price" }).expect(200)).body.data.items.find(
      (i: { equipmentServiceId: string }) => i.equipmentServiceId === cheapFar.service.id,
    );
    expect(half.estimate).toMatchObject({ quantity: 1, totalPaise: 50_000 });
    const page = (await search({}).expect(200)).body.data;
    expect(page).toMatchObject({
      page: 1,
      pageSize: 20,
      query: { areaAcres: 2.5, slot: "MORNING" },
    });
  });

  it("validates the plot, date, area and filters", async () => {
    const tooSoon = await search({ date: addDays(istDateKey(new Date()), -1) }).expect(422);
    expect(tooSoon.body.errors[0].field).toBe("date");
    await search({ date: addDays(istDateKey(new Date()), 400) }).expect(422);
    const area = await search({ areaAcres: 3 }).expect(422);
    expect(area.body.errors[0].field).toBe("areaAcres");
    await search({ slot: "NIGHT" }).expect(422);
    await search({ minPricePaise: 5, maxPricePaise: 1 }).expect(422);
    await search({ providerTypes: "FPO,NOPE" }).expect(422);
    await search({ page: 11 }).expect(422);

    const other = await provisionFarmer();
    const { token } = await signIn(other.username);
    const noProfile = await search({}, token).expect(409);
    expect(noProfile.body.code).toBe("PROFILE_REQUIRED");
    const provider = await provisionProvider();
    await search({}, (await signIn(provider.username)).token).expect(403);
  });

  it("refuses another farmer's plot as if it did not exist", async () => {
    const other = await provisionFarmer();
    const { token } = await signIn(other.username);
    await as(token)
      .post("/farmers/me")
      .send({
        fullName: "Other",
        relationType: "FATHER",
        relativeName: "Someone",
        gender: "FEMALE",
        mobile: mobile(),
        districtId: geo.district.id,
        mandalId: geo.mandal.id,
        villageId: geo.mandal.villages[0].id,
        preferredLanguage: "en",
        notifications: { sms: true, inApp: true, push: false },
      })
      .expect(201);
    const response = await search({}, token).expect(422);
    expect(response.body.errors).toEqual([
      { field: "plotId", message: "Choose one of your plots." },
    ]);
  });
});

describe("map", () => {
  it("returns one point per provider at about 1 km precision", async () => {
    const a = await listed({ lat: 17.40321, lng: 78.50987 });
    const second = await addEquipment(a.provider.id, "TRACTOR", 1);
    await database.equipmentService.create({
      data: {
        equipmentId: second.id,
        operationId: ploughing,
        pricingBasis: "ACRE",
        ratePaise: 70_000,
        workRateAcresPerHour: 1,
      },
    });
    const query = new URLSearchParams({ plotId, operationId: ploughing, date, slot: "MORNING" });
    const map = (
      await as(farmer.token)
        .get("/search/services/map?" + query)
        .expect(200)
    ).body.data;
    expect(map).toMatchObject({ type: "FeatureCollection", tooMany: false });
    const feature = map.features.find(
      (f: { properties: { providerId: string } }) => f.properties.providerId === a.provider.id,
    );
    expect(feature).toMatchObject({
      geometry: { type: "Point", coordinates: [78.51, 17.4] },
      properties: { services: 2, fromPaise: 175_000 },
    });
    const outside = new URLSearchParams({
      plotId,
      operationId: ploughing,
      date,
      slot: "MORNING",
      bbox: "79,18,80,19",
    });
    const empty = (
      await as(farmer.token)
        .get("/search/services/map?" + outside)
        .expect(200)
    ).body.data;
    expect(
      empty.features.map((f: { properties: { providerId: string } }) => f.properties.providerId),
    ).not.toContain(a.provider.id);
    await as(farmer.token)
      .get("/search/services/map?" + query + "&bbox=1,2,3")
      .expect(422);
  });
});

describe("service detail and estimate", () => {
  it("shows what a farmer may see, with a coverage circle around the rounded point", async () => {
    const s = await listed({ lat: 17.40321, lng: 78.50987, radiusKm: 10 });
    const detail = (
      await as(farmer.token).get(`/search/services/${s.service.id}?plotId=${plotId}`).expect(200)
    ).body.data;
    expect(detail).toMatchObject({
      equipmentServiceId: s.service.id,
      operation: { code: "PLOUGHING" },
      equipment: { make: "Mahindra", activeUnits: 1, photoUrls: [] },
      provider: {
        name: s.provider.name,
        approxLocation: { lat: 17.4, lng: 78.51 },
        coverage: { mode: "RADIUS", radiusKm: 10, circle: { type: "Polygon" } },
        district: { id: geo.district.id },
      },
    });
    expect(detail.provider.workingHours).toHaveLength(7);
    expect(detail.distanceKm).toBeGreaterThan(1);
    expect(JSON.stringify(detail)).not.toMatch(/Secret|mobile|contactPerson/);
    await database.provider.update({ where: { id: s.provider.id }, data: { status: "SUSPENDED" } });
    await as(farmer.token)
      .get("/search/services/" + s.service.id)
      .expect(404);
    await as(farmer.token).get("/search/services/not-a-uuid").expect(404);
  });

  it("prices exactly as search does, with travel, advance, availability and cancellation terms", async () => {
    const s = await listed({
      ratePaise: 100_000,
      travel: { travelMode: "PER_KM", travelPerKmPaise: 1_000, freeRadiusKm: 0 },
    });
    await database.appSetting.create({
      data: {
        key: "booking",
        value: { advancePct: 25, platformFee: { pct: 2, chargedTo: "FARMER" }, taxPct: 5 },
      },
    });
    const body = {
      equipmentServiceId: s.service.id,
      plotId,
      date,
      slot: "MORNING",
      paymentMode: "ONLINE_ADVANCE",
    };
    const quote = (await as(farmer.token).post("/pricing/estimate").send(body).expect(200)).body
      .data;
    const listedItem = (await search({}).expect(200)).body.data.items.find(
      (i: { equipmentServiceId: string }) => i.equipmentServiceId === s.service.id,
    );
    expect(quote.price.totalPaise).toBe(listedItem.estimate.totalPaise);
    const lineCodes = quote.price.lines.map((l: { code: string }) => l.code);
    expect(lineCodes).toEqual(["BASE", "TRAVEL", "PLATFORM_FEE", "TAX"]);
    expect(quote.price.basePaise).toBe(250_000);
    expect(quote.price.platformFeePaise).toBe(5_000);
    expect(quote.price.advancePaise).toBe(Math.ceil(quote.price.totalPaise / 4));
    expect(quote).toMatchObject({
      paymentMode: "ONLINE_ADVANCE",
      quantity: { basis: "ACRE", value: 2.5, derived: false },
      availability: { available: true, startsAt: istInstant(date, 360).toISOString() },
      cancellation: {
        scope: "STATEWIDE",
        tiers: [
          { hoursBefore: 24, refundPct: 100 },
          { hoursBefore: 6, refundPct: 50 },
          { hoursBefore: 0, refundPct: 0 },
        ],
      },
    });
    const cash = (
      await as(farmer.token)
        .post("/pricing/estimate")
        .send({ equipmentServiceId: s.service.id, plotId, paymentMode: "CASH_ON_COMPLETION" })
        .expect(200)
    ).body.data;
    expect(cash).toMatchObject({
      availability: null,
      cancellation: null,
      price: { advancePaise: 0 },
    });
  });

  it("reports an unavailable slot and refuses inputs that do not fit the service", async () => {
    const weekday = isoWeekday(date);
    const s = await listed({ hours: allWeek.filter((h) => h.weekday !== weekday) });
    const post = (extra: Record<string, unknown>) =>
      as(farmer.token)
        .post("/pricing/estimate")
        .send({ equipmentServiceId: s.service.id, plotId, ...extra });
    expect((await post({ date, slot: "MORNING" }).expect(200)).body.data.availability).toEqual({
      available: false,
      reason: "NOT_WORKING_DAY",
      startsAt: null,
      endsAt: null,
      schedule: [],
    });
    expect((await post({ hours: 2 }).expect(422)).body.errors[0].field).toBe("hours");
    expect((await post({ date }).expect(422)).body.errors[0].field).toBe("slot");
    expect((await post({ unknown: 1 }).expect(422)).body.errors[0].field).toBe("unknown");
    await database.appSetting.create({
      data: { key: "booking", value: { enabledPaymentModes: ["CASH_ON_COMPLETION"] } },
    });
    expect((await post({ paymentMode: "ONLINE_ADVANCE" }).expect(422)).body.errors[0].field).toBe(
      "paymentMode",
    );
  });
});

describe("equipment photos", () => {
  it("are readable by farmers while the equipment is listed", async () => {
    const s = await listed();
    const file = await database.storedFile.create({
      data: {
        bucket: "EQUIPMENT_PHOTO",
        relPath: "private/equipment-photos/test/" + s.equipment.id + ".png",
        originalName: "p.png",
        mimeType: "image/png",
        sizeBytes: 1,
        sha256: "0".repeat(64),
        ownerUserId: s.userId,
        entityType: "equipment",
        entityId: s.equipment.id,
        attachedAt: new Date(),
      },
    });
    await database.equipmentPhoto.create({
      data: { equipmentId: s.equipment.id, fileId: file.id, sortOrder: 0 },
    });
    const asFarmer = {
      id: farmer.id,
      roles: ["FARMER"],
      permissions: [],
    } as unknown as UserSummary;
    const details = { requestId: "00000000-0000-4000-8000-000000000000" };
    await expect(readableFile(asFarmer, file.id, details)).resolves.toMatchObject({ id: file.id });
    const result = (await search({}).expect(200)).body.data.items.find(
      (i: { equipmentServiceId: string }) => i.equipmentServiceId === s.service.id,
    );
    expect(result.equipment.photoUrl).toBe("/api/v1/files/" + file.id);
    await database.equipment.update({
      where: { id: s.equipment.id },
      data: { status: "INACTIVE" },
    });
    await expect(readableFile(asFarmer, file.id, details)).rejects.toMatchObject({ status: 404 });
    const provider = { ...asFarmer, roles: ["PROVIDER"] } as unknown as UserSummary;
    await database.equipment.update({ where: { id: s.equipment.id }, data: { status: "ACTIVE" } });
    await expect(readableFile(provider, file.id, details)).rejects.toMatchObject({ status: 404 });
  });
});
