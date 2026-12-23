import { randomInt } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { database } from "./config/database.js";
import { addDays, istDateKey, istInstant } from "./common/time/ist.js";
import {
  as,
  cleanupFactories,
  clearLoginLimits,
  provisionUser,
  signIn,
} from "../tests/factories.js";
import {
  accept,
  book,
  bookingContext,
  bookingDate,
  farmerWithPlot,
  closeBody,
  jobCode,
  key,
  listed,
  mobile,
  type Farmer,
  type Listed,
} from "../tests/booking-setup.js";
import { autoComplete } from "./modules/completion/completion.service.js";
import { fakeGateway } from "./modules/payments/gateway.js";

/**
 * Concurrency suite (plan §16), for the races P4 and P5 added. The P2/P3 races (N accepts on one
 * unit, the last unit, accept vs expiry, verify vs poller, a late capture refunded once, duplicate
 * idempotency keys) live with their modules. Each test fires the competing requests together and
 * checks the outcome is one of the serial ones, with the database consistent.
 */

beforeAll(async () => {
  await bookingContext();
});
beforeEach(async () => {
  await clearLoginLimits();
});
afterAll(async () => {
  await cleanupFactories();
});

const ok = (status: number) => status >= 200 && status < 300;
const post = (token: string, path: string, body: Record<string, unknown> = {}) =>
  as(token).post(path).set("Idempotency-Key", key()).send(body);
const row = (id: string) => database.booking.findUniqueOrThrow({ where: { id } });
const today = istDateKey(new Date());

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
  return { token, operator };
}
async function requested(
  p: Listed,
  body: Record<string, unknown> = {},
  farmer?: Farmer,
): Promise<{ farmer: Farmer; id: string }> {
  const f = farmer ?? (await farmerWithPlot());
  const id = (await book(f, p.service, body).expect(201)).body.data.id as string;
  return { farmer: f, id };
}
/** Accepted, assigned (to the provider unless an operator is given), booked for today. */
async function scheduledToday(
  p: Listed,
  mode: "CASH_ON_COMPLETION" | "ONLINE_ADVANCE" = "CASH_ON_COMPLETION",
  operatorId?: string,
) {
  const { farmer, id } = await requested(p, { paymentMode: mode });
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
    operatorId ? { operatorId } : { selfOperated: true },
  ).expect(200);
  await database.booking.update({
    where: { id },
    data: { preferredDate: new Date(today + "T00:00:00Z") },
  });
  return { farmer, id };
}
async function submitted(p: Listed, mode?: "CASH_ON_COMPLETION" | "ONLINE_ADVANCE") {
  const ctx = await scheduledToday(p, mode);
  await post(p.token, `/provider/bookings/${ctx.id}/start`, {
    otp: await jobCode(ctx.farmer, ctx.id, "START"),
  }).expect(200);
  await post(
    p.token,
    `/provider/bookings/${ctx.id}/submit-work`,
    await closeBody(p.token, await jobCode(ctx.farmer, ctx.id, "COMPLETE")),
  ).expect(200);
  return ctx;
}

describe("scheduling races", () => {
  it("a block and an acceptance for the same unit and time: exactly one wins", async () => {
    const p = await listed();
    const { id } = await requested(p);
    const unit = (await database.equipmentUnit.findFirstOrThrow({
      where: { equipmentId: p.equipment.id },
    }))!.id;
    const [accepted, blocked] = await Promise.all([
      accept(p, id),
      as(p.token)
        .post(`/providers/me/units/${unit}/blocks`)
        .send({
          startsAt: istInstant(bookingDate).toISOString(),
          endsAt: istInstant(addDays(bookingDate, 1)).toISOString(),
          reason: "Servicing",
        }),
    ]);
    expect([ok(accepted.status), ok(blocked.status)].filter(Boolean)).toHaveLength(1);
    const reserved = await database.jobAssignment.count({
      where: { bookingId: id, status: "ACTIVE" },
    });
    const blocks = await database.availabilityBlock.count({ where: { equipmentUnitId: unit } });
    expect(reserved + blocks).toBe(1);
  });

  it("one operator assigned to two jobs at the same time: exactly one succeeds", async () => {
    const p = await listed(2);
    const op = await operatorOf(p);
    const first = await requested(p);
    const second = await requested(p);
    await accept(p, first.id).expect(200);
    await accept(p, second.id).expect(200);
    const results = await Promise.all(
      [first.id, second.id].map((id) =>
        post(p.token, `/provider/bookings/${id}/assign`, { operatorId: op.operator.id }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.status === 409)!.body.code).toBe("OPERATOR_BUSY");
    expect(
      await database.jobAssignment.count({
        where: { operatorId: op.operator.id, status: "ACTIVE" },
      }),
    ).toBeGreaterThan(0);
  });

  it("the farmer accepting a new date while cancelling ends consistent", async () => {
    const p = await listed();
    const { farmer, id } = await requested(p);
    await accept(p, id).expect(200);
    const rid = (
      await post(p.token, `/provider/bookings/${id}/reschedule-requests`, {
        date: addDays(bookingDate, 1),
        slot: "MORNING",
        reason: "Machine needed elsewhere",
        weather: false,
      }).expect(201)
    ).body.data.reschedule.pending.id as string;
    const results = await Promise.all([
      post(farmer.token, `/bookings/${id}/reschedule-requests/${rid}/respond`, { accept: true }),
      post(farmer.token, `/bookings/${id}/cancel`, { reason: "Plans changed" }),
    ]);
    expect(results.some((r) => ok(r.status))).toBe(true);
    const booking = await row(id);
    const request = await database.bookingReschedule.findUniqueOrThrow({ where: { id: rid } });
    expect(request.status).not.toBe("PENDING");
    if (booking.status === "CANCELLED")
      expect(
        await database.jobAssignment.count({ where: { bookingId: id, status: "ACTIVE" } }),
      ).toBe(0);
    else expect(request.status).toBe("ACCEPTED");
  });

  it("the same idempotency key sent twice at once creates one booking", async () => {
    const p = await listed();
    const farmer = await farmerWithPlot();
    const k = key();
    const results = await Promise.all([
      book(farmer, p.service, {}, k),
      book(farmer, p.service, {}, k),
    ]);
    expect(results.some((r) => r.status === 201)).toBe(true);
    for (const r of results) expect([201, 409]).toContain(r.status);
    expect(await database.booking.count({ where: { farmer: { userId: farmer.user.id } } })).toBe(1);
  });
});

describe("completion races", () => {
  it("the provider and the operator starting together: started once", async () => {
    const p = await listed();
    const op = await operatorOf(p);
    const { farmer, id } = await scheduledToday(p, "CASH_ON_COMPLETION", op.operator.id);
    const otp = await jobCode(farmer, id, "START");
    const results = await Promise.all([
      post(p.token, `/provider/bookings/${id}/start`, { otp }),
      post(op.token, `/operator/jobs/${id}/start`, { otp }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await database.bookingEvent.count({ where: { bookingId: id, action: "start" } })).toBe(
      1,
    );
  });

  it("the farmer confirming while auto-complete runs: completed once", async () => {
    const p = await listed();
    const { farmer, id } = await submitted(p);
    await database.booking.update({
      where: { id },
      data: { autoCompleteAt: new Date(Date.now() - 1000) },
    });
    const before = await database.providerBookingStats.findUnique({
      where: { providerId: p.provider.id },
    });
    const [confirm] = await Promise.all([
      post(farmer.token, `/bookings/${id}/confirm-completion`),
      autoComplete(),
      post(farmer.token, `/bookings/${id}/confirm-completion`),
    ]);
    expect([200, 409]).toContain(confirm.status);
    expect(
      await database.bookingEvent.count({
        where: { bookingId: id, action: { in: ["confirm", "autoComplete"] } },
      }),
    ).toBe(1);
    expect(await row(id)).toMatchObject({ status: "COMPLETED", paymentStatus: "BALANCE_DUE" });
    const after = await database.providerBookingStats.findUniqueOrThrow({
      where: { providerId: p.provider.id },
    });
    expect(after.completed).toBe((before?.completed ?? 0) + 1);
  });

  it("cash recorded while the farmer pays the balance online: settled once", async () => {
    const p = await listed();
    const { farmer, id } = await submitted(p, "ONLINE_ADVANCE");
    await post(farmer.token, `/bookings/${id}/confirm-completion`).expect(200);
    const order = (
      await post(farmer.token, "/payments/orders", { bookingId: id, purpose: "BALANCE" }).expect(
        201,
      )
    ).body.data;
    const paid = fakeGateway().pay(order.gatewayOrderId);
    const [verified, cash] = await Promise.all([
      as(farmer.token)
        .post(`/payments/orders/${order.orderId}/verify`)
        .send({ razorpayPaymentId: paid.paymentId, razorpaySignature: paid.signature }),
      post(p.token, `/provider/bookings/${id}/cash-received`, { amountPaise: 175_000 }),
    ]);
    expect(verified.status, JSON.stringify(verified.body)).toBe(200);
    const b = await row(id);
    const refunds = await database.refund.findMany({ where: { bookingId: id } });
    const refunded = refunds
      .filter((r) => r.status !== "FAILED")
      .reduce((sum, r) => sum + r.amountPaise, 0);
    if (ok(cash.status)) {
      // Cash first: the online payment arrived for a balance no longer due and is refunded.
      expect(b.paymentStatus).toBe("CASH_RECORDED");
      expect(refunds.map((r) => r.reason)).toEqual(["LATE_PAYMENT"]);
    } else {
      expect(cash.status).toBe(409);
      expect(b).toMatchObject({ status: "CLOSED", paymentStatus: "PAID", cashCollectedPaise: 0 });
      expect(refunds).toEqual([]);
    }
    // Whatever the order, the farmer is never charged twice: online (net of refunds) + cash = bill.
    expect(b.paidOnlinePaise - refunded + b.cashCollectedPaise).toBe(b.finalAmountPaise);
  });

  it("two cash records at once: recorded once", async () => {
    const p = await listed();
    const { farmer, id } = await submitted(p);
    await post(farmer.token, `/bookings/${id}/confirm-completion`).expect(200);
    const results = await Promise.all([
      post(p.token, `/provider/bookings/${id}/cash-received`, { amountPaise: 250_000 }),
      post(p.token, `/provider/bookings/${id}/cash-received`, { amountPaise: 250_000 }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await row(id)).toMatchObject({ cashCollectedPaise: 250_000 });
    expect(
      await database.bookingEvent.count({ where: { bookingId: id, action: "cashRecorded" } }),
    ).toBe(1);
  });
});
