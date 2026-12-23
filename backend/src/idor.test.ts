import { randomInt, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { database } from "./config/database.js";
import { openApi } from "./config/swagger.js";
import {
  as,
  cleanupFactories,
  clearLoginLimits,
  provisionOfficer,
  provisionUser,
  sampleGeo,
  signIn,
} from "../tests/factories.js";
import {
  accept,
  book,
  bookingContext,
  bookingDate,
  farmerWithPlot,
  key,
  listed,
  mobile,
  type Listed,
} from "../tests/booking-setup.js";
import { addDays } from "./common/time/ist.js";

/**
 * IDOR suite (plan §14): every booking-scoped endpoint, called by someone of the right role who is
 * not a party to the booking, answers 404 (never 403, which would confirm the id exists) and
 * changes nothing. Officers outside the booking's district get the same. Lists never leak.
 */

type Role = "farmer" | "provider" | "operator" | "officer";
interface Call {
  role: Role;
  method: "get" | "post";
  path: string;
  body?: Record<string, unknown>;
}

async function operatorOf(p: Listed) {
  const user = await provisionUser("OPERATOR", { mobile: mobile() });
  const { token } = await signIn(user.username);
  const operator = await database.operator.create({
    data: {
      userId: user.id,
      providerId: p.provider.id,
      fullName: "Venkat " + randomInt(0, 1e6),
      equipment: { create: [{ equipmentId: p.equipment.id }] },
    },
  });
  return { user, token, operator };
}

let world: Awaited<ReturnType<typeof build>>;
async function build() {
  const { geo } = await bookingContext();
  const owner = await farmerWithPlot();
  const otherFarmer = await farmerWithPlot();
  const provider = await listed(2);
  const otherProvider = await listed();
  const operator = await operatorOf(provider);
  const otherOperator = await operatorOf(otherProvider);
  const officer = (await signIn((await provisionOfficer("DISTRICT", geo.district.id)).username))
    .token;
  const elsewhere = (await sampleGeo()).otherDistrict;
  const outsider = (await signIn((await provisionOfficer("DISTRICT", elsewhere.id)).username))
    .token;

  // A scheduled cash booking with a pending reschedule request from the farmer.
  const scheduled = (await book(owner, provider.service).expect(201)).body.data.id as string;
  await accept(provider, scheduled).expect(200);
  await as(provider.token)
    .post(`/provider/bookings/${scheduled}/assign`)
    .set("Idempotency-Key", key())
    .send({ operatorId: operator.operator.id })
    .expect(200);
  const rid = (
    await as(owner.token)
      .post(`/bookings/${scheduled}/reschedule-requests`)
      .set("Idempotency-Key", key())
      .send({
        date: addDays(bookingDate, 1),
        slot: "MORNING",
        reason: "Rain expected that day",
        weather: false,
      })
      .expect(201)
  ).body.data.reschedule.pending.id as string;

  // An online booking waiting for its advance, with an open order.
  const online = (
    await book(owner, provider.service, {
      paymentMode: "ONLINE_ADVANCE",
      date: addDays(bookingDate, 3),
    }).expect(201)
  ).body.data.id as string;
  await accept(provider, online).expect(200);
  const orderId = (
    await as(owner.token)
      .post("/payments/orders")
      .set("Idempotency-Key", key())
      .send({ bookingId: online, purpose: "ADVANCE" })
      .expect(201)
  ).body.data.orderId as string;

  return {
    owner,
    provider,
    operator,
    officer,
    scheduled,
    online,
    rid,
    orderId,
    intruders: {
      farmer: otherFarmer.token,
      provider: otherProvider.token,
      operator: otherOperator.token,
      officer: outsider,
    } satisfies Record<Role, string>,
  };
}

/** Every booking-scoped endpoint, with a body that passes validation (so 404 is the only answer). */
function calls(): Call[] {
  const { scheduled: b, online, rid, orderId } = world;
  const reason = { reason: "Testing access to this booking" };
  const move = { date: addDays(bookingDate, 2), slot: "MORNING", ...reason, weather: false };
  return [
    { role: "farmer", method: "get", path: `/bookings/${b}` },
    { role: "farmer", method: "get", path: `/bookings/${b}/alternatives` },
    { role: "farmer", method: "post", path: `/bookings/${b}/cancel`, body: reason },
    { role: "farmer", method: "post", path: `/bookings/${b}/reschedule-requests`, body: move },
    {
      role: "farmer",
      method: "post",
      path: `/bookings/${b}/reschedule-requests/${rid}/respond`,
      body: { accept: true },
    },
    { role: "farmer", method: "post", path: `/bookings/${b}/confirm-completion` },
    { role: "farmer", method: "post", path: `/bookings/${b}/dispute`, body: reason },
    { role: "farmer", method: "post", path: `/bookings/${b}/confirm-cash` },
    { role: "farmer", method: "post", path: `/bookings/${b}/dispute-cash`, body: reason },
    {
      role: "farmer",
      method: "post",
      path: "/payments/orders",
      body: { bookingId: online, purpose: "ADVANCE" },
    },
    {
      role: "farmer",
      method: "post",
      path: `/payments/orders/${orderId}/verify`,
      body: { razorpayPaymentId: "pay_ABCDEFGHIJKLMN", razorpaySignature: "a".repeat(64) },
    },
    { role: "farmer", method: "get", path: `/payments/orders/${orderId}/status` },
    { role: "provider", method: "get", path: `/provider/bookings/${b}` },
    { role: "provider", method: "get", path: `/provider/bookings/${b}/assign-options` },
    {
      role: "provider",
      method: "post",
      path: `/provider/bookings/${online}/accept`,
      body: { adjustmentPaise: 0, chemicalPaise: 0 },
    },
    {
      role: "provider",
      method: "post",
      path: `/provider/bookings/${online}/reject`,
      body: { reasonCode: "BUSY_ON_DATE" },
    },
    {
      role: "provider",
      method: "post",
      path: `/provider/bookings/${b}/cancel`,
      body: { ...reason, weather: false },
    },
    {
      role: "provider",
      method: "post",
      path: `/provider/bookings/${b}/assign`,
      body: { selfOperated: true },
    },
    {
      role: "provider",
      method: "post",
      path: `/provider/bookings/${b}/reschedule-requests`,
      body: move,
    },
    {
      role: "provider",
      method: "post",
      path: `/provider/bookings/${b}/reschedule-requests/${rid}/respond`,
      body: { accept: false },
    },
    {
      role: "provider",
      method: "post",
      path: `/provider/bookings/${b}/start`,
      body: { otp: "123456" },
    },
    {
      role: "provider",
      method: "post",
      path: `/provider/bookings/${b}/submit-work`,
      body: {
        actualAreaAcres: 2.5,
        beforePhotoIds: [randomUUID()],
        afterPhotoIds: [randomUUID()],
        completionOtp: "123456",
      },
    },
    {
      role: "provider",
      method: "post",
      path: `/provider/bookings/${b}/cash-received`,
      body: { amountPaise: 250_000 },
    },
    { role: "operator", method: "get", path: `/operator/jobs/${b}` },
    {
      role: "operator",
      method: "post",
      path: `/operator/jobs/${b}/start`,
      body: { otp: "123456" },
    },
    {
      role: "operator",
      method: "post",
      path: `/operator/jobs/${b}/submit-work`,
      body: {
        actualAreaAcres: 2.5,
        beforePhotoIds: [randomUUID()],
        afterPhotoIds: [randomUUID()],
        completionOtp: "123456",
      },
    },
    {
      role: "farmer",
      method: "post",
      path: `/bookings/${b}/job-otp`,
      body: { purpose: "START" },
    },
    { role: "officer", method: "get", path: `/admin/bookings/${b}` },
  ];
}

const send = (token: string, c: Call) => {
  const req = as(token);
  return c.method === "get"
    ? req.get(c.path)
    : req
        .post(c.path)
        .set("Idempotency-Key", key())
        .send(c.body ?? {});
};
const snapshot = async () => ({
  bookings: await database.booking.findMany({
    where: { id: { in: [world.scheduled, world.online] } },
    select: { id: true, status: true, version: true, paymentStatus: true },
    orderBy: { id: "asc" },
  }),
  events: await database.bookingEvent.count({
    where: { bookingId: { in: [world.scheduled, world.online] } },
  }),
  orders: await database.paymentOrder.findMany({
    where: { bookingId: world.online },
    select: { id: true, status: true },
  }),
  reschedule: await database.bookingReschedule.findUniqueOrThrow({
    where: { id: world.rid },
    select: { status: true },
  }),
  assignments: await database.jobAssignment.count({
    where: { bookingId: world.scheduled, status: "ACTIVE" },
  }),
});

beforeAll(async () => {
  await bookingContext();
  await clearLoginLimits();
  world = await build();
});
beforeEach(async () => {
  await clearLoginLimits();
});
afterAll(async () => {
  await cleanupFactories();
});

describe("access to other people's bookings", () => {
  it("covers documented endpoints only (a typo would otherwise pass as a 404)", () => {
    const documented = Object.entries(openApi.paths as Record<string, object>).flatMap(
      ([path, item]) =>
        Object.keys(item).map((method) => ({
          method,
          pattern: new RegExp("^" + path.replace(/\{\w+\}/g, "[^/]+") + "$"),
        })),
    );
    const unknown = calls().filter(
      (c) => !documented.some((d) => d.method === c.method && d.pattern.test(c.path)),
    );
    expect(unknown).toEqual([]);
    expect(calls().length).toBeGreaterThanOrEqual(27);
  });

  it("finds the booking for its own parties (the ids are real)", async () => {
    const owners: Record<Role, string> = {
      farmer: world.owner.token,
      provider: world.provider.token,
      operator: world.operator.token,
      officer: world.officer,
    };
    // Alternatives exist only after a rejection (409 here); what matters is that it is not a 404.
    for (const c of calls().filter((c) => c.method === "get"))
      expect((await send(owners[c.role], c)).status, c.path).not.toBe(404);
  });

  it("answers 404 to a non-party of the right role and changes nothing", async () => {
    const before = await snapshot();
    const leaks: string[] = [];
    for (const c of calls()) {
      const res = await send(world.intruders[c.role], c);
      if (res.status !== 404 || res.body.code !== "NOT_FOUND")
        leaks.push(
          `${c.role} ${c.method.toUpperCase()} ${c.path} → ${res.status} ${res.body.code}`,
        );
    }
    expect(leaks).toEqual([]);
    expect(await snapshot()).toEqual(before);
  });

  it("refuses callers of another role before looking anything up", async () => {
    const wrongRole: Record<Role, string> = {
      farmer: world.provider.token,
      provider: world.owner.token,
      operator: world.owner.token,
      officer: world.owner.token,
    };
    const before = await snapshot();
    const leaks: string[] = [];
    for (const c of calls()) {
      const res = await send(wrongRole[c.role], c);
      if (res.status !== 403) leaks.push(`${c.role} ${c.path} → ${res.status}`);
    }
    expect(leaks).toEqual([]);
    expect(await snapshot()).toEqual(before);
  });

  it("never lists someone else's booking, payment or job", async () => {
    const { intruders, scheduled, online } = world;
    const ids = (body: { data: { items: { id: string }[] } }) => body.data.items.map((i) => i.id);
    for (const bucket of ["requests", "active", "upcoming", "inProgress", "past"]) {
      expect(
        ids((await as(intruders.farmer).get(`/bookings?bucket=${bucket}`)).body),
      ).not.toContain(scheduled);
      const provider = await as(intruders.provider).get(`/provider/bookings?bucket=${bucket}`);
      expect(ids(provider.body)).not.toContain(scheduled);
      expect(ids(provider.body)).not.toContain(online);
    }
    for (const bucket of ["upcoming", "past"])
      expect(
        ids((await as(intruders.operator).get(`/operator/jobs?bucket=${bucket}`)).body),
      ).not.toContain(scheduled);
    const history = (await as(intruders.farmer).get("/payments/history").expect(200)).body.data;
    expect(history.total).toBe(0);
    const calendar = (
      await as(intruders.provider)
        .get(`/provider/calendar?from=${bookingDate}&to=${addDays(bookingDate, 6)}`)
        .expect(200)
    ).body.data;
    expect(calendar.assignments).toEqual([]);
    const monitor = (await as(intruders.officer).get("/admin/bookings").expect(200)).body.data;
    expect(ids({ data: monitor })).not.toContain(scheduled);
  });

  it("masks mobile numbers for helpdesk staff in the booking monitor", async () => {
    const { geo } = await bookingContext();
    const helpdesk = await provisionUser("HELPDESK", {
      jurisdiction: { level: "DISTRICT", districtId: geo.district.id },
    });
    const { token } = await signIn(helpdesk.username);
    const view = (await as(token).get(`/admin/bookings/${world.scheduled}`).expect(200)).body.data;
    expect(view.farmer.mobile).toMatch(/^\d{2}X{6}\d{2}$/);
    expect(view.provider.mobile).toMatch(/^\d{2}X{6}\d{2}$/);
    expect(view.crew.operator.mobile).toMatch(/^\d{2}X{6}\d{2}$/);
    expect(view.reservedUnits[0].operator.user.mobile).toMatch(/^\d{2}X{6}\d{2}$/);
    const officer = (await as(world.officer).get(`/admin/bookings/${world.scheduled}`).expect(200))
      .body.data;
    expect(officer.farmer.mobile).toMatch(/^\d{10}$/);
  });
});
