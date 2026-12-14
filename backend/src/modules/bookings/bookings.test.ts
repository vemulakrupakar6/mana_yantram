import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { database } from "../../config/database.js";
import { istInstant } from "../../common/time/ist.js";
import { as, cleanupFactories, clearLoginLimits } from "../../../tests/factories.js";
import {
  accept,
  book,
  bookingContext,
  bookingDate as date,
  farmerWithPlot,
  key,
  listed,
  notifications,
} from "../../../tests/booking-setup.js";
import { cancelUnpaidAdvances, expireRequests } from "./booking-actions.js";

beforeAll(async () => {
  await bookingContext();
});
beforeEach(async () => {
  await clearLoginLimits();
  await database.appSetting.deleteMany({ where: { key: "booking" } });
});
afterAll(async () => {
  await cleanupFactories();
});

describe("creating a booking", () => {
  it("prices it on the server, numbers it and notifies the provider", async () => {
    const farmer = await farmerWithPlot();
    const p = await listed();
    const res = await book(farmer, p.service, { instructions: "Gate on the east side" }).expect(
      201,
    );
    const b = res.body.data;
    expect(b).toMatchObject({
      status: "REQUESTED",
      paymentStatus: "NOT_DUE",
      paymentMode: "CASH_ON_COMPLETION",
      request: { areaAcres: 2.5, date, slot: "MORNING", instructions: "Gate on the east side" },
      price: { totalPaise: 250_000, advancePaise: 0 },
      provider: { id: p.provider.id, mobile: null },
      cancellationTerms: null,
      allowedActions: ["cancel"],
      timeline: [{ action: "create", toStatus: "REQUESTED", actorRole: "FARMER" }],
    });
    expect(b.bookingNo).toMatch(new RegExp(`^MY-T001-\\d{6}-\\d{5}$`));
    // The reservation is the whole slot window (implementation plan, scheduling rules), not just the work time.
    expect(b.schedule).toEqual([
      {
        date,
        startsAt: istInstant(date, 360).toISOString(),
        endsAt: istInstant(date, 780).toISOString(),
      },
    ]);
    expect(await notifications(p.user.id, b.id)).toEqual([{ eventCode: "BOOKING_REQUESTED" }]);
    const stats = await database.providerBookingStats.findUnique({
      where: { providerId: p.provider.id },
    });
    expect(stats).toMatchObject({ requested: 1, accepted: 0 });

    // The provider sees the request without the farmer's mobile or the plot pin.
    const seen = (await as(p.token).get(`/provider/bookings/${b.id}`).expect(200)).body.data;
    expect(seen).toMatchObject({
      status: "REQUESTED",
      farmer: { name: "Ravi Kumar", mobile: null },
      plot: { surveyNo: "12/A", location: null },
      allowedActions: ["accept", "reject"],
      adjustmentLimitPaise: 25_000, // 10% of the ₹2,500 base
    });
    expect(JSON.stringify(seen)).not.toMatch(/17\.385|78\.4867/);
    const list = (await as(p.token).get("/provider/bookings?bucket=requests").expect(200)).body
      .data;
    expect(list.items.map((i: { id: string }) => i.id)).toEqual([b.id]);
  });

  it("replays an idempotent create and refuses a second open request for the same work", async () => {
    const farmer = await farmerWithPlot();
    const p = await listed();
    const k = key();
    const first = await book(farmer, p.service, {}, k).expect(201);
    const replay = await book(farmer, p.service, {}, k).expect(201);
    expect(replay.headers["idempotent-replayed"]).toBe("true");
    expect(replay.body.data.id).toBe(first.body.data.id);
    const other = await listed();
    const dup = await book(farmer, other.service).expect(409);
    expect(dup.body.code).toBe("DUPLICATE_REQUEST");
    expect(await database.booking.count({ where: { plot: { id: farmer.plotId } } })).toBe(1);
  });

  it("refuses an unavailable slot, a disabled payment mode and another farmer's plot", async () => {
    const farmer = await farmerWithPlot();
    const other = await farmerWithPlot();
    const p = await listed();
    await database.providerWorkingHours.deleteMany({ where: { providerId: p.provider.id } });
    const closed = await book(farmer, p.service).expect(409);
    expect(JSON.stringify(closed.body)).toContain("SLOT_UNAVAILABLE");
    const q = await listed();
    await book(farmer, q.service, { plotId: other.plotId }).expect(422);
    await database.appSetting.create({
      data: { key: "booking", value: { enabledPaymentModes: ["CASH_ON_COMPLETION"] } },
    });
    await book(farmer, q.service, { paymentMode: "ONLINE_ADVANCE" }).expect(422);
    await book(farmer, q.service).set("Idempotency-Key", "").expect(422);
  });
});

describe("accepting and rejecting", () => {
  it("accepts a cash booking: CONFIRMED, a unit reserved, contacts revealed", async () => {
    const farmer = await farmerWithPlot();
    const p = await listed(2);
    const id = (await book(farmer, p.service).expect(201)).body.data.id;
    const res = await accept(p, id, { unitId: p.equipment.units[1].id }).expect(200);
    expect(res.body.data).toMatchObject({
      status: "CONFIRMED",
      farmer: { mobile: expect.stringMatching(/^\d{10}$/) },
      plot: { location: { lat: 17.385, lng: 78.4867 } },
      reservedUnits: [
        { unit: { id: p.equipment.units[1].id }, operator: null, selfOperated: false },
      ],
      allowedActions: ["cancel", "assign", "requestReschedule"],
      crew: null,
      reschedule: { pending: null, accepted: 0, max: 2, history: [] },
    });
    const farmerView = (await as(farmer.token).get(`/bookings/${id}`).expect(200)).body.data;
    expect(farmerView.provider.mobile).toBe(p.provider.mobile);
    expect(await notifications(farmer.user.id, id)).toEqual([{ eventCode: "BOOKING_CONFIRMED" }]);
    // A unit already reserved cannot be blocked for that period.
    const blocked = await as(p.token)
      .post(`/providers/me/units/${p.equipment.units[1].id}/blocks`)
      .send({
        startsAt: istInstant(date, 420).toISOString(),
        endsAt: istInstant(date, 600).toISOString(),
        reason: "Servicing",
      })
      .expect(409);
    expect(JSON.stringify(blocked.body)).toContain("BLOCK_CONFLICTS_BOOKING");
  });

  it("accepts an online booking with a price adjustment within the tolerance", async () => {
    const farmer = await farmerWithPlot();
    const p = await listed();
    const id = (await book(farmer, p.service, { paymentMode: "ONLINE_ADVANCE" }).expect(201)).body
      .data.id;
    // 10% of the ₹2,500 base is ₹250.
    await accept(p, id, { adjustmentPaise: 25_001 }).expect(422);
    await accept(p, id, { chemicalPaise: 5_000 }).expect(422);
    const res = await accept(p, id, { adjustmentPaise: 25_000 }).expect(200);
    expect(res.body.data).toMatchObject({
      status: "AWAITING_ADVANCE",
      paymentStatus: "ADVANCE_DUE",
      price: { totalPaise: 275_000, advancePaise: 82_500 },
      farmer: { mobile: null },
      plot: { location: null },
    });
    expect(new Date(res.body.data.deadlines.payBy).getTime()).toBeGreaterThan(Date.now());
    expect(await notifications(farmer.user.id, id)).toEqual([
      { eventCode: "BOOKING_ACCEPTED_PAY_ADVANCE" },
    ]);
  });

  it("rejects with a listed reason and offers alternatives without that provider", async () => {
    const farmer = await farmerWithPlot();
    const p = await listed();
    const alt = await listed();
    const id = (await book(farmer, p.service).expect(201)).body.data.id;
    await as(farmer.token).get(`/bookings/${id}/alternatives`).expect(409);
    const reject = (body: object) => as(p.token).post(`/provider/bookings/${id}/reject`).send(body);
    await reject({ reasonCode: "OTHER" }).expect(422);
    await reject({ reasonCode: "NOPE" }).expect(422);
    const res = await reject({ reasonCode: "BUSY_ON_DATE" }).expect(200);
    expect(res.body.data).toMatchObject({
      status: "REJECTED",
      rejection: { reason: { code: "BUSY_ON_DATE" } },
      allowedActions: [],
    });
    const farmerView = (await as(farmer.token).get(`/bookings/${id}`).expect(200)).body.data;
    expect(farmerView.allowedActions).toEqual(["findAlternatives"]);
    const found = (await as(farmer.token).get(`/bookings/${id}/alternatives`).expect(200)).body
      .data;
    const ids = found.items.map((i: { equipmentServiceId: string }) => i.equipmentServiceId);
    expect(ids).toContain(alt.service.id);
    expect(ids).not.toContain(p.service.id);
    expect(found.dateUnavailable).toBe(false);
    await accept(p, id).expect(409);
  });

  it("hides other people's bookings behind 404", async () => {
    const farmer = await farmerWithPlot();
    const stranger = await farmerWithPlot();
    const p = await listed();
    const q = await listed();
    const id = (await book(farmer, p.service).expect(201)).body.data.id;
    await as(stranger.token).get(`/bookings/${id}`).expect(404);
    await as(stranger.token)
      .post(`/bookings/${id}/cancel`)
      .set("Idempotency-Key", key())
      .send({ reason: "Not mine" })
      .expect(404);
    await as(q.token).get(`/provider/bookings/${id}`).expect(404);
    await accept(q, id).expect(404);
    await as(p.token).get(`/bookings/${id}`).expect(403);
    await as(farmer.token).get(`/provider/bookings/${id}`).expect(403);
  });
});

describe("cancelling", () => {
  it("lets the farmer cancel a request and the provider cancel a confirmed booking", async () => {
    const farmer = await farmerWithPlot();
    const p = await listed();
    const first = (await book(farmer, p.service).expect(201)).body.data.id;
    const cancel = (token: string, path: string, body: object) =>
      as(token).post(path).set("Idempotency-Key", key()).send(body);
    const res = await cancel(farmer.token, `/bookings/${first}/cancel`, {
      reason: "Plans changed",
    }).expect(200);
    expect(res.body.data).toMatchObject({
      status: "CANCELLED",
      cancellation: { byRole: "FARMER", reason: "Plans changed" },
      allowedActions: [],
    });
    await cancel(farmer.token, `/bookings/${first}/cancel`, { reason: "Again" }).expect(409);
    expect(await notifications(p.user.id, first)).toEqual(
      expect.arrayContaining([{ eventCode: "BOOKING_CANCELLED" }]),
    );

    const second = (await book(farmer, p.service).expect(201)).body.data.id;
    await accept(p, second).expect(200);
    await cancel(p.token, `/provider/bookings/${second}/cancel`, {
      reason: "Tractor broke down",
    }).expect(200);
    const assignments = await database.jobAssignment.findMany({ where: { bookingId: second } });
    expect(assignments.map((a) => a.status)).toEqual(["RELEASED"]);
    const stats = await database.providerBookingStats.findUniqueOrThrow({
      where: { providerId: p.provider.id },
    });
    expect(stats).toMatchObject({ requested: 2, accepted: 1, cancelledByProvider: 1 });
    // The released unit can be reserved again.
    const third = (await book(farmer, p.service).expect(201)).body.data.id;
    await accept(p, third).expect(200);
  });
});

describe("deadlines", () => {
  it("expires a lapsed request on read, with the scheduler stopped", async () => {
    const farmer = await farmerWithPlot();
    const p = await listed();
    const id = (await book(farmer, p.service).expect(201)).body.data.id;
    await database.booking.update({
      where: { id },
      data: { acceptDeadline: new Date(Date.now() - 1000) },
    });
    const seen = (await as(farmer.token).get(`/bookings/${id}`).expect(200)).body.data;
    expect(seen.status).toBe("EXPIRED");
    expect(seen.allowedActions).toEqual(["findAlternatives"]);
    await accept(p, id).expect(409);
    expect(await notifications(p.user.id, id)).toEqual(
      expect.arrayContaining([{ eventCode: "BOOKING_EXPIRED" }]),
    );
  });

  it("lazily expires before an accept, even when accept arrives first", async () => {
    const farmer = await farmerWithPlot();
    const p = await listed();
    const id = (await book(farmer, p.service).expect(201)).body.data.id;
    await database.booking.update({
      where: { id },
      data: { acceptDeadline: new Date(Date.now() - 1000) },
    });
    const [res] = await Promise.all([accept(p, id), expireRequests()]);
    expect(res.status).toBe(409);
    const row = await database.booking.findUniqueOrThrow({ where: { id } });
    expect(row.status).toBe("EXPIRED");
    expect(await database.jobAssignment.count({ where: { bookingId: id } })).toBe(0);
    expect(await database.bookingEvent.count({ where: { bookingId: id, action: "expire" } })).toBe(
      1,
    );
  });

  it("sweeps lapsed requests and unpaid advances", async () => {
    const farmer = await farmerWithPlot();
    const p = await listed();
    const q = await listed();
    const request = (await book(farmer, p.service).expect(201)).body.data.id;
    await database.booking.update({
      where: { id: request },
      data: { acceptDeadline: new Date(Date.now() - 1000) },
    });
    const other = await farmerWithPlot();
    const unpaid = (await book(other, q.service, { paymentMode: "ONLINE_ADVANCE" }).expect(201))
      .body.data.id;
    await accept(q, unpaid).expect(200);
    await database.booking.update({
      where: { id: unpaid },
      data: { paymentDeadline: new Date(Date.now() - 1000) },
    });
    // Other test files share the database and their sweeps may settle these first, so the
    // assertions are on the end state rather than on how many rows this sweep changed.
    await expireRequests();
    await cancelUnpaidAdvances();
    expect((await database.booking.findUniqueOrThrow({ where: { id: request } })).status).toBe(
      "EXPIRED",
    );
    const cancelled = await database.booking.findUniqueOrThrow({ where: { id: unpaid } });
    expect(cancelled).toMatchObject({ status: "CANCELLED", cancelledByRole: "SYSTEM" });
    expect(
      (await database.jobAssignment.findMany({ where: { bookingId: unpaid } })).map(
        (a) => a.status,
      ),
    ).toEqual(["RELEASED"]);
    for (const userId of [other.user.id, q.user.id])
      expect(await notifications(userId, unpaid)).toEqual(
        expect.arrayContaining([{ eventCode: "PAYMENT_TIMEOUT_CANCELLED" }]),
      );
    // Settling again changes nothing.
    await expireRequests();
    expect(
      await database.bookingEvent.count({ where: { bookingId: request, action: "expire" } }),
    ).toBe(1);
  });
});

describe("concurrency", () => {
  it("lets exactly one of many simultaneous accepts of the same request through", async () => {
    const farmer = await farmerWithPlot();
    const p = await listed(3);
    const id = (await book(farmer, p.service).expect(201)).body.data.id;
    const results = await Promise.all(Array.from({ length: 6 }, () => accept(p, id)));
    const statuses = results.map((r) => r.status).sort();
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(5);
    expect(await database.jobAssignment.count({ where: { bookingId: id, status: "ACTIVE" } })).toBe(
      1,
    );
    expect(
      (
        await database.providerBookingStats.findUniqueOrThrow({
          where: { providerId: p.provider.id },
        })
      ).accepted,
    ).toBe(1);
  });

  it("never reserves one unit for two overlapping bookings", async () => {
    const p = await listed(1);
    const farmers = await Promise.all([farmerWithPlot(), farmerWithPlot(), farmerWithPlot()]);
    const ids: string[] = [];
    for (const f of farmers) ids.push((await book(f, p.service).expect(201)).body.data.id);
    const results = await Promise.all(ids.map((id) => accept(p, id)));
    const ok = results.filter((r) => r.status === 200);
    expect(ok).toHaveLength(1);
    for (const r of results.filter((x) => x.status !== 200)) {
      expect(r.status).toBe(409);
      expect(JSON.stringify(r.body)).toContain("UNIT_NOT_AVAILABLE");
    }
    expect(
      await database.jobAssignment.count({
        where: { equipmentUnitId: p.equipment.units[0].id, status: "ACTIVE" },
      }),
    ).toBe(1);
  });

  it("creates one booking for simultaneous requests on the same plot and work", async () => {
    const farmer = await farmerWithPlot();
    const services = await Promise.all([listed(), listed(), listed()]);
    const results = await Promise.all(services.map((s) => book(farmer, s.service)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(2);
    expect(await database.booking.count({ where: { plotId: farmer.plotId } })).toBe(1);
  });
});
