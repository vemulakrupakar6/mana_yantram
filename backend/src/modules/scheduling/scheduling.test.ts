import { randomInt } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Prisma } from "@prisma/client";
import { database } from "../../config/database.js";
import { addDays, istInstant } from "../../common/time/ist.js";
import { isExclusionViolation } from "../../utils/pg-errors.js";
import {
  as,
  cleanupFactories,
  clearLoginLimits,
  provisionUser,
  signIn,
} from "../../../tests/factories.js";
import {
  accept,
  book,
  bookingContext,
  bookingDate as date,
  eventCodes,
  farmerWithPlot,
  key,
  listed,
  mobile,
  type Farmer,
  type Listed,
} from "../../../tests/booking-setup.js";
import { dueReminder, sendReminders } from "./reminders.js";
import { expirePendingFor } from "./reschedule.service.js";

beforeAll(async () => {
  await bookingContext();
});
beforeEach(async () => {
  await clearLoginLimits();
});
afterAll(async () => {
  await cleanupFactories();
});

/** An operator of the provider, allowed on the given machines (the provider's tractor by default). */
async function operatorFor(p: Listed, equipmentIds = [p.equipment.id]) {
  const user = await provisionUser("OPERATOR", { mobile: mobile() });
  const { token } = await signIn(user.username);
  const operator = await database.operator.create({
    data: {
      userId: user.id,
      providerId: p.provider.id,
      fullName: "Venkat " + randomInt(0, 1e6),
      equipment: { create: equipmentIds.map((equipmentId) => ({ equipmentId })) },
    },
  });
  return { user, token, operator };
}

/** A confirmed cash booking (unit reserved). */
async function confirmed(farmer: Farmer, p: Listed, body: Record<string, unknown> = {}) {
  const id = (await book(farmer, p.service, body).expect(201)).body.data.id as string;
  await accept(p, id).expect(200);
  return id;
}
const assign = (p: Listed, id: string, body: Record<string, unknown>) =>
  as(p.token).post(`/provider/bookings/${id}/assign`).set("Idempotency-Key", key()).send(body);
const requestMove = (token: string, path: string, body: Record<string, unknown>) =>
  as(token)
    .post(`${path}/reschedule-requests`)
    .set("Idempotency-Key", key())
    .send({ reason: "Rain expected that day", ...body });
const respond = (token: string, path: string, rid: string, accept: boolean) =>
  as(token)
    .post(`${path}/reschedule-requests/${rid}/respond`)
    .set("Idempotency-Key", key())
    .send({ accept });
const activeRows = (bookingId: string) =>
  database.jobAssignment.findMany({
    where: { bookingId, status: "ACTIVE" },
    orderBy: { startsAt: "asc" },
  });

describe("assigning an operator", () => {
  it("schedules the booking, shows the crew and opens the job to the operator", async () => {
    const farmer = await farmerWithPlot();
    const p = await listed();
    const op = await operatorFor(p);
    const other = await operatorFor(p);
    const id = await confirmed(farmer, p);

    const res = await assign(p, id, { operatorId: op.operator.id }).expect(200);
    expect(res.body.data).toMatchObject({
      status: "SCHEDULED",
      reservedUnits: [{ operator: { id: op.operator.id }, selfOperated: false }],
      crew: { selfOperated: false, operator: { id: op.operator.id } },
    });
    expect(res.body.data.allowedActions).toEqual(["cancel", "reassign", "requestReschedule"]);
    const seen = (await as(farmer.token).get(`/bookings/${id}`).expect(200)).body.data;
    expect(seen.crew.operator).toEqual({
      id: op.operator.id,
      name: op.operator.fullName,
      mobile: op.user.mobile,
    });
    expect(await eventCodes(farmer.user.id, id)).toContain("OPERATOR_ASSIGNED");
    expect(await eventCodes(op.user.id, id)).toEqual(["OPERATOR_ASSIGNED"]);

    // The operator sees the job, with directions and the farmer's number; nobody else does.
    const jobs = (await as(op.token).get("/operator/jobs").expect(200)).body.data;
    expect(jobs.items.map((j: { id: string }) => j.id)).toContain(id);
    const job = (await as(op.token).get(`/operator/jobs/${id}`).expect(200)).body.data;
    expect(job).toMatchObject({
      status: "SCHEDULED",
      date,
      farmer: { mobile: expect.stringMatching(/^\d{10}$/) },
      plot: { location: { lat: 17.385, lng: 78.4867 } },
    });
    expect(job).not.toHaveProperty("price");
    await as(other.token).get(`/operator/jobs/${id}`).expect(404);

    // Handing the job to the provider removes it from the operator's list.
    await assign(p, id, { selfOperated: true }).expect(200);
    await as(op.token).get(`/operator/jobs/${id}`).expect(404);
    const after = (await as(op.token).get("/operator/jobs").expect(200)).body.data;
    expect(after.items.map((j: { id: string }) => j.id)).not.toContain(id);
  });

  it("accepts only an active operator allowed on this machine", async () => {
    const farmer = await farmerWithPlot();
    const p = await listed();
    const stranger = await operatorFor(p, []);
    const id = await confirmed(farmer, p);
    const res = await assign(p, id, { operatorId: stranger.operator.id }).expect(422);
    expect(res.body.errors[0].field).toBe("operatorId");
    await assign(p, id, {}).expect(422);
    const elsewhere = await listed();
    await assign(elsewhere, id, { selfOperated: true }).expect(404);
  });

  it("never puts one operator on two jobs at the same time (API and database)", async () => {
    const p = await listed(2);
    const op = await operatorFor(p);
    const first = await confirmed(await farmerWithPlot(), p);
    const second = await confirmed(await farmerWithPlot(), p);
    await assign(p, first, { operatorId: op.operator.id }).expect(200);

    const options = (
      await as(p.token).get(`/provider/bookings/${second}/assign-options`).expect(200)
    ).body.data;
    expect(options.operators).toEqual([
      { id: op.operator.id, fullName: op.operator.fullName, busy: true },
    ]);
    const busy = await assign(p, second, { operatorId: op.operator.id }).expect(409);
    expect(busy.body.code).toBe("OPERATOR_BUSY");

    // Even a write that skips the service is refused by the exclusion constraint.
    const [row] = await activeRows(second);
    const error = await database.jobAssignment
      .update({ where: { id: row.id }, data: { operatorId: op.operator.id } })
      .catch((e: unknown) => e);
    expect(isExclusionViolation(error, "ex_assignment_operator")).toBe(true);
  });

  it("swaps the unit, refusing one that is not free", async () => {
    const farmer = await farmerWithPlot();
    const p = await listed(3);
    const [u1, u2, u3] = p.equipment.units;
    const id = await confirmed(farmer, p);
    expect((await activeRows(id))[0].equipmentUnitId).toBe(u1.id);
    const [window] = await activeRows(id);
    await database.availabilityBlock.create({
      data: {
        equipmentUnitId: u2.id,
        startsAt: window.startsAt,
        endsAt: window.endsAt,
        reason: "Service",
        createdById: p.user.id,
      },
    });
    const refused = await assign(p, id, { selfOperated: true, unitId: u2.id }).expect(409);
    expect(refused.body.code).toBe("UNIT_NOT_AVAILABLE");

    const res = await assign(p, id, { selfOperated: true, unitId: u3.id }).expect(200);
    expect(res.body.data).toMatchObject({
      status: "SCHEDULED",
      reservedUnits: [{ unit: { id: u3.id }, selfOperated: true, operator: null }],
      crew: { selfOperated: true, operator: null },
    });
    const released = await database.jobAssignment.findMany({
      where: { bookingId: id, status: "RELEASED" },
    });
    expect(released).toMatchObject([{ equipmentUnitId: u1.id, releasedReason: "REASSIGNED" }]);
  });

  it("refuses to deactivate an operator, unit or machine with upcoming work", async () => {
    const farmer = await farmerWithPlot();
    const p = await listed();
    const op = await operatorFor(p);
    const id = await confirmed(farmer, p);
    await assign(p, id, { operatorId: op.operator.id }).expect(200);

    const opRes = await as(p.token)
      .post(`/providers/me/operators/${op.operator.id}/deactivate`)
      .expect(409);
    expect(opRes.body.code).toBe("OPERATOR_HAS_JOBS");
    const unitRes = await as(p.token)
      .patch(`/providers/me/equipment/${p.equipment.id}/units/${p.equipment.units[0].id}`)
      .send({ status: "INACTIVE" })
      .expect(409);
    expect(unitRes.body.code).toBe("UNIT_HAS_BOOKINGS");
    const machineRes = await as(p.token)
      .post(`/providers/me/equipment/${p.equipment.id}/deactivate`)
      .expect(409);
    expect(machineRes.body.code).toBe("EQUIPMENT_HAS_BOOKINGS");

    // Once the job is cancelled nothing holds them.
    await as(farmer.token)
      .post(`/bookings/${id}/cancel`)
      .set("Idempotency-Key", key())
      .send({ reason: "No longer needed" })
      .expect(200);
    await as(p.token).post(`/providers/me/operators/${op.operator.id}/deactivate`).expect(200);
  });
});

describe("the provider calendar", () => {
  it("shows units, reserved work and blocks, at most 31 days at a time", async () => {
    const farmer = await farmerWithPlot();
    const p = await listed();
    const op = await operatorFor(p);
    const id = await confirmed(farmer, p);
    await assign(p, id, { operatorId: op.operator.id }).expect(200);
    const res = await as(p.token)
      .get("/provider/calendar")
      .query({ from: addDays(date, -1), to: addDays(date, 1) })
      .expect(200);
    const cal = res.body.data;
    expect(cal.units).toMatchObject([{ id: p.equipment.units[0].id, unitLabel: "Unit 1" }]);
    expect(cal.assignments).toMatchObject([
      {
        unitId: p.equipment.units[0].id,
        startsAt: istInstant(date, 360).toISOString(),
        operator: { id: op.operator.id },
        booking: { id, status: "SCHEDULED", farmerName: "Ravi Kumar" },
      },
    ]);
    const outside = await as(p.token)
      .get("/provider/calendar")
      .query({ from: addDays(date, 1), to: addDays(date, 2) })
      .expect(200);
    expect(outside.body.data.assignments).toEqual([]);
    await as(p.token)
      .get("/provider/calendar")
      .query({ from: date, to: addDays(date, 31) })
      .expect(422);
    await as(farmer.token).get("/provider/calendar").query({ from: date, to: date }).expect(403);
  });
});

describe("rescheduling", () => {
  it("moves the booking when the other side accepts, keeping a free crew", async () => {
    const farmer = await farmerWithPlot();
    const p = await listed();
    const op = await operatorFor(p);
    const id = await confirmed(farmer, p);
    await assign(p, id, { operatorId: op.operator.id }).expect(200);
    const next = addDays(date, 1);

    const asked = await requestMove(farmer.token, `/bookings/${id}`, {
      date: next,
      slot: "AFTERNOON",
      weather: true,
    }).expect(201);
    const pending = asked.body.data.reschedule.pending;
    expect(pending).toMatchObject({
      requestedBy: "FARMER",
      mine: true,
      from: { date, slot: "MORNING" },
      to: { date: next, slot: "AFTERNOON" },
      weather: true,
    });
    expect(asked.body.data.allowedActions).not.toContain("requestReschedule");
    expect(await eventCodes(p.user.id, id)).toContain("RESCHEDULE_REQUESTED");
    // One at a time, and the requester cannot answer it.
    const again = await requestMove(farmer.token, `/bookings/${id}`, {
      date: next,
      slot: "MORNING",
    }).expect(409);
    expect(again.body.code).toBe("RESCHEDULE_PENDING");
    expect(
      (await respond(farmer.token, `/bookings/${id}`, pending.id, true).expect(409)).body.code,
    ).toBe("RESCHEDULE_OWN_REQUEST");
    const providerSees = (await as(p.token).get(`/provider/bookings/${id}`).expect(200)).body.data;
    expect(providerSees.allowedActions).toContain("respondReschedule");

    const moved = await respond(p.token, `/provider/bookings/${id}`, pending.id, true).expect(200);
    expect(moved.body.data).toMatchObject({
      status: "SCHEDULED",
      request: { date: next, slot: "AFTERNOON" },
      schedule: [{ date: next, startsAt: istInstant(next, 780).toISOString() }],
      crew: { operator: { id: op.operator.id } },
      reschedule: { pending: null, accepted: 1, history: [{ status: "ACCEPTED" }] },
    });
    const rows = await activeRows(id);
    expect(rows).toMatchObject([
      {
        startsAt: istInstant(next, 780),
        endsAt: istInstant(next, 1080),
        operatorId: op.operator.id,
      },
    ]);
    const stored = await database.booking.findUniqueOrThrow({ where: { id } });
    expect(stored).toMatchObject({ weatherWaiver: true, slotStartsAt: istInstant(next, 780) });
    expect(await eventCodes(farmer.user.id, id)).toContain("RESCHEDULE_ACCEPTED");
    expect(await eventCodes(op.user.id, id)).toContain("RESCHEDULE_ACCEPTED");
  });

  it("releases an operator who is busy at the new time and asks for a new assignment", async () => {
    const p = await listed(2);
    const op = await operatorFor(p);
    const next = addDays(date, 1);
    const moving = await confirmed(await farmerWithPlot(), p);
    const blocking = await confirmed(await farmerWithPlot(), p, { date: next });
    await assign(p, moving, { operatorId: op.operator.id }).expect(200);
    await assign(p, blocking, { operatorId: op.operator.id }).expect(200);

    const asked = await requestMove(p.token, `/provider/bookings/${moving}`, {
      date: next,
      slot: "MORNING",
    }).expect(201);
    const farmerId = (
      await database.booking.findUniqueOrThrow({
        where: { id: moving },
        select: { farmer: { select: { userId: true, user: { select: { username: true } } } } },
      })
    ).farmer;
    const { token } = await signIn(farmerId.user.username);
    const res = await respond(
      token,
      `/bookings/${moving}`,
      asked.body.data.reschedule.pending.id,
      true,
    ).expect(200);
    expect(res.body.data).toMatchObject({
      status: "CONFIRMED",
      crew: null,
      request: { date: next },
    });
    expect(res.body.data.allowedActions).toContain("cancel");
    const rows = await activeRows(moving);
    expect(rows).toMatchObject([{ operatorId: null, selfOperated: false }]);
  });

  it("declines, refuses impossible dates and stops at the limit", async () => {
    const farmer = await farmerWithPlot();
    const p = await listed();
    const id = await confirmed(farmer, p);
    const next = addDays(date, 1);
    // Not a different time, and not inside the minimum lead time.
    await requestMove(p.token, `/provider/bookings/${id}`, { date, slot: "MORNING" }).expect(422);
    const tooSoon = await requestMove(p.token, `/provider/bookings/${id}`, {
      date: addDays(date, -3),
      slot: "MORNING",
    });
    expect([409, 422]).toContain(tooSoon.status);

    const asked = await requestMove(p.token, `/provider/bookings/${id}`, {
      date: next,
      slot: "MORNING",
    }).expect(201);
    const declined = await respond(
      farmer.token,
      `/bookings/${id}`,
      asked.body.data.reschedule.pending.id,
      false,
    ).expect(200);
    expect(declined.body.data).toMatchObject({
      request: { date },
      reschedule: { pending: null, accepted: 0, history: [{ status: "DECLINED" }] },
    });
    expect(await eventCodes(p.user.id, id)).toContain("RESCHEDULE_DECLINED");

    // The limit comes from the booking's snapshot.
    const row = await database.booking.findUniqueOrThrow({ where: { id } });
    const snap = row.priceSnapshot as { settings: Record<string, unknown> };
    await database.booking.update({
      where: { id },
      data: {
        priceSnapshot: {
          ...snap,
          settings: { ...snap.settings, maxReschedules: 0 },
        } as Prisma.InputJsonObject,
      },
    });
    const limited = await requestMove(farmer.token, `/bookings/${id}`, {
      date: next,
      slot: "MORNING",
    }).expect(409);
    expect(limited.body.code).toBe("RESCHEDULE_LIMIT");
  });

  it("expires an unanswered request and withdraws one when the booking is cancelled", async () => {
    const farmer = await farmerWithPlot();
    const p = await listed();
    const id = await confirmed(farmer, p);
    const next = addDays(date, 1);
    const asked = await requestMove(farmer.token, `/bookings/${id}`, {
      date: next,
      slot: "MORNING",
    }).expect(201);
    const rid = asked.body.data.reschedule.pending.id as string;
    await database.bookingReschedule.update({
      where: { id: rid },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect(await expirePendingFor(id)).toBe(1);
    expect(await eventCodes(farmer.user.id, id)).toContain("RESCHEDULE_EXPIRED");
    const late = await respond(p.token, `/provider/bookings/${id}`, rid, true).expect(409);
    expect(late.body.code).toBe("RESCHEDULE_EXPIRED");

    const second = await requestMove(farmer.token, `/bookings/${id}`, {
      date: next,
      slot: "MORNING",
    }).expect(201);
    await as(farmer.token)
      .post(`/bookings/${id}/cancel`)
      .set("Idempotency-Key", key())
      .send({ reason: "Sold the crop" })
      .expect(200);
    const withdrawn = await database.bookingReschedule.findUniqueOrThrow({
      where: { id: second.body.data.reschedule.pending.id },
    });
    expect(withdrawn.status).toBe("WITHDRAWN");
  });
});

describe("reminders", () => {
  it("are due the evening before and early on the day", () => {
    const start = istInstant(date, 360);
    expect(dueReminder(date, start, istInstant(addDays(date, -1), 1079))).toBeNull();
    expect(dueReminder(date, start, istInstant(addDays(date, -1), 1080))).toBe("DAY_BEFORE");
    // Work at 06:00 gets its day-of reminder an hour earlier.
    expect(dueReminder(date, start, istInstant(date, 299))).toBe("DAY_BEFORE");
    expect(dueReminder(date, start, istInstant(date, 300))).toBe("DAY_OF");
    const afternoon = istInstant(date, 780);
    expect(dueReminder(date, afternoon, istInstant(date, 360))).toBe("DAY_OF");
    expect(dueReminder(date, afternoon, afternoon)).toBeNull();
  });

  it("reach the farmer and the crew once each, however often the task runs", async () => {
    const farmer = await farmerWithPlot();
    const p = await listed();
    const op = await operatorFor(p);
    const id = await confirmed(farmer, p);
    const reminders = async (userId: string) =>
      (await eventCodes(userId, id)).filter((c) => c.startsWith("REMINDER_"));

    const evening = istInstant(addDays(date, -1), 18 * 60 + 5);
    await sendReminders(evening);
    await sendReminders(new Date(evening.getTime() + 60_000));
    expect(await reminders(farmer.user.id)).toEqual(["REMINDER_DAY_BEFORE"]);
    // Not yet assigned: the provider gets the crew reminder.
    expect(await reminders(p.user.id)).toEqual(["REMINDER_DAY_BEFORE"]);

    await assign(p, id, { operatorId: op.operator.id }).expect(200);
    const morning = istInstant(date, 5 * 60 + 10);
    await Promise.all([sendReminders(morning), sendReminders(morning)]);
    await sendReminders(new Date(morning.getTime() + 5 * 60_000));
    expect(await reminders(farmer.user.id)).toEqual(["REMINDER_DAY_BEFORE", "REMINDER_DAY_OF"]);
    expect(await reminders(op.user.id)).toEqual(["REMINDER_DAY_OF"]);
    expect(await reminders(p.user.id)).toEqual(["REMINDER_DAY_BEFORE"]);
  });
});
