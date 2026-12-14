import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AxiosError, AxiosHeaders } from "axios";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { FarmerBooking } from "@/api/bookings.api";
import { paymentsApi, type PaymentCheck, type PaymentOrder } from "@/api/payments.api";
import { setLanguage } from "@/config/i18n";
import { openCheckout } from "@/features/payments/razorpay-checkout";
import { PayAdvance, STATUS_POLL_MS, STATUS_POLLS } from "./PayAdvance";

let keys = 0;
vi.mock("@/api/bookings.api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/bookings.api")>()),
  newIdempotencyKey: () => "key-" + ++keys,
}));
vi.mock("@/api/payments.api", () => ({
  paymentsApi: { createOrder: vi.fn(), verify: vi.fn(), status: vi.fn(), fakeCheckout: vi.fn() },
}));
vi.mock("@/features/payments/razorpay-checkout", () => ({ openCheckout: vi.fn() }));

const booking = {
  id: "b1",
  bookingNo: "MY-T001-261207-00001",
  status: "AWAITING_ADVANCE",
  price: { advancePaise: 75_000 },
} as unknown as FarmerBooking;
const order = (over: Partial<PaymentOrder> = {}): PaymentOrder => ({
  orderId: "o1",
  gateway: "razorpay",
  gatewayOrderId: "order_ABC",
  keyId: "rzp_test_key",
  amountPaise: 75_000,
  currency: "INR",
  purpose: "ADVANCE",
  status: "CREATED",
  bookingId: "b1",
  bookingNo: booking.bookingNo,
  payBy: null,
  ...over,
});
const check = (over: Partial<PaymentCheck> = {}): PaymentCheck => ({
  orderId: "o1",
  status: "PAID",
  outcome: "applied",
  booking: {
    id: "b1",
    status: "CONFIRMED",
    paymentStatus: "ADVANCE_PAID",
    paidOnlinePaise: 75_000,
  },
  ...over,
});
function renderPay() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidate = vi.spyOn(client, "invalidateQueries");
  render(
    <QueryClientProvider client={client}>
      <PayAdvance booking={booking} />
    </QueryClientProvider>,
  );
  return { invalidate };
}

beforeEach(async () => {
  await setLanguage("en");
  vi.resetAllMocks();
  keys = 0;
});
afterEach(() => vi.useRealTimers());

test("opens Checkout for the server's order and has the server verify the success", async () => {
  vi.mocked(paymentsApi.createOrder).mockResolvedValue(order());
  vi.mocked(openCheckout).mockResolvedValue({
    kind: "success",
    paymentId: "pay_1",
    signature: "sig",
  });
  vi.mocked(paymentsApi.verify).mockResolvedValue(check());
  const user = userEvent.setup();
  const { invalidate } = renderPay();
  await user.click(screen.getByRole("button", { name: "Pay advance ₹750" }));
  await waitFor(() =>
    expect(paymentsApi.verify).toHaveBeenCalledWith("o1", {
      razorpayPaymentId: "pay_1",
      razorpaySignature: "sig",
    }),
  );
  expect(paymentsApi.createOrder).toHaveBeenCalledWith("b1", "ADVANCE", "key-1");
  expect(openCheckout).toHaveBeenCalledWith(
    expect.objectContaining({
      keyId: "rzp_test_key",
      gatewayOrderId: "order_ABC",
      amountPaise: 75_000,
      description: "Advance for booking MY-T001-261207-00001",
    }),
  );
  await waitFor(() =>
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["farmer-booking", "b1"] }),
  );
  expect(paymentsApi.status).not.toHaveBeenCalled();
});

test("uses the stand-in checkout with the fake gateway", async () => {
  vi.mocked(paymentsApi.createOrder).mockResolvedValue(order({ gateway: "fake" }));
  vi.mocked(paymentsApi.fakeCheckout).mockResolvedValue({
    razorpayPaymentId: "pay_fake",
    razorpaySignature: "s",
  });
  vi.mocked(paymentsApi.verify).mockResolvedValue(check());
  const user = userEvent.setup();
  renderPay();
  await user.click(screen.getByRole("button", { name: "Pay advance ₹750" }));
  await waitFor(() => expect(paymentsApi.verify).toHaveBeenCalled());
  expect(openCheckout).not.toHaveBeenCalled();
});

test("keeps asking the server after Checkout closes, then says the payment is pending", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.mocked(paymentsApi.createOrder).mockResolvedValue(order());
  vi.mocked(openCheckout).mockResolvedValue({ kind: "dismissed" });
  vi.mocked(paymentsApi.status).mockResolvedValue(
    check({
      status: "CREATED",
      outcome: null,
      booking: { ...check().booking, status: "AWAITING_ADVANCE" },
    }),
  );
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  renderPay();
  await user.click(screen.getByRole("button", { name: "Pay advance ₹750" }));
  expect(await screen.findByText("Checking your payment with the bank…")).toBeInTheDocument();
  await act(() => vi.advanceTimersByTimeAsync(STATUS_POLL_MS * STATUS_POLLS + 100));
  expect(await screen.findByText(/do not pay again/)).toBeInTheDocument();
  expect(paymentsApi.status).toHaveBeenCalledTimes(STATUS_POLLS);
});

test("stops polling as soon as the server sees the capture", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.mocked(paymentsApi.createOrder).mockResolvedValue(order());
  vi.mocked(openCheckout).mockResolvedValue({ kind: "dismissed" });
  vi.mocked(paymentsApi.status).mockResolvedValue(check());
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const { invalidate } = renderPay();
  await user.click(screen.getByRole("button", { name: "Pay advance ₹750" }));
  await act(() => vi.advanceTimersByTimeAsync(STATUS_POLL_MS * 3));
  expect(paymentsApi.status).toHaveBeenCalledTimes(1);
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ["farmer-booking", "b1"] });
});

test("shows the server's reason on failure and uses a fresh key for the retry", async () => {
  vi.mocked(paymentsApi.createOrder)
    .mockRejectedValueOnce(
      new AxiosError("Bad gateway", "ERR_BAD_RESPONSE", undefined, undefined, {
        status: 502,
        statusText: "Bad Gateway",
        headers: {},
        config: { headers: new AxiosHeaders() },
        data: { success: false, code: "PAYMENT_GATEWAY_UNAVAILABLE", message: "x", errors: [] },
      }),
    )
    .mockResolvedValueOnce(order());
  vi.mocked(openCheckout).mockResolvedValue({
    kind: "success",
    paymentId: "pay_1",
    signature: "s",
  });
  vi.mocked(paymentsApi.verify).mockResolvedValue(
    check({ outcome: "late", booking: { ...check().booking, status: "CANCELLED" } }),
  );
  const user = userEvent.setup();
  renderPay();
  await user.click(screen.getByRole("button", { name: "Pay advance ₹750" }));
  expect(await screen.findByText(/payment service is not responding/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Pay advance ₹750" }));
  expect(await screen.findByText(/being refunded in full/)).toBeInTheDocument();
  expect(vi.mocked(paymentsApi.createOrder).mock.calls.map((c) => c[2])).toEqual([
    "key-1",
    "key-2",
  ]);
});
