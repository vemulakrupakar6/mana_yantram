import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GatewayError, RazorpayGateway } from "./gateway.js";

const SECRET = "test_secret_0123456789";
const gw = new RazorpayGateway("rzp_test_abc123", SECRET, "https://api.example.test/v1");
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const payment = {
  id: "pay_ABC123",
  order_id: "order_XYZ789",
  amount: 75_000,
  currency: "INR",
  status: "authorized",
  method: "upi",
  created_at: 1_765_000_000,
  email: "farmer@example.test",
  contact: "+919876543210",
  vpa: "farmer@upi",
};

afterEach(() => vi.unstubAllGlobals());

describe("Razorpay adapter", () => {
  it("creates an order in paise with Basic auth, and keeps only safe payment fields", async () => {
    const fetch = vi.fn(async () =>
      json(200, { id: "order_XYZ789", amount: 75_000, currency: "INR" }),
    );
    vi.stubGlobal("fetch", fetch);
    await expect(
      gw.createOrder({
        amountPaise: 75_000,
        receipt: "MY-T001-261207-00001",
        notes: { bookingId: "b1" },
      }),
    ).resolves.toEqual({ id: "order_XYZ789", amountPaise: 75_000, currency: "INR" });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.example.test/v1/orders");
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "Basic " + Buffer.from("rzp_test_abc123:" + SECRET).toString("base64"),
    );
    expect(JSON.parse(String(init.body))).toEqual({
      amount: 75_000,
      currency: "INR",
      receipt: "MY-T001-261207-00001",
      notes: { bookingId: "b1" },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json(200, payment)),
    );
    const fetched = await gw.fetchPayment("pay_ABC123");
    expect(fetched).toEqual({
      id: "pay_ABC123",
      orderId: "order_XYZ789",
      amountPaise: 75_000,
      currency: "INR",
      status: "authorized",
      method: "upi",
      createdAt: 1_765_000_000,
    });
  });

  it("checks the Checkout signature with the secret, in constant time", () => {
    const good = createHmac("sha256", SECRET).update("order_XYZ789|pay_ABC123").digest("hex");
    expect(gw.verifyCheckoutSignature("order_XYZ789", "pay_ABC123", good)).toBe(true);
    expect(gw.verifyCheckoutSignature("order_XYZ789", "pay_OTHER1", good)).toBe(false);
    expect(gw.verifyCheckoutSignature("order_XYZ789", "pay_ABC123", "not-hex")).toBe(false);
    expect(gw.verifyCheckoutSignature("order_XYZ789", "pay_ABC123", "ab".repeat(16))).toBe(false);
  });

  it("reports errors without credentials or bodies, and refuses odd ids", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        json(401, { error: { code: "BAD_REQUEST_ERROR", description: "Authentication failed" } }),
      ),
    );
    const error = await gw.fetchPayment("pay_ABC123").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GatewayError);
    expect(error).toMatchObject({ status: 401, code: "BAD_REQUEST_ERROR" });
    expect(String((error as Error).message)).not.toContain(SECRET);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(new TypeError("fetch failed"))),
    );
    await expect(gw.fetchPayment("pay_ABC123")).rejects.toThrow(/unreachable/);
    await expect(gw.fetchPayment("../orders")).rejects.toThrow(/id format/);
  });

  it("captures an authorized payment, falling back to the payment when it was captured meanwhile", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json(400, { error: { code: "BAD_REQUEST_ERROR" } }))
      .mockResolvedValueOnce(json(200, { ...payment, status: "captured" }));
    vi.stubGlobal("fetch", fetch);
    const captured = await gw.capture({
      id: "pay_ABC123",
      orderId: "order_XYZ789",
      amountPaise: 75_000,
      currency: "INR",
      status: "authorized",
      method: "upi",
      createdAt: 0,
    });
    expect(captured.status).toBe("captured");
    expect(fetch.mock.calls.map((c) => c[0])).toEqual([
      "https://api.example.test/v1/payments/pay_ABC123/capture",
      "https://api.example.test/v1/payments/pay_ABC123",
    ]);
  });

  it("tags refunds with our id so a lost response can be found again", async () => {
    const fetch = vi.fn(async () =>
      json(200, {
        items: [
          { id: "rfnd_1", payment_id: "pay_ABC123", amount: 100, status: "processed", notes: [] },
          {
            id: "rfnd_2",
            payment_id: "pay_ABC123",
            amount: 75_000,
            status: "pending",
            notes: { refundRef: "our-refund-id" },
          },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetch);
    expect(await gw.listRefunds("pay_ABC123")).toEqual([
      {
        id: "rfnd_1",
        paymentId: "pay_ABC123",
        amountPaise: 100,
        status: "processed",
        refundRef: null,
      },
      {
        id: "rfnd_2",
        paymentId: "pay_ABC123",
        amountPaise: 75_000,
        status: "pending",
        refundRef: "our-refund-id",
      },
    ]);
  });
});
