import type { ApiResponse } from "@/types/auth";
import { api } from "./axios";
import type { BookingStatus, PaymentStatus } from "./bookings.api";

export type PaymentPurpose = "ADVANCE" | "BALANCE";
export interface PaymentOrder {
  orderId: string;
  gateway: "razorpay" | "fake";
  gatewayOrderId: string;
  /** Razorpay's public key id; the secret never leaves the server. */
  keyId: string;
  amountPaise: number;
  currency: "INR";
  purpose: "ADVANCE" | "BALANCE";
  status: "CREATED" | "PAID" | "ABANDONED";
  bookingId: string;
  bookingNo: string;
  payBy: string | null;
}
export interface PaymentCheck {
  orderId: string;
  status: "CREATED" | "PAID" | "ABANDONED";
  /** What the server did with a capture it found: confirmed, already done, refunded as late, or held. */
  outcome: "applied" | "duplicate" | "late" | "exception" | null;
  booking: {
    id: string;
    status: BookingStatus;
    paymentStatus: PaymentStatus;
    paidOnlinePaise: number;
  };
}
export interface CheckoutSuccess {
  razorpayPaymentId: string;
  razorpaySignature: string;
}

interface Labelled {
  code: string;
  nameEn: string;
  nameTe: string;
}
export interface HistoryEntry {
  kind: "PAYMENT" | "REFUND" | "CASH";
  id: string;
  amountPaise: number;
  at: string;
  /** The order purpose (payments) or the refund reason (refunds). */
  detail: string | null;
  method: string | null;
  /** Refund status, or the cash state (RECORDED, CONFIRMED, DISPUTED). */
  state: string | null;
  booking: { id: string; bookingNo: string };
  operation: Labelled;
}
export interface PaymentHistory {
  items: HistoryEntry[];
  page: number;
  pageSize: number;
  total: number;
  totals: {
    paidOnlinePaise: number;
    refundedPaise: number;
    refundPendingPaise: number;
    cashPaise: number;
  };
}
export interface EarningsJob {
  id: string;
  bookingNo: string;
  status: BookingStatus;
  paymentStatus: PaymentStatus;
  paymentMode: "ONLINE_ADVANCE" | "CASH_ON_COMPLETION";
  date: string;
  completedAt: string;
  operation: Labelled & { id: string };
  village: { id: string; nameEn: string; nameTe: string };
  farmer: { name: string };
  billedPaise: number;
  platformFeePaise: number;
  platformFeeChargedTo: "PROVIDER" | "FARMER";
  taxPaise: number;
  netPaise: number;
  onlinePaise: number;
  cashPaise: number;
  refundedPaise: number;
  outstandingPaise: number;
}
type EarningsTotals = Pick<
  EarningsJob,
  | "billedPaise"
  | "platformFeePaise"
  | "netPaise"
  | "onlinePaise"
  | "cashPaise"
  | "refundedPaise"
  | "outstandingPaise"
> & { jobs: number };
export interface ProviderEarnings {
  from: string;
  to: string;
  totals: EarningsTotals;
  items: EarningsJob[];
  page: number;
  pageSize: number;
  total: number;
  truncated: boolean;
}

const data = <T>(response: { data: ApiResponse<T> }) => response.data.data;

export const paymentsApi = {
  createOrder: async (bookingId: string, purpose: PaymentPurpose, key: string) =>
    data(
      await api.post<ApiResponse<PaymentOrder>>(
        "/payments/orders",
        { bookingId, purpose },
        { headers: { "Idempotency-Key": key } },
      ),
    ),
  verify: async (orderId: string, payload: CheckoutSuccess) =>
    data(await api.post<ApiResponse<PaymentCheck>>(`/payments/orders/${orderId}/verify`, payload)),
  status: async (orderId: string) =>
    data(await api.get<ApiResponse<PaymentCheck>>(`/payments/orders/${orderId}/status`)),
  history: async (page: number, signal?: AbortSignal) =>
    data(
      await api.get<ApiResponse<PaymentHistory>>("/payments/history", {
        params: { page },
        signal,
      }),
    ),
  earnings: async (query: { from: string; to: string; page?: number }, signal?: AbortSignal) =>
    data(
      await api.get<ApiResponse<ProviderEarnings>>("/provider/earnings", {
        params: { page: 1, ...query },
        signal,
      }),
    ),
  /** Development with the fake gateway only: stands in for Razorpay Checkout. */
  fakeCheckout: async (orderId: string) =>
    data(
      await api.post<ApiResponse<CheckoutSuccess>>(`/payments/orders/${orderId}/fake-checkout`, {}),
    ),
};
