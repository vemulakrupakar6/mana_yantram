import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { database } from "../../config/database.js";
import { as, cleanupFactories, clearLoginLimits } from "../../../tests/factories.js";
import {
  accept,
  book,
  bookingContext,
  eventCodes,
  farmerWithPlot,
  key,
  listed,
  type Farmer,
  type Listed,
} from "../../../tests/booking-setup.js";
import { settleDeadlines } from "../bookings/booking-actions.js";
import { fakeGateway } from "./gateway.js";
import { pollPayments, pollRefunds } from "./payments.service.js";

const fake = () => fakeGateway();
const MINUTE = 60_000;
/** 2.5 acres × ₹1,000 = ₹2,500; 30% advance = ₹750. */
const ADVANCE = 75_000;

/** An online-advance booking the provider has accepted, waiting for ₹750. */
async function awaitingAdvance() {
  const farmer = await farmerWithPlot();
  const provider = await listed();
  const id = (await book(farmer, provider.service, { paymentMode: "ONLINE_ADVANCE" }).expect(201))
    .body.data.id as string;
  await accept(provider, id).expect(200);
  return { farmer, provider, id };
}
const createOrder = (farmer: Farmer, bookingId: string, idempotencyKey = key()) =>
  as(farmer.token)
    .post("/payments/orders")
    .set("Idempotency-Key", idempotencyKey)
    .send({ bookingId, purpose: "ADVANCE" });
const verify = (farmer: Farmer, orderId: string, paid: { paymentId: string; signature: string }) =>
  as(farmer.token)
    .post(`/payments/orders/${orderId}/verify`)
    .send({ razorpayPaymentId: paid.paymentId, razorpaySignature: paid.signature });
const bookingRow = (id: string) => database.booking.findUniqueOrThrow({ where: { id } });
const pastDeadline = (id: string, ms = 1000) =>
  database.booking.update({
    where: { id },
    data: { paymentDeadline: new Date(Date.now() - ms) },
  });
/** Makes every open order and pending refund due for the pollers. */
const makeDue = async () => {
  await database.paymentOrder.updateMany({
    where: { status: "CREATED" },
    data: { nextPollAt: new Date(Date.now() - 1000) },
  });
  await database.refund.updateMany({
    where: { status: "PENDING" },
    data: { nextPollAt: new Date(Date.now() - 1000) },
  });
};
async function paidBooking() {
  const ctx = await awaitingAdvance();
  const order = (await createOrder(ctx.farmer, ctx.id).expect(201)).body.data;
  await verify(ctx.farmer, order.orderId, fake().pay(order.gatewayOrderId)).expect(200);
  return { ...ctx, order };
}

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

describe("paying the advance", () => {
  it("creates one order per booking, verifies the capture with the gateway and confirms", async () => {
    const { farmer, provider, id } = await awaitingAdvance();
    const detail = (await as(farmer.token).get(`/bookings/${id}`).expect(200)).body.data;
    expect(detail.allowedActions).toEqual(["payAdvance", "cancel"]);

    const first = await createOrder(farmer, id).expect(201);
    expect(first.body.data).toMatchObject({
      gateway: "fake",
      keyId: "rzp_test_fake",
      amountPaise: ADVANCE,
      currency: "INR",
      purpose: "ADVANCE",
      bookingNo: detail.bookingNo,
    });
    expect(JSON.stringify(first.body)).not.toMatch(/secret/i);
    // A second "Pay" (new intent, new key) reuses the open order.
    const again = await createOrder(farmer, id).expect(201);
    expect(again.body.data.orderId).toBe(first.body.data.orderId);
    expect(fake().calls.filter((c) => c === "createOrder")).toHaveLength(1);

    const order = first.body.data;
    const paid = fake().pay(order.gatewayOrderId);
    const res = await verify(farmer, order.orderId, paid).expect(200);
    expect(res.body.data).toMatchObject({
      status: "PAID",
      outcome: "applied",
      booking: { status: "CONFIRMED", paymentStatus: "ADVANCE_PAID", paidOnlinePaise: ADVANCE },
    });
    // Verifying the same payment again changes nothing.
    const replay = await verify(farmer, order.orderId, paid).expect(200);
    expect(replay.body.data.outcome).toBe("duplicate");
    expect(await database.paymentTransaction.count({ where: { bookingId: id } })).toBe(1);

    const after = (await as(farmer.token).get(`/bookings/${id}`).expect(200)).body.data;
    expect(after).toMatchObject({
      status: "CONFIRMED",
      money: { paidOnlinePaise: ADVANCE },
      payments: {
        transactions: [{ amountPaise: ADVANCE, method: "upi", purpose: "ADVANCE" }],
        refunds: [],
      },
      deadlines: { payBy: null },
    });
    expect(after.timeline.map((e: { action: string }) => e.action)).toEqual([
      "create",
      "accept",
      "advancePaid",
    ]);
    expect(await eventCodes(farmer.user.id, id)).toEqual([
      "BOOKING_ACCEPTED_PAY_ADVANCE",
      "PAYMENT_RECEIVED",
    ]);
    expect(await eventCodes(provider.user.id, id)).toEqual([
      "BOOKING_CONFIRMED",
      "BOOKING_REQUESTED",
    ]);
    // Once paid there is nothing to pay.
    await createOrder(farmer, id).expect(409);
  });

  it("refuses bad signatures, other farmers, cash bookings and unanswered requests", async () => {
    const { farmer, id } = await awaitingAdvance();
    const order = (await createOrder(farmer, id).expect(201)).body.data;
    const paid = fake().pay(order.gatewayOrderId);
    const bad = await verify(farmer, order.orderId, { ...paid, signature: "0".repeat(64) });
    expect(bad.status).toBe(422);
    expect(bad.body.code).toBe("PAYMENT_SIGNATURE_INVALID");
    expect((await bookingRow(id)).status).toBe("AWAITING_ADVANCE");

    const stranger = await farmerWithPlot();
    await createOrder(stranger, id).expect(404);
    await verify(stranger, order.orderId, paid).expect(404);
    await as(stranger.token).get(`/payments/orders/${order.orderId}/status`).expect(404);

    const provider = await listed();
    const cash = (await book(stranger, provider.service).expect(201)).body.data.id;
    expect((await createOrder(stranger, cash).expect(409)).body.code).toBe("INVALID_STATE");
    await accept(provider, cash).expect(200);
    await createOrder(stranger, cash).expect(409);

    await as(provider.token)
      .post("/payments/orders")
      .set("Idempotency-Key", key())
      .send({ bookingId: id, purpose: "ADVANCE" })
      .expect(403);
    await as(farmer.token)
      .post("/payments/orders")
      .set("Idempotency-Key", key())
      .send({ bookingId: id, purpose: "ADVANCE", amountPaise: 1 })
      .expect(422);
  });

  it("answers 502 when the gateway cannot create an order, and works on retry", async () => {
    const { farmer, id } = await awaitingAdvance();
    fake().failNext("createOrder");
    expect((await createOrder(farmer, id).expect(502)).body.code).toBe(
      "PAYMENT_GATEWAY_UNAVAILABLE",
    );
    await createOrder(farmer, id).expect(201);
  });

  it("captures an authorized payment found by the status check after Checkout closes", async () => {
    const { farmer, id } = await awaitingAdvance();
    const order = (await createOrder(farmer, id).expect(201)).body.data;
    fake().pay(order.gatewayOrderId, { status: "authorized" });
    await database.paymentOrder.update({
      where: { id: order.orderId },
      data: { updatedAt: new Date(Date.now() - 10_000) },
    });
    const status = await as(farmer.token).get(`/payments/orders/${order.orderId}/status`);
    expect(status.body.data).toMatchObject({
      status: "PAID",
      booking: { status: "CONFIRMED", paymentStatus: "ADVANCE_PAID" },
    });
  });

  it("records an amount mismatch as an exception and leaves the booking alone", async () => {
    const { farmer, id } = await awaitingAdvance();
    const order = (await createOrder(farmer, id).expect(201)).body.data;
    const paid = fake().pay(order.gatewayOrderId, { amountPaise: 100 });
    const res = await verify(farmer, order.orderId, paid).expect(200);
    expect(res.body.data).toMatchObject({
      outcome: "exception",
      booking: { status: "AWAITING_ADVANCE" },
    });
    expect(await database.paymentException.findMany({ where: { bookingId: id } })).toEqual([
      expect.objectContaining({ kind: "AMOUNT_MISMATCH", gatewayPaymentId: paid.paymentId }),
    ]);
    expect(await database.paymentTransaction.count({ where: { bookingId: id } })).toBe(0);
  });
});

describe("races and deadlines", () => {
  it("applies one capture once when verify, the poller and the status check race", async () => {
    const { farmer, id } = await awaitingAdvance();
    const order = (await createOrder(farmer, id).expect(201)).body.data;
    const paid = fake().pay(order.gatewayOrderId);
    await makeDue();
    await database.paymentOrder.update({
      where: { id: order.orderId },
      data: { updatedAt: new Date(Date.now() - 10_000) },
    });
    const results = await Promise.all([
      verify(farmer, order.orderId, paid),
      pollPayments(),
      as(farmer.token).get(`/payments/orders/${order.orderId}/status`),
      verify(farmer, order.orderId, paid),
    ]);
    expect(results.filter((r) => typeof r !== "number" && r.status !== 200)).toEqual([]);
    expect(await database.paymentTransaction.count({ where: { bookingId: id } })).toBe(1);
    expect(
      await database.bookingEvent.count({ where: { bookingId: id, action: "advancePaid" } }),
    ).toBe(1);
    expect(await bookingRow(id)).toMatchObject({
      status: "CONFIRMED",
      paidOnlinePaise: ADVANCE,
    });
    expect(await database.refund.count({ where: { bookingId: id } })).toBe(0);
  });

  it("confirms instead of cancelling when the final check finds a capture", async () => {
    const { farmer, id } = await awaitingAdvance();
    const order = (await createOrder(farmer, id).expect(201)).body.data;
    fake().pay(order.gatewayOrderId); // paid, but the browser never came back to verify
    await pastDeadline(id);
    const seen = (await as(farmer.token).get(`/bookings/${id}`).expect(200)).body.data;
    expect(seen).toMatchObject({ status: "CONFIRMED", paymentStatus: "ADVANCE_PAID" });
  });

  it("keeps the booking while the gateway is briefly down, then gives up", async () => {
    const { farmer, id } = await awaitingAdvance();
    await createOrder(farmer, id).expect(201);
    await pastDeadline(id);
    fake().failNext("fetchOrderPayments");
    expect(await settleDeadlines(id)).toBe(false);
    expect((await bookingRow(id)).status).toBe("AWAITING_ADVANCE");
    // Still unpaid and the gateway answers: cancelled.
    expect(await settleDeadlines(id)).toBe(true);
    expect(await bookingRow(id)).toMatchObject({ status: "CANCELLED", cancelledByRole: "SYSTEM" });

    const other = await awaitingAdvance();
    await createOrder(other.farmer, other.id).expect(201);
    await pastDeadline(other.id, 31 * MINUTE);
    fake().failNext("fetchOrderPayments");
    expect(await settleDeadlines(other.id)).toBe(true);
    expect((await bookingRow(other.id)).status).toBe("CANCELLED");
  });

  it("refunds a payment that arrives after the booking timed out, exactly once", async () => {
    const { farmer, id } = await awaitingAdvance();
    const order = (await createOrder(farmer, id).expect(201)).body.data;
    await pastDeadline(id);
    await settleDeadlines(id);
    expect((await bookingRow(id)).status).toBe("CANCELLED");

    const paid = fake().pay(order.gatewayOrderId);
    await makeDue();
    const [res] = await Promise.all([verify(farmer, order.orderId, paid), pollPayments()]);
    expect(res.status).toBe(200);
    const refunds = await database.refund.findMany({ where: { bookingId: id } });
    expect(refunds).toEqual([
      expect.objectContaining({ reason: "LATE_PAYMENT", amountPaise: ADVANCE, status: "PENDING" }),
    ]);
    expect(refunds[0].gatewayRefundId).toMatch(/^rfnd_/);
    expect(await bookingRow(id)).toMatchObject({
      status: "CANCELLED",
      paymentStatus: "REFUND_PENDING",
      paidOnlinePaise: ADVANCE,
    });
    expect(await eventCodes(farmer.user.id, id)).toContain("LATE_PAYMENT_REFUNDED");

    fake().settleRefunds("processed");
    await makeDue();
    await pollRefunds();
    expect(await bookingRow(id)).toMatchObject({
      paymentStatus: "REFUNDED",
      refundedPaise: ADVANCE,
    });
    expect(await eventCodes(farmer.user.id, id)).toContain("REFUND_PROCESSED");
    expect([...fake().refunds.values()].filter((r) => r.paymentId === paid.paymentId)).toHaveLength(
      1,
    );
  });
});

describe("refunds on cancellation", () => {
  const cancel = (who: Farmer | Listed, path: string, body: object) =>
    as(who.token).post(path).set("Idempotency-Key", key()).send(body);

  it("refunds by the snapshotted tier when the farmer cancels a paid booking", async () => {
    const { farmer, id } = await paidBooking();
    // The slot is three days away; a 50% tier below 500 hours puts this cancellation in it.
    await database.booking.update({
      where: { id },
      data: {
        cancellationSnapshot: {
          ruleId: "test",
          scope: "STATEWIDE",
          tiers: [
            { hoursBefore: 500, refundPct: 100 },
            { hoursBefore: 0, refundPct: 50 },
          ],
        },
      },
    });
    const res = await cancel(farmer, `/bookings/${id}/cancel`, { reason: "Rain expected" }).expect(
      200,
    );
    expect(res.body.data).toMatchObject({
      status: "CANCELLED",
      paymentStatus: "REFUND_PENDING",
      money: { cancellationFeePaise: 37_500 },
      payments: { refunds: [{ amountPaise: 37_500, reason: "CANCELLATION", status: "PENDING" }] },
    });
    const refund = await database.refund.findFirstOrThrow({ where: { bookingId: id } });
    expect(refund.gatewayRefundId).toMatch(/^rfnd_/);
    expect(refund.ruleSnapshot).toMatchObject({ refundPct: 50 });
    expect(await eventCodes(farmer.user.id, id)).toContain("REFUND_INITIATED");

    fake().settleRefunds("processed");
    await makeDue();
    await pollRefunds();
    expect(await bookingRow(id)).toMatchObject({
      paymentStatus: "PARTIALLY_REFUNDED",
      refundedPaise: 37_500,
    });
  });

  it("refunds everything when the provider cancels, and retries a refund the gateway lost", async () => {
    const { farmer, provider, id } = await paidBooking();
    fake().failNext("refund");
    await cancel(provider, `/provider/bookings/${id}/cancel`, {
      reason: "Tractor broke down",
    }).expect(200);
    const failed = await database.refund.findFirstOrThrow({ where: { bookingId: id } });
    expect(failed).toMatchObject({
      reason: "PROVIDER_CANCELLED",
      amountPaise: ADVANCE,
      status: "PENDING",
      gatewayRefundId: null,
      attempts: 1,
    });
    expect(failed.lastError).toMatch(/Fake gateway failure/);

    await makeDue();
    await pollRefunds();
    const sent = await database.refund.findFirstOrThrow({ where: { bookingId: id } });
    expect(sent.gatewayRefundId).toMatch(/^rfnd_/);
    fake().settleRefunds("failed");
    await makeDue();
    await pollRefunds();
    expect(await database.refund.findFirstOrThrow({ where: { bookingId: id } })).toMatchObject({
      status: "FAILED",
    });
    // A failed refund keeps the booking visibly waiting for its money.
    expect((await bookingRow(id)).paymentStatus).toBe("REFUND_PENDING");
    expect(await eventCodes(farmer.user.id, id)).toContain("REFUND_FAILED");
  });

  it("cancels an unpaid online booking with nothing to refund", async () => {
    const { farmer, id } = await awaitingAdvance();
    await cancel(farmer, `/bookings/${id}/cancel`, { reason: "Changed my mind" }).expect(200);
    expect(await bookingRow(id)).toMatchObject({ status: "CANCELLED", paymentStatus: "NOT_DUE" });
    expect(await database.refund.count({ where: { bookingId: id } })).toBe(0);
  });
});
