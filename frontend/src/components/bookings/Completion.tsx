import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Banknote, CheckCircle2, ClipboardCheck, Flag, KeyRound, Play } from "lucide-react";
import {
  farmerBookingsApi,
  newIdempotencyKey,
  providerBookingsApi,
  type Booking,
  type Completion,
  type FarmerBooking,
  type JobOtp,
  type ProviderBooking,
  type SubmitWorkInput,
} from "@/api/bookings.api";
import type { FileRef } from "@/api/files.api";
import { useIstDateTime } from "@/components/bookings/BookingParts";
import { FormDialog } from "@/components/bookings/FormDialog";
import { FormField } from "@/components/forms/fields";
import { MultiPhotoField, Thumbnail } from "@/components/forms/MultiPhotoField";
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

const sixDigits = /^\d{6}$/;
/** The six-digit code field the farmer's code is typed into. */
function CodeField({
  id,
  label,
  hint,
  value,
  onChange,
  invalid,
}: {
  id: string;
  label: string;
  hint: string;
  value: string;
  onChange: (value: string) => void;
  invalid: boolean;
}) {
  const { t } = useTranslation();
  return (
    <FormField
      id={id}
      label={label}
      hint={hint}
      error={invalid ? t("bkJobCodeInvalid") : undefined}
    >
      <Input
        id={id}
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={6}
        value={value}
        onChange={(event) => onChange(event.target.value.replace(/\D/g, ""))}
        required
      />
    </FormField>
  );
}

/**
 * "Start job" for the provider or the assigned operator (offered from the booked day): the farmer
 * reads out the start code shown in their own app. The server checks it (and counts wrong tries);
 * the key is renewed after an error like any write.
 */
export function StartJobButton<T>({
  run,
  onDone,
}: {
  run: (otp: string, key: string) => Promise<T>;
  onDone: (result: T) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const start = useKeyed<T, string>(run, (result) => {
    setOpen(false);
    setCode("");
    onDone(result);
  });
  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          start.reset();
          setCode("");
        }
      }}
      trigger={
        <Button>
          <Play aria-hidden="true" size={17} />
          {t("bkStartJob")}
        </Button>
      }
      title={t("bkStartCodeTitle")}
      description={t("bkStartCodeText")}
      submitLabel={t("bkStartJob")}
      busy={start.isPending}
      canSubmit={sixDigits.test(code)}
      error={start.error ? t(errorKey(start.error)) : undefined}
      onSubmit={() => start.mutate(code)}
    >
      <CodeField
        id="start-code"
        label={t("bkJobCode")}
        hint={t("bkStartCodeHint")}
        value={code}
        onChange={setCode}
        invalid={code !== "" && !sixDigits.test(code)}
      />
    </FormDialog>
  );
}

const unitKey = { ACRE: "bkActualAcres", HOUR: "bkActualHours", DAY: "bkActualDays" } as const;
const field = { ACRE: "actualAreaAcres", HOUR: "actualHours", DAY: "actualDays" } as const;

/**
 * The crew records the work actually done, in the booking's pricing unit, up to the limit the
 * server gives, with before/after photos and the farmer's completion code. The final bill is
 * computed by the server from the booking's price snapshot.
 */
export function SubmitWorkDialog<T>({
  limits,
  run,
  onDone,
  proof,
}: {
  limits: Completion["limits"];
  run: (input: SubmitWorkInput, key: string) => Promise<T>;
  onDone: (result: T) => void;
  /** How many before and after photos are needed and allowed. */
  proof: Completion["proof"];
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(String(limits.booked));
  const [remarks, setRemarks] = useState("");
  const [before, setBefore] = useState<FileRef[]>([]);
  const [after, setAfter] = useState<FileRef[]>([]);
  const [code, setCode] = useState("");
  const submit = useKeyed<T, SubmitWorkInput>(run, (result) => {
    setOpen(false);
    setCode("");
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
  const proofReady =
    before.length >= proof.photosMin && after.length >= proof.photosMin && sixDigits.test(code);
  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          submit.reset();
          setCode("");
        }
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
      canSubmit={valid && proofReady}
      error={submit.error ? t(errorKey(submit.error)) : undefined}
      onSubmit={() =>
        submit.mutate({
          [field[limits.basis]]: amount,
          ...(remarks.trim() ? { remarks: remarks.trim() } : {}),
          beforePhotoIds: before.map((f) => f.id),
          afterPhotoIds: after.map((f) => f.id),
          completionOtp: code,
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
      <MultiPhotoField
        id="photos-before"
        label={t("bkPhotosBeforeLabel")}
        value={before}
        onChange={setBefore}
        max={proof.photosMax}
        purpose="JOB_PHOTO"
        tag={t("bkGeoTagOnly")}
      />
      <MultiPhotoField
        id="photos-after"
        label={t("bkPhotosAfterLabel")}
        value={after}
        onChange={setAfter}
        max={proof.photosMax}
        purpose="JOB_PHOTO"
        tag={t("bkGeoTagOnly")}
      />
      <CodeField
        id="complete-code"
        label={t("bkJobCode")}
        hint={t("bkCompleteCodeHint")}
        value={code}
        onChange={setCode}
        invalid={code !== "" && !sixDigits.test(code)}
      />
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

/**
 * The farmer's side of the codes: while an operator works the job, ask for the start code (before
 * the work) and the completion code (after it) and read it out to the operator. The code is kept in
 * this component only, and shown for as long as the page stays open.
 */
export function JobCodePanel({ booking }: { booking: FarmerBooking }) {
  const { t } = useTranslation();
  const at = useIstDateTime();
  const [shown, setShown] = useState<JobOtp | null>(null);
  const info = booking.jobOtp;
  const issue = useMutation({
    mutationFn: () => farmerBookingsApi.issueJobOtp(booking.id, info!.purpose),
    onSuccess: (result) => {
      setShown(result);
      issue.reset();
    },
  });
  if (!info) return null;
  const current = shown?.purpose === info.purpose ? shown : null;
  return (
    <section className="panel dashboard-section job-code" aria-labelledby="bk-job-code">
      <h2 id="bk-job-code">
        <KeyRound aria-hidden="true" size={18} /> {t("bkOtpTitle_" + info.purpose)}
      </h2>
      <p className="muted">{t("bkOtpText_" + info.purpose)}</p>
      {current ? (
        <>
          <p className="job-code-value" aria-label={t("bkOtpCodeLabel")}>
            {current.code}
          </p>
          <p className="field-hint">{t("bkOtpValidUntil", { time: at(current.expiresAt) })}</p>
        </>
      ) : info.activeUntil ? (
        <p className="field-hint">{t("bkOtpIssued")}</p>
      ) : null}
      {!info.canIssue ? (
        <p className="field-hint">{t("bkOtpNotYet")}</p>
      ) : (
        <Button
          variant={current ? "outline" : "default"}
          disabled={issue.isPending}
          aria-busy={issue.isPending}
          onClick={() => issue.mutate()}
        >
          {t(current || info.activeUntil ? "bkOtpNew" : "bkOtpShow")}
        </Button>
      )}
      <MutationError error={issue.error} />
    </section>
  );
}

/** The before and after photos an operator attached when closing the job. */
export function JobPhotos({ photos }: { photos: { before: FileRef[]; after: FileRef[] } }) {
  const { t } = useTranslation();
  if (photos.before.length + photos.after.length === 0) return null;
  return (
    <section className="panel dashboard-section" aria-labelledby="bk-job-photos">
      <h2 id="bk-job-photos">{t("bkJobPhotos")}</h2>
      {(["before", "after"] as const).map((kind) =>
        photos[kind].length > 0 ? (
          <div key={kind}>
            <h3>{t(kind === "before" ? "bkPhotosBefore" : "bkPhotosAfter")}</h3>
            <ul className="photo-grid">
              {photos[kind].map((file) => (
                <li key={file.id}>
                  <Thumbnail file={file} />
                </li>
              ))}
            </ul>
          </div>
        ) : null,
      )}
    </section>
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
