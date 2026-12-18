import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Banknote, CheckCircle2, ClipboardCheck, Flag, Play } from "lucide-react";
import {
  farmerBookingsApi,
  newIdempotencyKey,
  providerBookingsApi,
  type Booking,
  type Completion,
  type FarmerBooking,
  type ProviderBooking,
  type SubmitWorkInput,
} from "@/api/bookings.api";
import { useIstDateTime } from "@/components/bookings/BookingParts";
import { FormDialog } from "@/components/bookings/FormDialog";
import { FormField } from "@/components/forms/fields";
import { PriceBreakdown } from "@/components/search/PriceBreakdown";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { RemarksDialog } from "@/components/ui/remarks-dialog";
import { errorKey } from "@/features/auth/errors";
import { formatInr } from "@/utils/money";

/**
 * Execution and settlement (P5). The server decides what is allowed (`allowedActions`) and every
 * amount; these components only collect input and show what the server returned. Each write
 * carries an idempotency key, renewed after a failure so a retry is a new intent.
 */

/** A one-shot keyed write: the key survives a double click and is renewed after an error. */
function useKeyed<T, A = void>(run: (arg: A, key: string) => Promise<T>, onDone: (r: T) => void) {
  const [key, setKey] = useState(newIdempotencyKey);
  return useMutation({
    mutationFn: (arg: A) => run(arg, key),
    onSuccess: (result) => {
      setKey(newIdempotencyKey());
      onDone(result);
    },
    onError: () => setKey(newIdempotencyKey()),
  });
}

function MutationError({ error }: { error: unknown }) {
  const { t } = useTranslation();
  if (!error) return null;
  return (
    <p className="form-alert" role="alert">
      {t(errorKey(error))}
    </p>
  );
}

/* ----------------------------------- crew ----------------------------------- */

/** "Start job" for the provider or the assigned operator (offered from the booked day). */
export function StartJobButton<T>({
  run,
  onDone,
}: {
  run: (key: string) => Promise<T>;
  onDone: (result: T) => void;
}) {
  const { t } = useTranslation();
  const start = useKeyed<T>((_, key) => run(key), onDone);
  return (
    <>
      <ConfirmDialog
        trigger={
          <Button disabled={start.isPending} aria-busy={start.isPending}>
            <Play aria-hidden="true" size={17} />
            {t("bkStartJob")}
          </Button>
        }
        title={t("bkStartTitle")}
        description={t("bkStartText")}
        action={t("bkStartJob")}
        onConfirm={() => start.mutate()}
      />
      <MutationError error={start.error} />
    </>
  );
}

const unitKey = { ACRE: "bkActualAcres", HOUR: "bkActualHours", DAY: "bkActualDays" } as const;
const field = { ACRE: "actualAreaAcres", HOUR: "actualHours", DAY: "actualDays" } as const;

/**
 * The crew records the work actually done, in the booking's pricing unit, up to the limit the
 * server gives. The final bill is computed by the server from the booking's price snapshot.
 */
export function SubmitWorkDialog<T>({
  limits,
  run,
  onDone,
}: {
  limits: Completion["limits"];
  run: (input: SubmitWorkInput, key: string) => Promise<T>;
  onDone: (result: T) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(String(limits.booked));
  const [remarks, setRemarks] = useState("");
  const submit = useKeyed<T, SubmitWorkInput>(run, (result) => {
    setOpen(false);
    onDone(result);
  });
  const amount = Number(value);
  const step = limits.basis === "DAY" ? 1 : 0.01;
  const valid =
    value.trim() !== "" &&
    Number.isFinite(amount) &&
    amount > 0 &&
    amount <= limits.max &&
    (limits.basis !== "DAY" || Number.isInteger(amount)) &&
    Math.abs(amount * 100 - Math.round(amount * 100)) < 1e-6;
  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) submit.reset();
      }}
      trigger={
        <Button>
          <ClipboardCheck aria-hidden="true" size={17} />
          {t("bkSubmitWork")}
        </Button>
      }
      title={t("bkSubmitWorkTitle")}
      description={t("bkSubmitWorkText")}
      submitLabel={t("bkSubmitWork")}
      busy={submit.isPending}
      canSubmit={valid}
      error={submit.error ? t(errorKey(submit.error)) : undefined}
      onSubmit={() =>
        submit.mutate({
          [field[limits.basis]]: amount,
          ...(remarks.trim() ? { remarks: remarks.trim() } : {}),
        })
      }
    >
      <FormField
        label={t(unitKey[limits.basis])}
        id="actual-work"
        hint={t("bkActualHint", { booked: limits.booked, max: limits.max })}
        error={
          value.trim() !== "" && !valid ? t("bkActualInvalid", { max: limits.max }) : undefined
        }
      >
        <Input
          id="actual-work"
          type="number"
          inputMode="decimal"
          min={step}
          max={limits.max}
          step={step}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          required
        />
      </FormField>
      <FormField label={t("bkWorkRemarks")} id="work-remarks">
        <textarea
          id="work-remarks"
          className="input"
          rows={3}
          maxLength={1000}
          value={remarks}
          onChange={(event) => setRemarks(event.target.value)}
        />
      </FormField>
    </FormDialog>
  );
}

/** The provider records the balance received in cash; it must be the full balance. */
export function RecordCashDialog({
  booking,
  onDone,
}: {
  booking: ProviderBooking;
  onDone: (b: ProviderBooking) => void;
}) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const balance = booking.completion.balancePaise ?? 0;
  const record = useKeyed<ProviderBooking>(
    (_, key) => providerBookingsApi.recordCash(booking.id, balance, key),
    (next) => {
      setOpen(false);
      onDone(next);
    },
  );
  const amount = formatInr(balance, i18n.language);
  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) record.reset();
      }}
      trigger={
        <Button>
          <Banknote aria-hidden="true" size={17} />
          {t("bkRecordCash")}
        </Button>
      }
      title={t("bkRecordCashTitle")}
      description={t("bkRecordCashText", { amount })}
      submitLabel={t("bkRecordCashConfirm", { amount })}
      busy={record.isPending}
      error={record.error ? t(errorKey(record.error)) : undefined}
      onSubmit={() => record.mutate()}
    >
      <p className="field-hint">{t("bkRecordCashHint")}</p>
    </FormDialog>
  );
}

/* ---------------------------------- farmer ---------------------------------- */

/** Accept the work and the final bill, or dispute it; confirm or dispute the recorded cash. */
export function FarmerCompletionActions({
  booking,
  onDone,
}: {
  booking: FarmerBooking;
  onDone: (b: FarmerBooking) => void;
}) {
  const { t, i18n } = useTranslation();
  const can = (action: string) => booking.allowedActions.includes(action);
  const inr = (paise: number | null) => formatInr(paise ?? 0, i18n.language);
  const confirm = useKeyed<FarmerBooking>(
    (_, key) => farmerBookingsApi.confirmCompletion(booking.id, key),
    onDone,
  );
  const dispute = useKeyed<FarmerBooking, string>(
    (reason, key) => farmerBookingsApi.dispute(booking.id, reason, key),
    onDone,
  );
  const confirmCash = useKeyed<FarmerBooking>(
    (_, key) => farmerBookingsApi.confirmCash(booking.id, key),
    onDone,
  );
  const disputeCash = useKeyed<FarmerBooking, string>(
    (reason, key) => farmerBookingsApi.disputeCash(booking.id, reason, key),
    onDone,
  );
  const busy =
    confirm.isPending || dispute.isPending || confirmCash.isPending || disputeCash.isPending;
  const error = confirm.error ?? dispute.error ?? confirmCash.error ?? disputeCash.error;
  const c = booking.completion;
  return (
    <>
      {can("confirm") && (
        <ConfirmDialog
          trigger={
            <Button disabled={busy}>
              <CheckCircle2 aria-hidden="true" size={17} />
              {t("bkConfirmWork")}
            </Button>
          }
          title={t("bkConfirmWorkTitle")}
          description={t(
            (c.balancePaise ?? 0) > 0
              ? "bkConfirmWorkDue"
              : (c.balancePaise ?? 0) < 0
                ? "bkConfirmWorkRefund"
                : "bkConfirmWorkSettled",
            {
              total: inr(c.finalAmountPaise),
              amount: inr(Math.abs(c.balancePaise ?? 0)),
            },
          )}
          action={t("bkConfirmWork")}
          onConfirm={() => confirm.mutate()}
        />
      )}
      {can("dispute") && (
        <RemarksDialog
          trigger={
            <Button variant="outline" disabled={busy}>
              <Flag aria-hidden="true" size={17} />
              {t("bkDispute")}
            </Button>
          }
          title={t("bkDisputeTitle")}
          description={t("bkDisputeText")}
          label={t("reason")}
          minLength={10}
          maxLength={1000}
          action={t("bkDispute")}
          onConfirm={(reason) => dispute.mutate(reason)}
        />
      )}
      {can("confirmCash") && (
        <ConfirmDialog
          trigger={
            <Button disabled={busy}>
              <CheckCircle2 aria-hidden="true" size={17} />
              {t("bkConfirmCash")}
            </Button>
          }
          title={t("bkConfirmCashTitle")}
          description={t("bkConfirmCashText", { amount: inr(c.cash.collectedPaise) })}
          action={t("bkConfirmCash")}
          onConfirm={() => confirmCash.mutate()}
        />
      )}
      {can("disputeCash") && (
        <RemarksDialog
          trigger={
            <Button variant="outline" disabled={busy}>
              <Flag aria-hidden="true" size={17} />
              {t("bkDisputeCash")}
            </Button>
          }
          title={t("bkDisputeCashTitle")}
          description={t("bkDisputeCashText", { amount: inr(c.cash.collectedPaise) })}
          label={t("reason")}
          minLength={10}
          maxLength={1000}
          action={t("bkDisputeCash")}
          onConfirm={(reason) => disputeCash.mutate(reason)}
        />
      )}
      <MutationError error={error} />
    </>
  );
}

/* ----------------------------------- views ----------------------------------- */

const actualKey = { ACRE: "bkAcres", HOUR: "bkQtyHours", DAY: "bkQtyDays" } as const;

/**
 * The final bill once the work is submitted: what was done against what was booked, the priced
 * bill, what was paid and how, and what is still owed or being refunded.
 */
export function FinalBill({ booking }: { booking: Booking }) {
  const { t, i18n } = useTranslation();
  const at = useIstDateTime();
  const c = booking.completion;
  if (!c || c.finalAmountPaise === null || !c.actual || !c.finalPrice) return null;
  const inr = (paise: number) => formatInr(paise, i18n.language);
  const refundedOrPending = booking.payments.refunds
    .filter((r) => r.status !== "FAILED")
    .reduce((sum, r) => sum + r.amountPaise, 0);
  const balance = c.balancePaise ?? 0;
  return (
    <section className="panel dashboard-section final-bill" aria-labelledby="bk-final">
      <h2 id="bk-final">{t("bkFinalBill")}</h2>
      <dl className="account-facts">
        <div>
          <dt>{t("bkWorkDone")}</dt>
          <dd>
            {t(actualKey[c.actual.basis], { n: c.actual.value })}
            <span className="muted">
              {" "}
              · {t("bkWorkBooked", { qty: t(actualKey[c.limits.basis], { n: c.limits.booked }) })}
            </span>
          </dd>
        </div>
        {c.remarks && (
          <div>
            <dt>{t("bkCrewRemarks")}</dt>
            <dd className="pre-wrap">{c.remarks}</dd>
          </div>
        )}
        {c.workSubmittedAt && (
          <div>
            <dt>{t("bkWorkSubmittedAt")}</dt>
            <dd>
              <time dateTime={c.workSubmittedAt}>{at(c.workSubmittedAt)}</time>
            </dd>
          </div>
        )}
      </dl>
      <PriceBreakdown
        price={c.finalPrice}
        basis={c.actual.basis}
        paymentMode={booking.paymentMode}
        showDue={false}
      />
      <dl className="settlement">
        <div>
          <dt>{t("bkFinalTotal")}</dt>
          <dd>{inr(c.finalAmountPaise)}</dd>
        </div>
        {booking.money.paidOnlinePaise > 0 && (
          <div>
            <dt>{t("bkPaidOnline")}</dt>
            <dd>− {inr(booking.money.paidOnlinePaise - refundedOrPending)}</dd>
          </div>
        )}
        {c.cash.collectedPaise > 0 && (
          <div>
            <dt>{t(c.cash.confirmedAt ? "bkCashConfirmed" : "bkCashRecorded")}</dt>
            <dd>− {inr(c.cash.collectedPaise)}</dd>
          </div>
        )}
        <div className="settlement-total">
          <dt>{t(balance < 0 ? "bkRefundDue" : "bkBalanceDue")}</dt>
          <dd>{inr(Math.abs(balance))}</dd>
        </div>
      </dl>
      {booking.status === "WORK_SUBMITTED" && c.autoCompleteAt && (
        <p className="field-hint">{t("bkAutoCompleteAt", { time: at(c.autoCompleteAt) })}</p>
      )}
      {c.disputeReason && (
        <p className="form-alert" role="status">
          <strong>{t("bkDisputeReason")}</strong> {c.disputeReason}
        </p>
      )}
    </section>
  );
}
