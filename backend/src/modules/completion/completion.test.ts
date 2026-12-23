import { randomInt } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Prisma } from "@prisma/client";
import { database } from "../../config/database.js";
import { addDays, istDateKey } from "../../common/time/ist.js";
import {
  as,
  cleanupFactories,
  clearLoginLimits,
  provisionOfficer,
  provisionUser,
  signIn,
} from "../../../tests/factories.js";
import {
  accept,
  book,
  bookingContext,
  closeBody,
  eventCodes,
  farmerWithPlot,
  jobCode,
  key,
  listed,
  mobile,
  type Farmer,
  type Listed,
} from "../../../tests/booking-setup.js";
import { fakeGateway } from "../payments/gateway.js";
import { pollRefunds } from "../payments/payments.service.js";
import { autoComplete } from "./completion.service.js";

/** 2.5 acres booked at ₹1,000 per acre; up to 20% more (3 acres) may be recorded. */
const today = istDateKey(new Date());
const ADVANCE = 75_000;

beforeAll(async () => {
  await bookingContext();
});
beforeEach(async () => {
  await clearLoginLimits();
});
afterAll(async () => {
  await cleanupFactories();
});

const post = (token: string, path: string, body: Record<string, unknown> = {}) =>
  as(token).post(path).set("Idempotency-Key", key()).send(body);
const bookingRow = (id: string) => database.booking.findUniqueOrThrow({ where: { id } });
const farmerView = async (f: Farmer, id: string) =>
  (await as(f.token).get(`/bookings/${id}`).expect(200)).body.data;
const providerView = async (p: Listed, id: string) =>
  (await as(p.token).get(`/provider/bookings/${id}`).expect(200)).body.data;
/** Moves the booked day to today, so the job may be started. */
const bookedToday = (id: string) =>
  database.booking.update({
    where: { id },
    data: { preferredDate: new Date(today + "T00:00:00Z") },
  });

async function operatorFor(p: Listed) {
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

/** A booking scheduled for today, driven by the provider (or the given operator). */
async function scheduled(
  mode: "CASH_ON_COMPLETION" | "ONLINE_ADVANCE" = "CASH_ON_COMPLETION",
  crew: { operatorId?: string } = {},
) {
  const farmer = await farmerWithPlot();
  const p = await listed();
  const id = (await book(farmer, p.service, { paymentMode: mode }).expect(201)).body.data
    .id as string;
  await accept(p, id).expect(200);
  if (mode === "ONLINE_ADVANCE") {
    const order = (
      await post(farmer.token, "/payments/orders", { bookingId: id, purpose: "ADVANCE" }).expect(
        201,
      )
    ).body.data;
    const paid = fakeGateway().pay(order.gatewayOrderId);
    await as(farmer.token)
      .post(`/payments/orders/${order.orderId}/verify`)
      .send({ razorpayPaymentId: paid.paymentId, razorpaySignature: paid.signature })
      .expect(200);
  }
  await post(
    p.token,
    `/provider/bookings/${id}/assign`,
    crew.operatorId ? { operatorId: crew.operatorId } : { selfOperated: true },
  ).expect(200);
  return { farmer, p, id };
}
/** Scheduled today, started and the work submitted by the provider, with the farmer's codes. */
async function submitted(mode: Parameters<typeof scheduled>[0], acres: number) {
  const ctx = await scheduled(mode);
  await bookedToday(ctx.id);
  await post(ctx.p.token, `/provider/bookings/${ctx.id}/start`, {
    otp: await jobCode(ctx.farmer, ctx.id, "START"),
  }).expect(200);
  await post(
    ctx.p.token,
    `/provider/bookings/${ctx.id}/submit-work`,
    await closeBody(ctx.p.token, await jobCode(ctx.farmer, ctx.id, "COMPLETE"), {
      actualAreaAcres: acres,
    }),
  ).expect(200);
  return ctx;
}

describe("running the job", () => {
  it("starts on the booked day only, records the work within the limit and bills it", async () => {
    const { farmer, p, id } = await scheduled();
    const early = await providerView(p, id);
    expect(early.allowedActions).not.toContain("start");
    expect(early.completion).toMatchObject({
      startableFrom: expect.any(String),
      limits: { basis: "ACRE", booked: 2.5, max: 3 },
      actual: null,
      balancePaise: null,
    });
    const tooEarly = await post(p.token, `/provider/bookings/${id}/start`, {
      otp: "123456",
    }).expect(409);
    expect(tooEarly.body.code).toBe("TOO_EARLY_TO_START");

    await bookedToday(id);
    expect((await providerView(p, id)).allowedActions).toContain("start");
    // The provider working the job needs the farmer's start code too.
    await post(p.token, `/provider/bookings/${id}/start`).expect(422);
    const started = await post(p.token, `/provider/bookings/${id}/start`, {
      otp: await jobCode(farmer, id, "START"),
    }).expect(200);
    expect(started.body.data).toMatchObject({ status: "IN_PROGRESS" });
    expect(started.body.data.allowedActions).toEqual(["submitWork"]);
    expect(started.body.data.completion.proof).toEqual({ photosMin: 1, photosMax: 5 });
    // Starting twice is refused.
    await post(p.token, `/provider/bookings/${id}/start`, { otp: "123456" }).expect(409);

    const code = await jobCode(farmer, id, "COMPLETE");
    const submit = async (extra: object, status: number) =>
      post(
        p.token,
        `/provider/bookings/${id}/submit-work`,
        await closeBody(p.token, code, extra),
      ).expect(status);
    const over = await submit({ actualAreaAcres: 3.5 }, 422);
    expect(over.body.errors[0].field).toBe("actualAreaAcres");
    await submit({ actualAreaAcres: undefined, actualHours: 2 }, 422);
    await submit({ actualHours: 2 }, 422);
    // Without the photos and the code the work is not accepted.
    await post(p.token, `/provider/bookings/${id}/submit-work`, { actualAreaAcres: 3 }).expect(422);

    const done = await submit({ actualAreaAcres: 3, remarks: "Extra corner ploughed" }, 200);
    expect(done.body.data).toMatchObject({
      status: "WORK_SUBMITTED",
      completion: {
        actual: { basis: "ACRE", value: 3 },
        remarks: "Extra corner ploughed",
        finalAmountPaise: 300_000,
        balancePaise: 300_000,
        finalPrice: { totalPaise: 300_000 },
      },
    });
    expect(done.body.data.completion.photos.before).toHaveLength(1);
    expect(done.body.data.completion.photos.after).toHaveLength(1);
    const seen = await farmerView(farmer, id);
    expect(seen.allowedActions).toEqual(["confirm", "dispute"]);
    expect(await eventCodes(farmer.user.id, id)).toEqual(
      expect.arrayContaining(["JOB_STARTED", "WORK_SUBMITTED"]),
    );
    // Another provider cannot touch it.
    const stranger = await listed();
    await post(stranger.token, `/provider/bookings/${id}/start`, { otp: "123456" }).expect(404);
  });

  it("lets the assigned operator start and submit from the portal, with the farmer's codes", async () => {
    const farmer = await farmerWithPlot();
    const p = await listed();
    const op = await operatorFor(p);
    const other = await operatorFor(p);
    const id = (await book(farmer, p.service).expect(201)).body.data.id as string;
    await accept(p, id).expect(200);
    await post(p.token, `/provider/bookings/${id}/assign`, { operatorId: op.operator.id }).expect(
      200,
    );
    await bookedToday(id);
    const job = (await as(op.token).get(`/operator/jobs/${id}`).expect(200)).body.data;
    expect(job.allowedActions).toEqual(["start"]);
    expect(job.completion.limits).toEqual({ basis: "ACRE", booked: 2.5, max: 3 });
    expect(job.completion.proof).toEqual({ photosMin: 1, photosMax: 5 });
    await post(other.token, `/operator/jobs/${id}/start`, { otp: "123456" }).expect(404);

    const startCode = await jobCode(farmer, id, "START");
    const started = await post(op.token, `/operator/jobs/${id}/start`, { otp: startCode }).expect(
      200,
    );
    expect(started.body.data).toMatchObject({ status: "IN_PROGRESS" });
    const sent = await post(
      op.token,
      `/operator/jobs/${id}/submit-work`,
      await closeBody(op.token, await jobCode(farmer, id, "COMPLETE")),
    ).expect(200);
    expect(sent.body.data).toMatchObject({
      status: "WORK_SUBMITTED",
      completion: { actual: { basis: "ACRE", value: 2.5 } },
      allowedActions: [],
    });
    expect(sent.body.data.completion.photos.before).toHaveLength(1);
    expect(sent.body.data.completion.photos.after).toHaveLength(1);
    expect(sent.body.data).not.toHaveProperty("price");
    expect(await eventCodes(p.user.id, id)).toEqual(
      expect.arrayContaining(["JOB_STARTED", "WORK_SUBMITTED"]),
    );
  });
});

describe("settling a cash booking", () => {
  it("completes, takes the cash, has the farmer confirm it and closes", async () => {
    const { farmer, p, id } = await submitted("CASH_ON_COMPLETION", 3);
    const confirmed = await post(farmer.token, `/bookings/${id}/confirm-completion`).expect(200);
    expect(confirmed.body.data).toMatchObject({
      status: "COMPLETED",
      paymentStatus: "BALANCE_DUE",
      completion: { balancePaise: 300_000, cash: { allowed: true } },
    });
    expect(confirmed.body.data.allowedActions).toEqual(["payBalance"]);
    expect((await providerView(p, id)).allowedActions).toEqual(["recordCash"]);
    expect(await database.jobAssignment.count({ where: { bookingId: id, status: "ACTIVE" } })).toBe(
      0,
    );

    const wrong = await post(p.token, `/provider/bookings/${id}/cash-received`, {
      amountPaise: 250_000,
    }).expect(422);
    expect(wrong.body.errors[0].field).toBe("amountPaise");
    const recorded = await post(p.token, `/provider/bookings/${id}/cash-received`, {
      amountPaise: 300_000,
    }).expect(200);
    expect(recorded.body.data).toMatchObject({
      status: "COMPLETED",
      paymentStatus: "CASH_RECORDED",
      completion: { balancePaise: 0, cash: { collectedPaise: 300_000 } },
    });
    expect((await farmerView(farmer, id)).allowedActions).toEqual(["confirmCash", "disputeCash"]);
    // Only once.
    await post(p.token, `/provider/bookings/${id}/cash-received`, { amountPaise: 300_000 }).expect(
      409,
    );

    const closed = await post(farmer.token, `/bookings/${id}/confirm-cash`).expect(200);
    expect(closed.body.data).toMatchObject({
      status: "CLOSED",
      paymentStatus: "PAID",
      allowedActions: [],
    });
    expect(await bookingRow(id)).toMatchObject({
      closedAt: expect.any(Date),
      cashConfirmedAt: expect.any(Date),
    });
    expect(await eventCodes(farmer.user.id, id)).toEqual(
      expect.arrayContaining(["BALANCE_DUE", "CASH_RECORDED"]),
    );
    expect(await eventCodes(p.user.id, id)).toEqual(
      expect.arrayContaining(["BOOKING_COMPLETED", "CASH_CONFIRMED"]),
    );
    const events = await database.bookingEvent.findMany({
      where: { bookingId: id },
      orderBy: { createdAt: "asc" },
      select: { action: true },
    });
    expect(events.map((e) => e.action).slice(-5)).toEqual([
      "submitWork",
      "confirm",
      "cashRecorded",
      "cashConfirmed",
      "close",
    ]);

    // The farmer's payment history and the provider's earnings show the cash.
    const history = (await as(farmer.token).get("/payments/history").expect(200)).body.data;
    expect(history.items).toEqual([
      expect.objectContaining({
        kind: "CASH",
        amountPaise: 300_000,
        state: "CONFIRMED",
        booking: { id, bookingNo: closed.body.data.bookingNo },
      }),
    ]);
    expect(history.totals).toEqual({
      paidOnlinePaise: 0,
      refundedPaise: 0,
      refundPendingPaise: 0,
      cashPaise: 300_000,
    });
    const range = `from=${addDays(today, -1)}&to=${addDays(today, 1)}`;
    const earnings = (await as(p.token).get(`/provider/earnings?${range}`).expect(200)).body.data;
    expect(earnings.items).toEqual([
      expect.objectContaining({
        id,
        billedPaise: 300_000,
        platformFeePaise: 0,
        netPaise: 300_000,
        cashPaise: 300_000,
        onlinePaise: 0,
        outstandingPaise: 0,
      }),
    ]);
    expect(earnings.totals).toMatchObject({ jobs: 1, billedPaise: 300_000, cashPaise: 300_000 });
    await as(farmer.token).get(`/provider/earnings?${range}`).expect(403);
    await as(p.token).get("/payments/history").expect(403);
  });

  it("parks the booking when the farmer says the cash was not paid", async () => {
    const { farmer, p, id } = await submitted("CASH_ON_COMPLETION", 2.5);
    await post(farmer.token, `/bookings/${id}/confirm-completion`).expect(200);
    // No cash is recorded yet: nothing to dispute.
    await post(farmer.token, `/bookings/${id}/dispute-cash`, {
      reason: "I have not paid anything yet",
    }).expect(409);
    await post(p.token, `/provider/bookings/${id}/cash-received`, {
      amountPaise: 250_000,
    }).expect(200);
    await post(farmer.token, `/bookings/${id}/dispute-cash`, { reason: "short" }).expect(422);
    const res = await post(farmer.token, `/bookings/${id}/dispute-cash`, {
      reason: "I did not hand over any cash",
    }).expect(200);
    expect(res.body.data).toMatchObject({
      status: "DISPUTED",
      paymentStatus: "CASH_RECORDED",
      allowedActions: [],
      completion: { disputeReason: "I did not hand over any cash" },
    });
    await post(farmer.token, `/bookings/${id}/confirm-cash`).expect(409);
    expect(await eventCodes(p.user.id, id)).toContain("DISPUTE_RAISED");
  });

  it("refuses cash when the booking's rules want the balance online", async () => {
    const { farmer, p, id } = await submitted("ONLINE_ADVANCE", 2.5);
    const row = await bookingRow(id);
    const snap = row.priceSnapshot as { settings: Record<string, unknown> };
    await database.booking.update({
      where: { id },
      data: {
        priceSnapshot: {
          ...snap,
          settings: { ...snap.settings, allowCashBalance: false },
        } as Prisma.InputJsonObject,
      },
    });
    await post(farmer.token, `/bookings/${id}/confirm-completion`).expect(200);
    expect((await providerView(p, id)).allowedActions).toEqual([]);
    const res = await post(p.token, `/provider/bookings/${id}/cash-received`, {
      amountPaise: 175_000,
    }).expect(409);
    expect(res.body.code).toBe("CASH_NOT_ALLOWED");
  });
});

describe("settling an online booking", () => {
  it("takes the balance online and closes", async () => {
    const { farmer, id } = await submitted("ONLINE_ADVANCE", 2.5);
    await post(farmer.token, `/bookings/${id}/confirm-completion`).expect(200);
    const due = await farmerView(farmer, id);
    expect(due).toMatchObject({
      paymentStatus: "BALANCE_DUE",
      completion: { finalAmountPaise: 250_000, balancePaise: 175_000 },
    });
    expect(due.allowedActions).toEqual(["payBalance"]);

    // The advance purpose is refused now; the balance order is for what is still owed.
    await post(farmer.token, "/payments/orders", { bookingId: id, purpose: "ADVANCE" }).expect(409);
    const order = (
      await post(farmer.token, "/payments/orders", { bookingId: id, purpose: "BALANCE" }).expect(
        201,
      )
    ).body.data;
    expect(order).toMatchObject({ amountPaise: 175_000, purpose: "BALANCE" });
    const paid = fakeGateway().pay(order.gatewayOrderId);
    const res = await as(farmer.token)
      .post(`/payments/orders/${order.orderId}/verify`)
      .send({ razorpayPaymentId: paid.paymentId, razorpaySignature: paid.signature })
      .expect(200);
    expect(res.body.data).toMatchObject({ status: "PAID", outcome: "applied" });
    expect(await bookingRow(id)).toMatchObject({
      status: "CLOSED",
      paymentStatus: "PAID",
      paidOnlinePaise: 250_000,
    });

    const history = (await as(farmer.token).get("/payments/history").expect(200)).body.data;
    expect(history.items.map((i: { detail: string }) => i.detail)).toEqual(["BALANCE", "ADVANCE"]);
    expect(history.totals.paidOnlinePaise).toBe(250_000);
  });

  it("refunds an advance larger than the final bill, then closes", async () => {
    const { farmer, id } = await submitted("ONLINE_ADVANCE", 0.5);
    const res = await post(farmer.token, `/bookings/${id}/confirm-completion`).expect(200);
    expect(res.body.data).toMatchObject({
      status: "COMPLETED",
      paymentStatus: "REFUND_PENDING",
      completion: { finalAmountPaise: 50_000, balancePaise: 0 },
      allowedActions: [],
    });
    const [refund] = await database.refund.findMany({ where: { bookingId: id } });
    expect(refund).toMatchObject({
      amountPaise: ADVANCE - 50_000,
      reason: "OVERPAID_ADVANCE",
      status: "PENDING",
    });
    expect(await eventCodes(farmer.user.id, id)).toContain("REFUND_INITIATED");

    fakeGateway().settleRefunds("processed");
    await database.refund.update({
      where: { id: refund.id },
      data: { nextPollAt: new Date(Date.now() - 1000) },
    });
    await pollRefunds();
    expect(await bookingRow(id)).toMatchObject({
      status: "CLOSED",
      paymentStatus: "PAID",
      refundedPaise: ADVANCE - 50_000,
    });
  });
});

describe("disputes and auto-complete", () => {
  it("parks a disputed job and frees the crew", async () => {
    const { farmer, p, id } = await submitted("CASH_ON_COMPLETION", 2.5);
    const res = await post(farmer.token, `/bookings/${id}/dispute`, {
      reason: "Only half the field was ploughed",
    }).expect(200);
    expect(res.body.data).toMatchObject({ status: "DISPUTED", allowedActions: [] });
    expect((await providerView(p, id)).allowedActions).toEqual([]);
    expect(await database.jobAssignment.count({ where: { bookingId: id, status: "ACTIVE" } })).toBe(
      0,
    );
    await post(farmer.token, `/bookings/${id}/confirm-completion`).expect(409);
    expect(await eventCodes(p.user.id, id)).toContain("DISPUTE_RAISED");
  });

  it("completes on its own once the farmer's time to respond has passed", async () => {
    const first = await submitted("CASH_ON_COMPLETION", 2.5);
    const second = await submitted("CASH_ON_COMPLETION", 2.5);
    // Auto-complete is off by default: nothing is due.
    expect((await bookingRow(first.id)).autoCompleteAt).toBeNull();
    const past = new Date(Date.now() - 1000);
    await database.booking.updateMany({
      where: { id: { in: [first.id, second.id] } },
      data: { autoCompleteAt: past },
    });
    // Reading the booking completes it; so does the scheduler.
    expect(await farmerView(first.farmer, first.id)).toMatchObject({
      status: "COMPLETED",
      paymentStatus: "BALANCE_DUE",
    });
    expect(await autoComplete()).toBeGreaterThanOrEqual(1);
    expect(await bookingRow(second.id)).toMatchObject({
      status: "COMPLETED",
      autoCompleteAt: null,
    });
    expect(await eventCodes(second.farmer.user.id, second.id)).toEqual(
      expect.arrayContaining(["BOOKING_COMPLETED", "BALANCE_DUE"]),
    );
  });
});

describe("the admin booking monitor", () => {
  it("shows bookings in the officer's jurisdiction only, read-only", async () => {
    const { geo } = await bookingContext();
    const { id } = await submitted("CASH_ON_COMPLETION", 2.5);
    const bookingNo = (await bookingRow(id)).bookingNo;
    const officer = await provisionOfficer("DISTRICT", geo.district.id);
    const { token } = await signIn(officer.username);
    const list = (
      await as(token)
        .get(`/admin/bookings?bookingNo=${bookingNo}&status=WORK_SUBMITTED`)
        .expect(200)
    ).body.data;
    expect(list.items).toEqual([
      expect.objectContaining({ id, bookingNo, status: "WORK_SUBMITTED", disputed: false }),
    ]);
    const view = (await as(token).get(`/admin/bookings/${id}`).expect(200)).body.data;
    expect(view).toMatchObject({
      id,
      status: "WORK_SUBMITTED",
      allowedActions: [],
      completion: { finalAmountPaise: 250_000 },
      farmer: { mobile: expect.stringMatching(/^\d{10}$/) },
    });

    const elsewhere = await database.district.findFirstOrThrow({
      where: { id: { not: geo.district.id } },
    });
    const outsider = await provisionOfficer("DISTRICT", elsewhere.id);
    const out = (await signIn(outsider.username)).token;
    await as(out).get(`/admin/bookings/${id}`).expect(404);
    const none = (await as(out).get(`/admin/bookings?bookingNo=${bookingNo}`).expect(200)).body
      .data;
    expect(none.total).toBe(0);

    const farmer = await farmerWithPlot();
    await as(farmer.token).get("/admin/bookings").expect(403);
  });
});
