import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { env } from "../../config/env.js";

/**
 * The payment gateway port (implementation plan §9). Amounts are integer paise, currency INR.
 * Adapters: Razorpay over its REST API, and an in-memory fake for tests and browser tests.
 * Nothing here touches the database; callers apply results through the payments service.
 */
export type GatewayPaymentStatus = "created" | "authorized" | "captured" | "refunded" | "failed";
export interface GatewayPayment {
  id: string;
  orderId: string | null;
  amountPaise: number;
  currency: string;
  status: GatewayPaymentStatus;
  method: string | null;
  createdAt: number;
}
export type GatewayRefundStatus = "pending" | "processed" | "failed";
export interface GatewayRefund {
  id: string;
  paymentId: string;
  amountPaise: number;
  status: GatewayRefundStatus;
  /** Our refund id, echoed back from the notes, to find a refund after a lost response. */
  refundRef: string | null;
}
export interface PaymentGateway {
  readonly name: "razorpay" | "fake";
  /** Public key id for Checkout. Never the secret. */
  readonly keyId: string;
  createOrder(input: {
    amountPaise: number;
    receipt: string;
    notes: Record<string, string>;
  }): Promise<{ id: string; amountPaise: number; currency: string }>;
  fetchOrderPayments(orderId: string): Promise<GatewayPayment[]>;
  fetchPayment(paymentId: string): Promise<GatewayPayment>;
  /** Captures an authorized payment; returns the payment as it now stands. */
  capture(payment: GatewayPayment): Promise<GatewayPayment>;
  refund(input: {
    paymentId: string;
    amountPaise: number;
    refundRef: string;
  }): Promise<GatewayRefund>;
  fetchRefund(paymentId: string, refundId: string): Promise<GatewayRefund>;
  /** Refunds already made against a payment (to recover from a lost refund response). */
  listRefunds(paymentId: string): Promise<GatewayRefund[]>;
  /** Checkout's success signature: HMAC-SHA256(orderId|paymentId) with the key secret. */
  verifyCheckoutSignature(orderId: string, paymentId: string, signature: string): boolean;
}

export class GatewayError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = "GatewayError";
  }
}

function hmacMatches(secret: string, orderId: string, paymentId: string, signature: string) {
  if (!/^[a-f0-9]{64}$/i.test(signature)) return false;
  const expected = createHmac("sha256", secret)
    .update(orderId + "|" + paymentId)
    .digest();
  return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}

/* ---------------------------------- Razorpay --------------------------------- */

interface RzpPayment {
  id: string;
  order_id: string | null;
  amount: number;
  currency: string;
  status: GatewayPaymentStatus;
  method: string | null;
  created_at: number;
}
interface RzpRefund {
  id: string;
  payment_id: string;
  amount: number;
  status: GatewayRefundStatus;
  notes?: Record<string, string> | unknown[];
}
const toPayment = (p: RzpPayment): GatewayPayment => ({
  id: p.id,
  orderId: p.order_id,
  amountPaise: p.amount,
  currency: p.currency,
  status: p.status,
  method: p.method,
  createdAt: p.created_at,
});
const toRefund = (r: RzpRefund): GatewayRefund => ({
  id: r.id,
  paymentId: r.payment_id,
  amountPaise: r.amount,
  status: r.status,
  refundRef: !Array.isArray(r.notes) && r.notes?.refundRef ? String(r.notes.refundRef) : null,
});
const ID = /^[A-Za-z0-9_]{6,64}$/;
const safeId = (id: string) => {
  if (!ID.test(id)) throw new GatewayError("Unexpected gateway id format");
  return id;
};

/** Razorpay REST API v1 with Basic auth. Errors never include the request body or credentials. */
export class RazorpayGateway implements PaymentGateway {
  readonly name = "razorpay" as const;
  private readonly auth: string;
  constructor(
    readonly keyId: string,
    private readonly keySecret: string,
    private readonly baseUrl = "https://api.razorpay.com/v1",
    private readonly timeoutMs = 10_000,
  ) {
    this.auth = "Basic " + Buffer.from(keyId + ":" + keySecret).toString("base64");
  }
  private async call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await fetch(this.baseUrl + path, {
        method,
        headers: {
          Authorization: this.auth,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new GatewayError(
        "Gateway unreachable: " + (error instanceof Error ? error.name : "unknown"),
      );
    }
    const text = await response.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* non-JSON error page */
    }
    if (!response.ok) {
      const error = (json as { error?: { code?: string; description?: string } } | null)?.error;
      throw new GatewayError(
        `Gateway ${method} ${path.split("/")[1]} failed: ${response.status} ${error?.code ?? ""}`.trim(),
        response.status,
        error?.code,
      );
    }
    return json as T;
  }
  async createOrder(input: {
    amountPaise: number;
    receipt: string;
    notes: Record<string, string>;
  }) {
    const order = await this.call<{ id: string; amount: number; currency: string }>(
      "POST",
      "/orders",
      { amount: input.amountPaise, currency: "INR", receipt: input.receipt, notes: input.notes },
    );
    return { id: order.id, amountPaise: order.amount, currency: order.currency };
  }
  async fetchOrderPayments(orderId: string) {
    const list = await this.call<{ items: RzpPayment[] }>(
      "GET",
      `/orders/${safeId(orderId)}/payments`,
    );
    return list.items.map(toPayment);
  }
  async fetchPayment(paymentId: string) {
    return toPayment(await this.call<RzpPayment>("GET", `/payments/${safeId(paymentId)}`));
  }
  async capture(payment: GatewayPayment) {
    if (payment.status !== "authorized") return payment;
    try {
      return toPayment(
        await this.call<RzpPayment>("POST", `/payments/${safeId(payment.id)}/capture`, {
          amount: payment.amountPaise,
          currency: payment.currency,
        }),
      );
    } catch (error) {
      // Captured meanwhile (auto-capture, or another poller): the payment tells the truth.
      if (error instanceof GatewayError && error.status === 400)
        return this.fetchPayment(payment.id);
      throw error;
    }
  }
  async refund(input: { paymentId: string; amountPaise: number; refundRef: string }) {
    return toRefund(
      await this.call<RzpRefund>("POST", `/payments/${safeId(input.paymentId)}/refund`, {
        amount: input.amountPaise,
        notes: { refundRef: input.refundRef },
      }),
    );
  }
  async fetchRefund(paymentId: string, refundId: string) {
    return toRefund(
      await this.call<RzpRefund>(
        "GET",
        `/payments/${safeId(paymentId)}/refunds/${safeId(refundId)}`,
      ),
    );
  }
  async listRefunds(paymentId: string) {
    const list = await this.call<{ items: RzpRefund[] }>(
      "GET",
      `/payments/${safeId(paymentId)}/refunds`,
    );
    return list.items.map(toRefund);
  }
  verifyCheckoutSignature(orderId: string, paymentId: string, signature: string) {
    return hmacMatches(this.keySecret, orderId, paymentId, signature);
  }
}

/* ------------------------------------ Fake ----------------------------------- */

/**
 * In-memory gateway. Tests drive it with `pay()` (a Checkout success: returns the payment id and a
 * valid signature), `failNext()` and `settleRefunds()`. State lives for the process.
 */
export class FakeGateway implements PaymentGateway {
  readonly name = "fake" as const;
  readonly keyId = "rzp_test_fake";
  private readonly secret = "fake-gateway-secret";
  readonly orders = new Map<string, { amountPaise: number; receipt: string }>();
  readonly payments = new Map<string, GatewayPayment>();
  readonly refunds = new Map<string, GatewayRefund>();
  private failures: string[] = [];
  /** Counts calls, so tests can assert the server checked with the gateway. */
  readonly calls: string[] = [];
  private id = (prefix: string) => prefix + "_" + randomBytes(7).toString("hex");
  private maybeFail(op: string) {
    this.calls.push(op);
    const i = this.failures.indexOf(op);
    if (i >= 0) {
      this.failures.splice(i, 1);
      throw new GatewayError("Fake gateway failure: " + op, 503);
    }
  }
  /** The next call of `op` throws a gateway error. */
  failNext(op: "createOrder" | "fetchOrderPayments" | "fetchPayment" | "refund" | "fetchRefund") {
    this.failures.push(op);
  }
  async createOrder(input: { amountPaise: number; receipt: string }) {
    this.maybeFail("createOrder");
    const id = this.id("order");
    this.orders.set(id, { amountPaise: input.amountPaise, receipt: input.receipt });
    return { id, amountPaise: input.amountPaise, currency: "INR" };
  }
  /** Simulates a farmer paying an order in Checkout. */
  pay(
    orderId: string,
    options: { amountPaise?: number; currency?: string; status?: GatewayPaymentStatus } = {},
  ) {
    const order = this.orders.get(orderId);
    if (!order) throw new Error("Unknown fake order " + orderId);
    const payment: GatewayPayment = {
      id: this.id("pay"),
      orderId,
      amountPaise: options.amountPaise ?? order.amountPaise,
      currency: options.currency ?? "INR",
      status: options.status ?? "captured",
      method: "upi",
      createdAt: Math.floor(Date.now() / 1000),
    };
    this.payments.set(payment.id, payment);
    return { paymentId: payment.id, signature: this.sign(orderId, payment.id) };
  }
  sign(orderId: string, paymentId: string) {
    return createHmac("sha256", this.secret)
      .update(orderId + "|" + paymentId)
      .digest("hex");
  }
  async fetchOrderPayments(orderId: string) {
    this.maybeFail("fetchOrderPayments");
    return [...this.payments.values()].filter((p) => p.orderId === orderId);
  }
  async fetchPayment(paymentId: string) {
    this.maybeFail("fetchPayment");
    const payment = this.payments.get(paymentId);
    if (!payment) throw new GatewayError("Payment not found", 400, "BAD_REQUEST_ERROR");
    return { ...payment };
  }
  async capture(payment: GatewayPayment) {
    const stored = this.payments.get(payment.id);
    if (stored && stored.status === "authorized") stored.status = "captured";
    return { ...(stored ?? payment) };
  }
  async refund(input: { paymentId: string; amountPaise: number; refundRef: string }) {
    this.maybeFail("refund");
    const refund: GatewayRefund = {
      id: this.id("rfnd"),
      paymentId: input.paymentId,
      amountPaise: input.amountPaise,
      status: "pending",
      refundRef: input.refundRef,
    };
    this.refunds.set(refund.id, refund);
    return { ...refund };
  }
  /** Moves every pending refund to the given status (the bank's answer). */
  settleRefunds(status: "processed" | "failed" = "processed") {
    for (const r of this.refunds.values()) if (r.status === "pending") r.status = status;
  }
  async fetchRefund(_paymentId: string, refundId: string) {
    this.maybeFail("fetchRefund");
    const refund = this.refunds.get(refundId);
    if (!refund) throw new GatewayError("Refund not found", 400);
    return { ...refund };
  }
  async listRefunds(paymentId: string) {
    return [...this.refunds.values()].filter((r) => r.paymentId === paymentId);
  }
  verifyCheckoutSignature(orderId: string, paymentId: string, signature: string) {
    return hmacMatches(this.secret, orderId, paymentId, signature);
  }
}

let instance: PaymentGateway | undefined;
/** The configured gateway (one per process). */
export function gateway(): PaymentGateway {
  instance ??=
    env.PAYMENT_GATEWAY === "fake"
      ? new FakeGateway()
      : new RazorpayGateway(env.RAZORPAY_KEY_ID!, env.RAZORPAY_KEY_SECRET!);
  return instance;
}
/** Tests only: the fake, to drive payments. */
export function fakeGateway(): FakeGateway {
  const g = gateway();
  if (!(g instanceof FakeGateway)) throw new Error("The fake gateway is not configured");
  return g;
}
