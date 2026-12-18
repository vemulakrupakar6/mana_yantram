import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { CreditCard } from "lucide-react";
import { newIdempotencyKey, type FarmerBooking } from "@/api/bookings.api";
import {
  paymentsApi,
  type PaymentCheck,
  type PaymentOrder,
  type PaymentPurpose,
} from "@/api/payments.api";
import { LoadingSpinner } from "@/components/common/shared";
import { Button } from "@/components/ui/button";
import { errorKey } from "@/features/auth/errors";
import { openCheckout } from "@/features/payments/razorpay-checkout";
import { formatInr } from "@/utils/money";

/** After Checkout closes without a success callback, ask the server this often, this many times. */
export const STATUS_POLL_MS = 3_000;
export const STATUS_POLLS = 20;

type Phase =
  | { kind: "idle" }
  | { kind: "busy"; message: "payStarting" | "payChecking" }
  | { kind: "pending" }
  | { kind: "late" }
  | { kind: "error"; message: string };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The farmer's "Pay advance" / "Pay balance" flow: get (or reuse) the order, open Razorpay
 * Checkout, report the success to the server for verification, and if Checkout closed without one,
 * keep asking the server for about a minute. The server decides; this component only reports what
 * it says. The amount shown is the server's; the order carries the authoritative one.
 */
export function PayAdvance({
  booking,
  purpose = "ADVANCE",
}: {
  booking: FarmerBooking;
  purpose?: PaymentPurpose;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [failure, setFailure] = useState<string | null>(null);
  // One key per payment intent, created once (not on every render).
  const [firstKey] = useState(newIdempotencyKey);
  const key = useRef(firstKey);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["farmer-booking", booking.id] });
    void queryClient.invalidateQueries({ queryKey: ["farmer-bookings"] });
  };
  // Settled once the booking moves on: the advance confirms it, the balance clears what is due.
  const settled = (check: PaymentCheck) =>
    purpose === "ADVANCE"
      ? check.booking.status !== "AWAITING_ADVANCE"
      : check.booking.paymentStatus !== "BALANCE_DUE";
  const amountPaise =
    purpose === "ADVANCE" ? booking.price.advancePaise : (booking.completion?.balancePaise ?? 0);
  const finish = (check: PaymentCheck) => {
    if (check.outcome === "late") setPhase({ kind: "late" });
    else setPhase({ kind: "idle" });
    refresh();
  };
  async function poll(order: PaymentOrder) {
    setPhase({ kind: "busy", message: "payChecking" });
    for (let i = 0; i < STATUS_POLLS && alive.current; i++) {
      await sleep(STATUS_POLL_MS);
      if (!alive.current) return;
      try {
        const check = await paymentsApi.status(order.orderId);
        if (check.status === "PAID" || settled(check)) return finish(check);
      } catch {
        /* keep trying; the scheduler polls too */
      }
    }
    if (alive.current) {
      setPhase({ kind: "pending" });
      refresh();
    }
  }
  async function pay() {
    setFailure(null);
    setPhase({ kind: "busy", message: "payStarting" });
    try {
      const order = await paymentsApi.createOrder(booking.id, purpose, key.current);
      const result =
        order.gateway === "fake"
          ? await paymentsApi.fakeCheckout(order.orderId).then((r) => ({
              kind: "success" as const,
              paymentId: r.razorpayPaymentId,
              signature: r.razorpaySignature,
            }))
          : await openCheckout({
              keyId: order.keyId,
              gatewayOrderId: order.gatewayOrderId,
              amountPaise: order.amountPaise,
              currency: order.currency,
              description: t("payDescription", { bookingNo: order.bookingNo }),
              onFailure: () => setFailure(t("payFailedTryAgain")),
            });
      if (!alive.current) return;
      if (result.kind === "dismissed") return poll(order);
      setPhase({ kind: "busy", message: "payChecking" });
      const check = await paymentsApi.verify(order.orderId, {
        razorpayPaymentId: result.paymentId,
        razorpaySignature: result.signature,
      });
      if (settled(check) || check.outcome === "late") finish(check);
      else return poll(order);
    } catch (error) {
      // A new intent gets a new key; the server released the old one with the failed response.
      key.current = newIdempotencyKey();
      if (alive.current) setPhase({ kind: "error", message: t(errorKey(error)) });
    }
  }
  const busy = phase.kind === "busy";
  return (
    <div className="pay-advance" aria-live="polite">
      <Button onClick={() => void pay()} disabled={busy} aria-busy={busy}>
        {busy ? <LoadingSpinner /> : <CreditCard aria-hidden="true" size={17} />}
        {t(purpose === "ADVANCE" ? "payAdvanceNow" : "payBalanceNow", {
          amount: formatInr(amountPaise, i18n.language),
        })}
      </Button>
      {phase.kind === "busy" && (
        <p className="muted" role="status">
          {t(phase.message)}
        </p>
      )}
      {failure && (
        <p className="form-alert" role="alert">
          {failure}
        </p>
      )}
      {phase.kind === "pending" && (
        <p className="booking-next" role="status">
          {t("payPending")}
        </p>
      )}
      {phase.kind === "late" && (
        <p className="form-alert" role="alert">
          {t("payLate")}
        </p>
      )}
      {phase.kind === "error" && (
        <p className="form-alert" role="alert">
          {phase.message}
        </p>
      )}
    </div>
  );
}
