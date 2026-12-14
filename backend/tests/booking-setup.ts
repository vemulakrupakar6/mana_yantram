import { randomInt, randomUUID } from "node:crypto";
import { database } from "../src/config/database.js";
import { addDays, istDateKey } from "../src/common/time/ist.js";
import { as, provisionFarmer, provisionProvider, sampleGeo, signIn } from "./factories.js";
import { addEquipment } from "./provider-setup.js";

/** Shared fixtures for booking and payment tests: a farmer with a plot, a listed provider. */
type Geo = Awaited<ReturnType<typeof sampleGeo>>;
interface Context {
  geo: Geo;
  ploughing: string;
  paddy: string;
}
let context: Promise<Context> | undefined;
let loaded: Context | undefined;
/** Loads the master data the fixtures need; await it in `beforeAll`. */
export const bookingContext = () =>
  (context ??= (async () =>
    (loaded = {
      geo: await sampleGeo(),
      ploughing: (await database.operation.findUniqueOrThrow({ where: { code: "PLOUGHING" } })).id,
      paddy: (await database.crop.findFirstOrThrow({ where: { code: "PADDY" } })).id,
    }))());
const ready = () => {
  if (!loaded) throw new Error("await bookingContext() in beforeAll first");
  return loaded;
};

/** Three days out, so the default 12-hour lead time and accept windows never interfere. */
export const bookingDate = addDays(istDateKey(new Date()), 3);
export const mobile = () => "9" + String(randomInt(0, 1e9)).padStart(9, "0");
export const key = () => randomUUID();
const allWeek = [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
  weekday,
  startMinute: 360,
  endMinute: 1080,
}));

/** A farmer with a profile and one 2.5-acre plot ~2 km from the providers' base. */
export async function farmerWithPlot() {
  const { geo, paddy } = await bookingContext();
  const user = await provisionFarmer();
  const { token } = await signIn(user.username);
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
  const plotId = (
    await as(token)
      .post("/farmers/me/plots")
      .send({
        surveyNo: "12/A",
        extentAcres: 2.5,
        villageId: geo.mandal.villages[0].id,
        latitude: 17.385,
        longitude: 78.4867,
        crops: [{ cropId: paddy, season: "KHARIF", year: new Date().getFullYear() }],
      })
      .expect(201)
  ).body.data.id as string;
  return { user, token, plotId };
}
export type Farmer = Awaited<ReturnType<typeof farmerWithPlot>>;

/** An APPROVED provider with one tractor offering ploughing at ₹1,000 per acre. */
export async function listed(units = 1) {
  const { geo, ploughing } = await bookingContext();
  const user = await provisionProvider();
  const { token } = await signIn(user.username);
  const provider = await database.provider.create({
    data: {
      providerNo: "TB" + randomInt(0, 1e9),
      userId: user.id,
      type: "INDIVIDUAL",
      name: "Booked " + randomInt(0, 1e6),
      contactPerson: "Rama Rao",
      mobile: mobile(),
      addressLine: "Main road",
      districtId: geo.district.id,
      mandalId: geo.mandal.id,
      villageId: geo.mandal.villages[0].id,
      baseLatitude: 17.4,
      baseLongitude: 78.5,
      coverageMode: "RADIUS",
      coverageRadiusKm: 25,
      status: "APPROVED",
      approvedAt: new Date(),
      workingHours: { create: allWeek },
    },
  });
  const equipment = await addEquipment(provider.id, "TRACTOR", units);
  const service = await database.equipmentService.create({
    data: {
      equipmentId: equipment.id,
      operationId: ploughing,
      pricingBasis: "ACRE",
      ratePaise: 100_000,
      workRateAcresPerHour: 1,
    },
  });
  return { user, token, provider, equipment, service };
}
export type Listed = Awaited<ReturnType<typeof listed>>;

export function book(
  farmer: Farmer,
  service: { id: string },
  body: Record<string, unknown> = {},
  idempotencyKey = key(),
) {
  const { paddy } = ready();
  return as(farmer.token)
    .post("/bookings")
    .set("Idempotency-Key", idempotencyKey)
    .send({
      equipmentServiceId: service.id,
      plotId: farmer.plotId,
      cropId: paddy,
      date: bookingDate,
      slot: "MORNING",
      paymentMode: "CASH_ON_COMPLETION",
      ...body,
    });
}
export const accept = (p: Listed, id: string, body: Record<string, unknown> = {}) =>
  as(p.token).post(`/provider/bookings/${id}/accept`).set("Idempotency-Key", key()).send(body);
export const notifications = (userId: string, entityId: string) =>
  database.notification.findMany({ where: { userId, entityId }, select: { eventCode: true } });
export const eventCodes = async (userId: string, entityId: string) =>
  (await notifications(userId, entityId)).map((n) => n.eventCode).sort();
