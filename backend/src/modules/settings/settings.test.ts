import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { database } from "../../config/database.js";
import { isExclusionViolation } from "../../utils/pg-errors.js";
import {
  as,
  cleanupFactories,
  clearLoginLimits,
  provisionFarmer,
  provisionOfficer,
  provisionProvider,
  sampleGeo,
  signIn,
} from "../../../tests/factories.js";
import { resolveRule } from "../cancellation-rules/cancellation-rules.service.js";
import { BOOKING_SETTINGS_KEY, defaultBookingSettings } from "./booking-settings.js";

type Geo = Awaited<ReturnType<typeof sampleGeo>>;
let geo: Geo;
let tractorId: string;
let token: string;
let adminId: string;
const DEFAULT_FROM = new Date("2026-01-01T00:00:00+05:30");
const HOUR = 3_600_000;
const defaultTiers = [
  { hoursBefore: 24, refundPct: 100 },
  { hoursBefore: 6, refundPct: 50 },
  { hoursBefore: 0, refundPct: 0 },
];

beforeAll(async () => {
  await resetRules();
  geo = await sampleGeo();
  tractorId = (await database.serviceCategory.findUniqueOrThrow({ where: { code: "TRACTOR" } })).id;
});
beforeEach(async () => {
  await clearLoginLimits();
  const admin = await provisionOfficer("STATE");
  adminId = admin.id;
  token = (await signIn(admin.username)).token;
});
/** Back to the migration's state: only the default statewide rule, open-ended. */
async function resetRules() {
  const isDefault = { categoryId: null, districtId: null, effectiveFrom: DEFAULT_FROM };
  await database.cancellationRule.updateMany({ data: { supersedesId: null } });
  await database.cancellationRule.deleteMany({ where: { NOT: isDefault } });
  const restored = await database.cancellationRule.updateMany({
    where: isDefault,
    data: { effectiveTo: null, isActive: true },
  });
  if (restored.count === 0)
    await database.cancellationRule.create({
      data: { ...isDefault, tiers: defaultTiers, note: "Default statewide policy" },
    });
}
afterEach(async () => {
  await resetRules();
  await database.appSetting.deleteMany({ where: { key: BOOKING_SETTINGS_KEY } });
});
afterAll(cleanupFactories);

const tiers = (a: number, b: number) => [
  { hoursBefore: 48, refundPct: a },
  { hoursBefore: 0, refundPct: b },
];
const inHours = (h: number) => new Date(Date.now() + h * HOUR).toISOString();

describe("permissions", () => {
  it("limits booking settings and cancellation rules to settings.manage holders", async () => {
    const district = await provisionOfficer("DISTRICT", geo.district.id);
    for (const user of [district, await provisionFarmer(), await provisionProvider()]) {
      const t = (await signIn(user.username)).token;
      await as(t).get("/admin/settings/booking").expect(403);
      await as(t).put("/admin/settings/booking").send(defaultBookingSettings).expect(403);
      await as(t).get("/admin/cancellation-rules").expect(403);
      await as(t).get("/admin/cancellation-rules/preview?hoursBefore=1").expect(403);
      await as(t)
        .post("/admin/cancellation-rules")
        .send({ tiers: tiers(100, 0) })
        .expect(403);
    }
    await as("bad").get("/admin/settings/booking").expect(401);
  });
});

describe("booking settings", () => {
  it("returns defaults, saves a valid change with an audit entry, and rejects invalid ones", async () => {
    const initial = (await as(token).get("/admin/settings/booking").expect(200)).body.data;
    expect(initial).toMatchObject({ settings: defaultBookingSettings, updatedAt: null });

    const next = {
      ...defaultBookingSettings,
      advancePct: 25,
      platformFee: { pct: 2.5, chargedTo: "FARMER" },
    };
    const saved = (await as(token).put("/admin/settings/booking").send(next).expect(200)).body.data;
    expect(saved.settings).toEqual(next);
    expect(saved.updatedAt).not.toBeNull();
    const entry = await database.auditLog.findFirstOrThrow({
      where: { actorUserId: adminId, action: "BOOKING_SETTINGS_UPDATED" },
    });
    expect((entry.metadata as { changed: string[] }).changed.sort()).toEqual([
      "advancePct",
      "platformFee",
    ]);

    for (const bad of [
      { ...next, advancePct: 0 },
      { ...next, extra: true },
      { ...next, enabledPaymentModes: [] },
      { ...next, enabledPaymentModes: ["ONLINE_ADVANCE", "ONLINE_ADVANCE"] },
      { ...next, rankingWeights: { distance: 0.5, price: 0.5, completion: 0.5, rating: 0 } },
      { ...next, taxPct: 1.234 },
      { ...next, minLeadHours: 48, maxDaysAhead: 1 },
      { advancePct: 30 },
    ])
      await as(token).put("/admin/settings/booking").send(bad).expect(422);
    expect((await as(token).get("/admin/settings/booking")).body.data.settings.advancePct).toBe(25);
  });

  it("falls back to defaults when the stored value is invalid", async () => {
    await database.appSetting.create({
      data: { key: BOOKING_SETTINGS_KEY, value: { advancePct: "lots" } },
    });
    expect((await as(token).get("/admin/settings/booking").expect(200)).body.data.settings).toEqual(
      defaultBookingSettings,
    );
  });
});

describe("cancellation rules", () => {
  it("ships a statewide default and resolves the most specific active rule", async () => {
    const statewide = await resolveRule(database, {});
    expect(statewide).toMatchObject({
      scope: "STATEWIDE",
      tiers: [
        { hoursBefore: 24, refundPct: 100 },
        { hoursBefore: 6, refundPct: 50 },
        { hoursBefore: 0, refundPct: 0 },
      ],
    });
    await as(token)
      .post("/admin/cancellation-rules")
      .send({ categoryId: tractorId, tiers: tiers(90, 10) })
      .expect(201);
    await as(token)
      .post("/admin/cancellation-rules")
      .send({ districtId: geo.district.id, tiers: tiers(80, 20) })
      .expect(201);
    await as(token)
      .post("/admin/cancellation-rules")
      .send({
        categoryId: tractorId,
        districtId: geo.district.id,
        tiers: tiers(70, 30),
        note: "Local rule",
      })
      .expect(201);

    const pct = async (q: string) =>
      (
        await as(token)
          .get("/admin/cancellation-rules/preview?" + q)
          .expect(200)
      ).body.data;
    expect((await pct("hoursBefore=100")).refundPct).toBe(100);
    expect((await pct("hoursBefore=12")).refundPct).toBe(50);
    expect((await pct("hoursBefore=100&categoryId=" + tractorId)).refundPct).toBe(90);
    expect(
      (await pct("hoursBefore=100&districtId=" + geo.otherDistrict.id + "&categoryId=" + tractorId))
        .refundPct,
    ).toBe(90);
    expect((await pct("hoursBefore=1&districtId=" + geo.district.id)).refundPct).toBe(20);
    const local = await pct(
      "hoursBefore=1&districtId=" + geo.district.id + "&categoryId=" + tractorId,
    );
    expect(local).toMatchObject({ refundPct: 30, rule: { scope: "DISTRICT_CATEGORY" } });

    const list = (await as(token).get("/admin/cancellation-rules?status=CURRENT").expect(200)).body
      .data;
    expect(list.total).toBe(4);
    expect(
      (await as(token).get("/admin/cancellation-rules?scope=DISTRICT").expect(200)).body.data.items,
    ).toHaveLength(1);
    await as(token).get("/admin/cancellation-rules/preview").expect(422);
  });

  it("versions a scope: a new version closes the current one, and later ones are withdrawn", async () => {
    const path = "/admin/cancellation-rules";
    const v1 = (
      await as(token)
        .post(path)
        .send({ districtId: geo.district.id, tiers: tiers(100, 0) })
        .expect(201)
    ).body.data;
    const v2 = (
      await as(token)
        .post(path)
        .send({ districtId: geo.district.id, tiers: tiers(60, 0), effectiveFrom: inHours(48) })
        .expect(201)
    ).body.data;
    expect(v2).toMatchObject({ status: "SCHEDULED", supersedesId: v1.id });
    const v1Row = await database.cancellationRule.findUniqueOrThrow({ where: { id: v1.id } });
    expect(v1Row.effectiveTo?.toISOString()).toBe(v2.effectiveFrom);
    // Before v2 starts the district still gets v1; afterwards v2.
    const at = (h: number) =>
      resolveRule(database, { districtId: geo.district.id, at: new Date(Date.now() + h * HOUR) });
    expect((await at(1)).id).toBe(v1.id);
    expect((await at(49)).id).toBe(v2.id);

    // Publishing for an earlier moment withdraws the scheduled v2.
    const v3 = (
      await as(token)
        .post(path)
        .send({ districtId: geo.district.id, tiers: tiers(40, 0), effectiveFrom: inHours(24) })
        .expect(201)
    ).body.data;
    expect(
      (await database.cancellationRule.findUniqueOrThrow({ where: { id: v2.id } })).isActive,
    ).toBe(false);
    expect((await at(49)).id).toBe(v3.id);
    expect(
      await database.auditLog.count({
        where: { actorUserId: adminId, action: "CANCELLATION_RULE_WITHDRAWN", entityId: v2.id },
      }),
    ).toBe(1);
    expect(
      await database.auditLog.count({
        where: { actorUserId: adminId, action: "CANCELLATION_RULE_CREATED" },
      }),
    ).toBe(3);

    for (const bad of [
      { tiers: tiers(100, 0), effectiveFrom: inHours(-2) },
      { tiers: tiers(100, 0), effectiveFrom: inHours(24 * 400) },
      { tiers: tiers(0, 100) },
      { tiers: tiers(100, 0), categoryId: "00000000-0000-4000-8000-000000000000" },
      { tiers: tiers(100, 0), scope: "STATEWIDE" },
    ])
      await as(token).post(path).send(bad).expect(422);
  });

  it("guards switching off: never the statewide rule in force; a scheduled one restores its predecessor", async () => {
    const path = "/admin/cancellation-rules";
    const statewide = await resolveRule(database, {});
    expect(
      (
        await as(token)
          .post(path + "/" + statewide.id + "/deactivate")
          .expect(409)
      ).body.code,
    ).toBe("LAST_STATEWIDE_RULE");
    const next = (
      await as(token)
        .post(path)
        .send({ tiers: tiers(100, 20), effectiveFrom: inHours(24) })
        .expect(201)
    ).body.data;
    expect(
      (await database.cancellationRule.findUniqueOrThrow({ where: { id: statewide.id } }))
        .effectiveTo,
    ).not.toBeNull();
    const off = (
      await as(token)
        .post(path + "/" + next.id + "/deactivate")
        .expect(200)
    ).body.data;
    expect(off.status).toBe("INACTIVE");
    expect(
      (await database.cancellationRule.findUniqueOrThrow({ where: { id: statewide.id } }))
        .effectiveTo,
    ).toBeNull();
    expect(
      (
        await as(token)
          .post(path + "/" + next.id + "/deactivate")
          .expect(409)
      ).body.code,
    ).toBe("INVALID_STATE");

    const district = (
      await as(token)
        .post(path)
        .send({ districtId: geo.district.id, tiers: tiers(100, 0) })
        .expect(201)
    ).body.data;
    await as(token)
      .post(path + "/" + district.id + "/deactivate")
      .expect(200);
    expect((await resolveRule(database, { districtId: geo.district.id })).scope).toBe("STATEWIDE");
    await as(token)
      .post(path + "/00000000-0000-4000-8000-000000000000/deactivate")
      .expect(404);
    await as(token)
      .post(path + "/nope/deactivate")
      .expect(404);
  });

  it("enforces one active version per scope and moment in the database", async () => {
    const error = await database.cancellationRule
      .create({ data: { tiers: tiers(100, 0), effectiveFrom: new Date() } })
      .catch((e: unknown) => e);
    expect(isExclusionViolation(error)).toBe(true);
    expect(isExclusionViolation(error, "ex_cancellation_rule_scope_period")).toBe(true);
    expect(isExclusionViolation(new Error("other"))).toBe(false);
  });
});
