/**
 * Loads Razorpay Checkout on demand (only on the pay screen) and opens it for one order.
 * Card, UPI and bank details are entered inside Razorpay's own frame and never reach our code.
 */
const SCRIPT_URL = "https://checkout.razorpay.com/v1/checkout.js";

interface RazorpayResponse {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
}
interface RazorpayOptions {
  key: string;
  order_id: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  handler: (response: RazorpayResponse) => void;
  modal: { ondismiss: () => void; escape: boolean; confirm_close: boolean };
  theme: { color: string };
  notes?: Record<string, string>;
}
interface RazorpayInstance {
  open(): void;
  on(event: "payment.failed", handler: (response: { error?: { reason?: string } }) => void): void;
}
declare global {
  interface Window {
    Razorpay?: new (options: RazorpayOptions) => RazorpayInstance;
  }
}

let loading: Promise<void> | undefined;
export function loadCheckout(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT_URL;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      loading = undefined;
      script.remove();
      reject(new Error("Razorpay Checkout could not be loaded"));
    };
    document.head.appendChild(script);
  });
  return loading;
}

export type CheckoutResult =
  { kind: "success"; paymentId: string; signature: string } | { kind: "dismissed" };

/**
 * Opens Checkout and resolves once the farmer pays or closes it. A failed attempt inside
 * Checkout is reported through `onFailure` while Checkout stays open for another try.
 */
export async function openCheckout(input: {
  keyId: string;
  gatewayOrderId: string;
  amountPaise: number;
  currency: string;
  description: string;
  onFailure: (reason: string | undefined) => void;
}): Promise<CheckoutResult> {
  await loadCheckout();
  const Razorpay = window.Razorpay;
  if (!Razorpay) throw new Error("Razorpay Checkout is not available");
  return new Promise<CheckoutResult>((resolve) => {
    const checkout = new Razorpay({
      key: input.keyId,
      order_id: input.gatewayOrderId,
      amount: input.amountPaise,
      currency: input.currency,
      name: "Mana Yantram",
      description: input.description,
      handler: (response) =>
        resolve({
          kind: "success",
          paymentId: response.razorpay_payment_id,
          signature: response.razorpay_signature,
        }),
      modal: { ondismiss: () => resolve({ kind: "dismissed" }), escape: true, confirm_close: true },
      theme: { color: "#21633d" },
    });
    checkout.on("payment.failed", (response) => input.onFailure(response.error?.reason));
    checkout.open();
  });
}
