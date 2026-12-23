import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Check, Navigation, X, XCircle } from "lucide-react";
import axios from "axios";
import {
  newIdempotencyKey,
  providerBookingsApi,
  type Bucket,
  type ProviderBooking,
} from "@/api/bookings.api";
import { equipmentApi } from "@/api/equipment.api";
import {
  BookingCard,
  BookingFacts,
  BookingPayments,
  BookingPrice,
  BookingStatusBadge,
  BookingTimeline,
  BucketTabs,
  NextStep,
} from "@/components/bookings/BookingParts";
import {
  FinalBill,
  JobPhotos,
  RecordCashDialog,
  StartJobButton,
  SubmitWorkDialog,
} from "@/components/bookings/Completion";
import { FormDialog } from "@/components/bookings/FormDialog";
import {
  AssignDialog,
  CrewFact,
  RescheduleDialog,
  ReschedulePanel,
} from "@/components/bookings/Scheduling";
import { Pagination } from "@/components/common/DataTable";
import { EmptyState, ErrorState, FullPageLoader, PageHeader } from "@/components/common/shared";
import { FormField, SelectField } from "@/components/forms/fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorKey } from "@/features/auth/errors";
import { useLocalizedName } from "@/hooks/useLocalizedName";
import { formatInr, rupeesToPaise } from "@/utils/money";

const notFound = (error: unknown) => axios.isAxiosError(error) && error.response?.status === 404;

/* ---------------------------------- lists --------------------------------- */

function ProviderList({
  title,
  intro,
  buckets,
}: {
  title: string;
  intro: string;
  buckets: Bucket[];
}) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const bucket = buckets.includes(params.get("bucket") as Bucket)
    ? (params.get("bucket") as Bucket)
    : buckets[0];
  const page = Math.max(1, Number(params.get("page")) || 1);
  const list = useQuery({
    queryKey: ["provider-bookings", bucket, page],
    queryFn: ({ signal }) => providerBookingsApi.list({ bucket, page }, signal),
    // New requests arrive while the page is open; the bell also polls.
    refetchInterval: bucket === "requests" ? 30_000 : false,
  });
  return (
    <div className="dashboard-content">
      <PageHeader title={title} description={intro} />
      {buckets.length > 1 && (
        <BucketTabs
          buckets={buckets}
          value={bucket}
          label={title}
          onChange={(next) => setParams({ bucket: next }, { replace: true })}
        />
      )}
      <section className="panel dashboard-section">
        {list.isPending ? (
          <FullPageLoader />
        ) : list.isError ? (
          <ErrorState title={t("error")} retry={() => void list.refetch()} />
        ) : list.data.items.length === 0 ? (
          <EmptyState title={t("bkNone_" + bucket)} />
        ) : (
          <>
            <ul className="booking-list">
              {list.data.items.map((item) => (
                <BookingCard key={item.id} item={item} href={`/provider/bookings/${item.id}`} />
              ))}
            </ul>
            <Pagination
              page={list.data.page}
              pageSize={list.data.pageSize}
              total={list.data.total}
              onChange={(next) => setParams({ bucket, page: String(next) })}
            />
          </>
        )}
      </section>
    </div>
  );
}
export function ProviderRequestsPage() {
  const { t } = useTranslation();
  return <ProviderList title={t("requests")} intro={t("bkRequestsIntro")} buckets={["requests"]} />;
}
export function ProviderBookingsPage() {
  const { t } = useTranslation();
  return (
    <ProviderList
      title={t("bookings")}
      intro={t("bkProviderListIntro")}
      buckets={["upcoming", "inProgress", "active", "past"]}
    />
  );
}

/* --------------------------------- detail --------------------------------- */

export function ProviderBookingDetailPage() {
  const { t } = useTranslation();
  const { bookingId = "" } = useParams();
  const booking = useQuery({
    queryKey: ["provider-booking", bookingId],
    queryFn: ({ signal }) => providerBookingsApi.get(bookingId, signal),
    retry: false,
  });
  if (booking.isError)
    return (
      <div className="dashboard-content">
        <ErrorState
          title={t(notFound(booking.error) ? "bkNotFound" : errorKey(booking.error))}
          retry={notFound(booking.error) ? undefined : () => void booking.refetch()}
        />
        <Button asChild variant="outline">
          <Link to="/provider/requests">{t("requests")}</Link>
        </Button>
      </div>
    );
  if (!booking.data) return <FullPageLoader />;
  return <ProviderBookingDetail booking={booking.data} />;
}

function ProviderBookingDetail({ booking }: { booking: ProviderBooking }) {
  const { t } = useTranslation();
  const name = useLocalizedName();
  const queryClient = useQueryClient();
  const update = (next: ProviderBooking) => {
    queryClient.setQueryData(["provider-booking", booking.id], next);
    void queryClient.invalidateQueries({ queryKey: ["provider-bookings"] });
  };
  const can = (action: string) => booking.allowedActions.includes(action);
  const back = booking.status === "REQUESTED" ? "/provider/requests" : "/provider/bookings";
  return (
    <div className="dashboard-content">
      <Link to={back} className="back-link">
        <ArrowLeft aria-hidden="true" size={16} />
        {t(booking.status === "REQUESTED" ? "requests" : "bookings")}
      </Link>
      <PageHeader
        title={name(booking.operation) + " · " + name(booking.place.village)}
        description={booking.bookingNo}
      >
        <BookingStatusBadge status={booking.status} />
      </PageHeader>
      <NextStep booking={booking} side="PROVIDER" />
      {booking.allowedActions.length > 0 && (
        <div className="booking-actions">
          {can("start") && (
            <StartJobButton
              run={(otp, key) => providerBookingsApi.start(booking.id, otp, key)}
              onDone={update}
            />
          )}
          {can("submitWork") && (
            <SubmitWorkDialog
              limits={booking.completion.limits}
              proof={booking.completion.proof}
              run={(input, key) => providerBookingsApi.submitWork(booking.id, input, key)}
              onDone={update}
            />
          )}
          {can("recordCash") && <RecordCashDialog booking={booking} onDone={update} />}
          {can("accept") && <AcceptDialog booking={booking} onDone={update} />}
          {can("reject") && <RejectDialog booking={booking} onDone={update} />}
          {(can("assign") || can("reassign")) && <AssignDialog booking={booking} onDone={update} />}
          {can("requestReschedule") && (
            <RescheduleDialog booking={booking} side="PROVIDER" onDone={update} />
          )}
          {can("cancel") && <ProviderCancelDialog booking={booking} onDone={update} />}
        </div>
      )}
      <ReschedulePanel booking={booking} side="PROVIDER" onDone={update} />
      <FinalBill booking={booking} />
      <JobPhotos photos={booking.completion.photos} />

      <section className="panel dashboard-section" aria-labelledby="bk-facts">
        <h2 id="bk-facts">{t("bkDetails")}</h2>
        <BookingFacts
          booking={booking}
          extra={
            <>
              <div>
                <dt>{t("bkFarmer")}</dt>
                <dd>
                  {booking.farmer.name}
                  {booking.farmer.mobile ? (
                    <>
                      {" · "}
                      <a href={"tel:+91" + booking.farmer.mobile}>{booking.farmer.mobile}</a>
                    </>
                  ) : (
                    <span className="muted"> · {t("bkContactLater")}</span>
                  )}
                </dd>
              </div>
              <div>
                <dt>{t("searchPlot")}</dt>
                <dd>
                  {booking.plot.surveyNo}
                  {booking.plot.location && (
                    <>
                      {" · "}
                      <a
                        href={booking.plot.location.directionsUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <Navigation aria-hidden="true" size={14} /> {t("bkDirections")}
                      </a>
                    </>
                  )}
                </dd>
              </div>
              {booking.reservedUnits.length > 0 && (
                <div>
                  <dt>{t("bkReservedUnit")}</dt>
                  <dd>{booking.reservedUnits[0].unit.unitLabel}</dd>
                </div>
              )}
              <CrewFact booking={booking} side="PROVIDER" />
            </>
          }
        />
      </section>
      <section className="panel dashboard-section" aria-labelledby="bk-price">
        <h2 id="bk-price">{t("priceBreakdown")}</h2>
        <BookingPrice booking={booking} />
      </section>
      <BookingPayments booking={booking} />
      <section className="panel dashboard-section" aria-labelledby="bk-history">
        <h2 id="bk-history">{t("bkHistory")}</h2>
        <BookingTimeline booking={booking} />
      </section>
    </div>
  );
}

/* --------------------------------- dialogs -------------------------------- */

/** Signed rupees ("-150", "200.50") → paise, or null. */
const signedPaise = (text: string) => {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const negative = trimmed.startsWith("-");
  const paise = rupeesToPaise(negative ? trimmed.slice(1) : trimmed.replace(/^\+/, ""));
  return paise === null ? null : negative ? -paise : paise;
};

function AcceptDialog({
  booking,
  onDone,
}: {
  booking: ProviderBooking;
  onDone: (b: ProviderBooking) => void;
}) {
  const { t, i18n } = useTranslation();
  const inr = (paise: number) => formatInr(paise, i18n.language);
  const [open, setOpen] = useState(false);
  const [adjustment, setAdjustment] = useState("");
  const [chemical, setChemical] = useState("");
  const [unitId, setUnitId] = useState("");
  const [note, setNote] = useState("");
  const [key, setKey] = useState(newIdempotencyKey);
  const units = useQuery({
    queryKey: ["equipment", booking.equipment.id],
    queryFn: ({ signal }) => equipmentApi.get(booking.equipment.id, signal),
    enabled: open,
  });
  const adjustmentPaise = signedPaise(adjustment);
  const chemicalPaise = booking.request.chemicalBy === "PROVIDER" ? signedPaise(chemical) : 0;
  const limit = booking.adjustmentLimitPaise;
  const adjustmentOk = adjustmentPaise !== null && Math.abs(adjustmentPaise) <= limit;
  const chemicalOk = chemicalPaise !== null && chemicalPaise >= 0;
  const accept = useMutation({
    mutationFn: () =>
      providerBookingsApi.accept(
        booking.id,
        {
          adjustmentPaise: adjustmentPaise ?? 0,
          chemicalPaise: chemicalPaise ?? 0,
          unitId: unitId || undefined,
          note: note.trim() || undefined,
        },
        key,
      ),
    onSuccess: (next) => {
      setOpen(false);
      onDone(next);
    },
    onError: () => setKey(newIdempotencyKey()),
  });
  const estimate = booking.price.estimate.totalPaise;
  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) accept.reset();
      }}
      trigger={
        <Button>
          <Check aria-hidden="true" size={17} />
          {t("bkAccept")}
        </Button>
      }
      title={t("bkAcceptTitle")}
      description={t(booking.paymentMode === "ONLINE_ADVANCE" ? "bkAcceptOnline" : "bkAcceptCash")}
      submitLabel={t("bkAcceptConfirm")}
      busy={accept.isPending}
      canSubmit={adjustmentOk && chemicalOk}
      error={accept.isError ? t(errorKey(accept.error)) : undefined}
      onSubmit={() => accept.mutate()}
    >
      <FormField
        id="acc-adjustment"
        label={t("bkAdjustment")}
        hint={t("bkAdjustmentHint", { limit: inr(limit), estimate: inr(estimate) })}
        error={
          adjustment && !adjustmentOk ? t("bkAdjustmentTooLarge", { limit: inr(limit) }) : undefined
        }
      >
        <Input
          id="acc-adjustment"
          inputMode="decimal"
          value={adjustment}
          placeholder="0"
          aria-describedby="acc-adjustment-hint"
          aria-invalid={Boolean(adjustment) && !adjustmentOk}
          onChange={(e) => setAdjustment(e.target.value)}
        />
      </FormField>
      {booking.request.chemicalBy === "PROVIDER" && (
        <FormField
          id="acc-chemical"
          label={t("bkChemicalCost")}
          error={chemical && !chemicalOk ? t("validation") : undefined}
        >
          <Input
            id="acc-chemical"
            inputMode="decimal"
            value={chemical}
            placeholder="0"
            aria-invalid={Boolean(chemical) && !chemicalOk}
            onChange={(e) => setChemical(e.target.value)}
          />
        </FormField>
      )}
      <FormField id="acc-unit" label={t("bkUnit")}>
        <SelectField id="acc-unit" value={unitId} onChange={(e) => setUnitId(e.target.value)}>
          <option value="">{t("bkUnitAuto")}</option>
          {units.data?.units
            .filter((u) => u.status === "ACTIVE")
            .map((u) => (
              <option key={u.id} value={u.id}>
                {u.unitLabel}
                {u.registrationNo ? " · " + u.registrationNo : ""}
              </option>
            ))}
        </SelectField>
      </FormField>
      <FormField id="acc-note" label={t("bkNoteOptional")}>
        <Input
          id="acc-note"
          maxLength={500}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </FormField>
      {adjustmentOk && chemicalOk && (adjustmentPaise !== 0 || chemicalPaise !== 0) && (
        <p className="muted" role="status">
          {t("bkNewTotalApprox", {
            amount: inr(estimate + (adjustmentPaise ?? 0) + (chemicalPaise ?? 0)),
          })}
        </p>
      )}
    </FormDialog>
  );
}

function RejectDialog({
  booking,
  onDone,
}: {
  booking: ProviderBooking;
  onDone: (b: ProviderBooking) => void;
}) {
  const { t } = useTranslation();
  const name = useLocalizedName();
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [note, setNote] = useState("");
  const reasons = useQuery({
    queryKey: ["rejection-reasons"],
    queryFn: providerBookingsApi.rejectionReasons,
    enabled: open,
    staleTime: 3_600_000,
  });
  const needsNote = code === "OTHER";
  const noteOk = note.trim().length === 0 ? !needsNote : note.trim().length >= 3;
  const reject = useMutation({
    mutationFn: () =>
      providerBookingsApi.reject(booking.id, {
        reasonCode: code,
        note: note.trim() || undefined,
      }),
    onSuccess: (next) => {
      setOpen(false);
      onDone(next);
    },
  });
  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) reject.reset();
      }}
      trigger={
        <Button variant="outline">
          <X aria-hidden="true" size={17} />
          {t("bkReject")}
        </Button>
      }
      title={t("bkRejectTitle")}
      description={t("bkRejectIntro")}
      submitLabel={t("bkRejectConfirm")}
      busy={reject.isPending}
      canSubmit={Boolean(code) && noteOk}
      error={reject.isError ? t(errorKey(reject.error)) : undefined}
      onSubmit={() => reject.mutate()}
    >
      <FormField id="rej-reason" label={t("reason")}>
        <SelectField id="rej-reason" value={code} onChange={(e) => setCode(e.target.value)}>
          <option value="">{t("bkChooseReason")}</option>
          {reasons.data?.map((r) => (
            <option key={r.code} value={r.code}>
              {name(r)}
            </option>
          ))}
        </SelectField>
      </FormField>
      <FormField
        id="rej-note"
        label={t(needsNote ? "bkRejectNote" : "bkNoteOptional")}
        error={!noteOk && note.length > 0 ? t("remarksTooShort", { min: 3 }) : undefined}
      >
        <textarea
          id="rej-note"
          className="input"
          rows={3}
          maxLength={500}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </FormField>
    </FormDialog>
  );
}

function ProviderCancelDialog({
  booking,
  onDone,
}: {
  booking: ProviderBooking;
  onDone: (b: ProviderBooking) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [weather, setWeather] = useState(false);
  const [key, setKey] = useState(newIdempotencyKey);
  const cancel = useMutation({
    mutationFn: () =>
      providerBookingsApi.cancel(booking.id, { reason: reason.trim(), weather }, key),
    onSuccess: (next) => {
      setOpen(false);
      onDone(next);
    },
    onError: () => setKey(newIdempotencyKey()),
  });
  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) cancel.reset();
      }}
      trigger={
        <Button variant="outline">
          <XCircle aria-hidden="true" size={17} />
          {t("bkCancelBooking")}
        </Button>
      }
      title={t("bkCancelTitle")}
      description={t("bkProviderCancelIntro")}
      submitLabel={t("bkCancelConfirm")}
      busy={cancel.isPending}
      canSubmit={reason.trim().length >= 3}
      error={cancel.isError ? t(errorKey(cancel.error)) : undefined}
      onSubmit={() => cancel.mutate()}
    >
      <FormField id="pc-reason" label={t("reason")}>
        <textarea
          id="pc-reason"
          className="input"
          rows={3}
          maxLength={500}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </FormField>
      <label className="checkbox-row" htmlFor="pc-weather">
        <input
          id="pc-weather"
          type="checkbox"
          checked={weather}
          onChange={(e) => setWeather(e.target.checked)}
        />
        {t("bkWeather")}
      </label>
    </FormDialog>
  );
}
