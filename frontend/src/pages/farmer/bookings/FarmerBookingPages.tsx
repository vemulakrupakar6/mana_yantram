import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Send, XCircle } from "lucide-react";
import axios from "axios";
import {
  chemicalOptions,
  farmerBookingsApi,
  newIdempotencyKey,
  type Bucket,
  type ChemicalBy,
  type FarmerBooking,
} from "@/api/bookings.api";
import { farmersApi } from "@/api/farmers.api";
import { searchApi, type EstimateRequest, type PaymentMode, type Slot } from "@/api/search.api";
import {
  BookingCard,
  BookingFacts,
  BookingPayments,
  BucketTabs,
  BookingPrice,
  BookingStatusBadge,
  BookingTimeline,
  NextStep,
} from "@/components/bookings/BookingParts";
import { FarmerCompletionActions, FinalBill, JobCodePanel } from "@/components/bookings/Completion";
import { PayAdvance } from "@/components/bookings/PayAdvance";
import { CrewFact, RescheduleDialog, ReschedulePanel } from "@/components/bookings/Scheduling";
import { Pagination } from "@/components/common/DataTable";
import {
  EmptyState,
  ErrorState,
  FullPageLoader,
  LoadingSpinner,
  PageHeader,
} from "@/components/common/shared";
import { FormField, SelectField } from "@/components/forms/fields";
import { PriceBreakdown } from "@/components/search/PriceBreakdown";
import { Button } from "@/components/ui/button";
import { RemarksDialog } from "@/components/ui/remarks-dialog";
import { errorKey } from "@/features/auth/errors";
import { useLocalizedName } from "@/hooks/useLocalizedName";
import { useTierSummary } from "@/hooks/useTierSummary";
import { detailHref } from "@/utils/booking-links";
import { formatInr } from "@/utils/money";
import { dateKeyLabel, istTime } from "@/utils/ist";

const numberParam = (params: URLSearchParams, key: string) => {
  const value = params.get(key);
  return value && Number.isFinite(Number(value)) ? Number(value) : undefined;
};
const notFound = (error: unknown) => axios.isAxiosError(error) && error.response?.status === 404;

/* --------------------------------- request -------------------------------- */

/**
 * Review and send a booking request. The price shown is fetched again from the server with the
 * same inputs the booking will use; the request carries an idempotency key so a double click or a
 * retry after a dropped connection creates one booking.
 */
export function BookRequestPage() {
  const { t, i18n } = useTranslation();
  const name = useLocalizedName();
  const tierSummary = useTierSummary();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { equipmentServiceId = "" } = useParams();
  const [params] = useSearchParams();
  const request: EstimateRequest = {
    equipmentServiceId,
    plotId: params.get("plotId") ?? "",
    date: params.get("date") ?? "",
    slot: (params.get("slot") as Slot) || "MORNING",
    paymentMode: (params.get("paymentMode") as PaymentMode) || "ONLINE_ADVANCE",
    areaAcres: numberParam(params, "areaAcres"),
    hours: numberParam(params, "hours"),
    days: numberParam(params, "days"),
  };
  const estimate = useQuery({
    queryKey: ["estimate", request],
    queryFn: () => searchApi.estimate(request),
    enabled: Boolean(request.plotId && request.date),
    retry: false,
  });
  const plots = useQuery({
    queryKey: ["farmer-plots"],
    queryFn: ({ signal }) => farmersApi.plots(signal),
    retry: false,
  });
  const plot = plots.data?.find((p) => p.id === request.plotId);
  const crops = [...new Map((plot?.crops ?? []).map((c) => [c.crop.id, c.crop])).values()];
  const [cropId, setCropId] = useState("");
  const [chemicalBy, setChemicalBy] = useState<ChemicalBy>("NOT_APPLICABLE");
  const [instructions, setInstructions] = useState("");
  const [key] = useState(newIdempotencyKey);
  const create = useMutation({
    mutationFn: () =>
      farmerBookingsApi.create(
        {
          equipmentServiceId,
          plotId: request.plotId,
          date: request.date!,
          slot: request.slot!,
          paymentMode: request.paymentMode!,
          areaAcres: request.areaAcres,
          hours: request.hours,
          days: request.days,
          cropId: cropId || undefined,
          chemicalBy,
          instructions: instructions.trim() || undefined,
        },
        key,
      ),
    onSuccess: (booking) => {
      void queryClient.invalidateQueries({ queryKey: ["farmer-bookings"] });
      navigate(`/farmer/bookings/${booking.id}`, { replace: true });
    },
  });
  const back = detailHref(equipmentServiceId, {
    plotId: request.plotId,
    date: request.date ?? "",
    slot: request.slot ?? "MORNING",
    areaAcres: request.areaAcres,
  });
  if (!request.plotId || !request.date)
    return (
      <div className="dashboard-content">
        <ErrorState title={t("bkMissingDetails")} />
        <Button asChild variant="outline">
          <Link to="/farmer/search">{t("findServices")}</Link>
        </Button>
      </div>
    );
  if (estimate.isError)
    return (
      <div className="dashboard-content">
        <ErrorState title={t(errorKey(estimate.error))} retry={() => void estimate.refetch()} />
        <Button asChild variant="outline">
          <Link to={back}>{t("back")}</Link>
        </Button>
      </div>
    );
  if (!estimate.data || plots.isPending) return <FullPageLoader />;
  const e = estimate.data;
  const available = e.availability?.available === true;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (available && !create.isPending) create.mutate();
  };
  return (
    <div className="dashboard-content">
      <Link to={back} className="back-link">
        <ArrowLeft aria-hidden="true" size={16} />
        {t("back")}
      </Link>
      <PageHeader title={t("bkRequestTitle")} description={t("bkRequestIntro")} />
      <section className="panel dashboard-section" aria-labelledby="bk-review">
        <h2 id="bk-review">{t("bkReview")}</h2>
        <dl className="account-facts">
          <div>
            <dt>{t("bkWhen")}</dt>
            <dd>
              {dateKeyLabel(request.date, i18n.language)} · {t("slot_" + request.slot)}
              {available && e.availability?.startsAt && e.availability.endsAt && (
                <span className="muted">
                  {" "}
                  ({istTime(e.availability.startsAt, i18n.language)}–
                  {istTime(e.availability.endsAt, i18n.language)})
                </span>
              )}
            </dd>
          </div>
          {plot && (
            <div>
              <dt>{t("searchPlot")}</dt>
              <dd>
                {t("searchPlotOption", {
                  survey: plot.surveyNo,
                  village: name(plot.village),
                  acres: Number(plot.extentAcres),
                })}
              </dd>
            </div>
          )}
          <div>
            <dt>{t("searchArea")}</dt>
            <dd>
              {t(e.quantity.derived ? "estimateForDerived" : "estimateFor", {
                qty: e.quantity.value,
                unit: t("unit_" + e.quantity.basis),
              })}
              {" · "}
              {t("kmAway", { km: e.distanceKm })}
            </dd>
          </div>
          <div>
            <dt>{t("calcPayment")}</dt>
            <dd>{t("paymentMode_" + e.paymentMode)}</dd>
          </div>
        </dl>
        {!available && (
          <p className="form-alert" role="alert">
            {t("notAvailableAt")}
          </p>
        )}
        <PriceBreakdown price={e.price} basis={e.quantity.basis} paymentMode={e.paymentMode} />
        {e.cancellation && (
          <p className="muted">
            <strong>{t("cancellationTerms")}</strong> {tierSummary(e.cancellation.tiers)}
          </p>
        )}
        <p className="field-hint">{t("bkPriceMayChange")}</p>
      </section>

      <section className="panel dashboard-section" aria-labelledby="bk-details">
        <h2 id="bk-details">{t("bkDetails")}</h2>
        <form className="form-stack" onSubmit={submit} aria-labelledby="bk-details" noValidate>
          <div className="form-grid">
            <FormField id="bk-crop" label={t("bkCrop")}>
              <SelectField
                id="bk-crop"
                value={cropId}
                onChange={(ev) => setCropId(ev.target.value)}
              >
                <option value="">{t("bkCropNone")}</option>
                {crops.map((c) => (
                  <option key={c.id} value={c.id}>
                    {name(c)}
                  </option>
                ))}
              </SelectField>
            </FormField>
            <FormField id="bk-chemical" label={t("bkChemical")}>
              <SelectField
                id="bk-chemical"
                value={chemicalBy}
                onChange={(ev) => setChemicalBy(ev.target.value as ChemicalBy)}
              >
                {chemicalOptions.map((c) => (
                  <option key={c} value={c}>
                    {t("bkChemical_" + c)}
                  </option>
                ))}
              </SelectField>
            </FormField>
          </div>
          <FormField
            id="bk-instructions"
            label={t("bkInstructions")}
            hint={t("bkInstructionsHint")}
          >
            <textarea
              id="bk-instructions"
              className="input"
              rows={3}
              maxLength={500}
              value={instructions}
              aria-describedby="bk-instructions-hint"
              onChange={(ev) => setInstructions(ev.target.value)}
            />
          </FormField>
          {create.isError && (
            <p className="form-alert" role="alert">
              {t(errorKey(create.error))}
            </p>
          )}
          <div className="form-actions">
            <Button
              type="submit"
              disabled={!available || create.isPending}
              aria-busy={create.isPending}
            >
              {create.isPending ? <LoadingSpinner /> : <Send aria-hidden="true" size={17} />}
              {t("bkSendRequest", { amount: formatInr(e.price.totalPaise, i18n.language) })}
            </Button>
          </div>
          <p className="field-hint">
            {t(e.paymentMode === "ONLINE_ADVANCE" ? "bkAfterSendOnline" : "bkAfterSendCash")}
          </p>
        </form>
      </section>
    </div>
  );
}

/* ---------------------------------- list ---------------------------------- */

const farmerBuckets: Bucket[] = ["active", "upcoming", "inProgress", "past"];

export function FarmerBookingsPage() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const bucket = farmerBuckets.includes(params.get("bucket") as Bucket)
    ? (params.get("bucket") as Bucket)
    : "active";
  const page = Math.max(1, Number(params.get("page")) || 1);
  const list = useQuery({
    queryKey: ["farmer-bookings", bucket, page],
    queryFn: ({ signal }) => farmerBookingsApi.list({ bucket, page }, signal),
  });
  return (
    <div className="dashboard-content">
      <PageHeader title={t("myBookings")} description={t("bkFarmerListIntro")}>
        <Button asChild>
          <Link to="/farmer/search">{t("findServices")}</Link>
        </Button>
      </PageHeader>
      <BucketTabs
        buckets={farmerBuckets}
        value={bucket}
        label={t("myBookings")}
        onChange={(next) => setParams({ bucket: next }, { replace: true })}
      />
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
                <BookingCard key={item.id} item={item} href={`/farmer/bookings/${item.id}`} />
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

/* --------------------------------- detail --------------------------------- */

export function FarmerBookingDetailPage() {
  const { t } = useTranslation();
  const { bookingId = "" } = useParams();
  const booking = useQuery({
    queryKey: ["farmer-booking", bookingId],
    queryFn: ({ signal }) => farmerBookingsApi.get(bookingId, signal),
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
          <Link to="/farmer/bookings">{t("myBookings")}</Link>
        </Button>
      </div>
    );
  if (!booking.data) return <FullPageLoader />;
  return <FarmerBookingDetail booking={booking.data} />;
}

function FarmerBookingDetail({ booking }: { booking: FarmerBooking }) {
  const { t } = useTranslation();
  const name = useLocalizedName();
  const queryClient = useQueryClient();
  const [key, setKey] = useState(newIdempotencyKey);
  const [showAlternatives, setShowAlternatives] = useState(false);
  const cancel = useMutation({
    mutationFn: (reason: string) => farmerBookingsApi.cancel(booking.id, reason, key),
    onSuccess: (next) => update(next),
    // A failed cancel released its key on the server; a fresh one keeps the retry independent.
    onError: () => setKey(newIdempotencyKey()),
  });
  const can = (action: string) => booking.allowedActions.includes(action);
  const update = (next: FarmerBooking) => {
    queryClient.setQueryData(["farmer-booking", booking.id], next);
    void queryClient.invalidateQueries({ queryKey: ["farmer-bookings"] });
  };
  return (
    <div className="dashboard-content">
      <Link to="/farmer/bookings" className="back-link">
        <ArrowLeft aria-hidden="true" size={16} />
        {t("myBookings")}
      </Link>
      <PageHeader
        title={name(booking.operation) + " · " + booking.provider.name}
        description={booking.bookingNo}
      >
        <BookingStatusBadge status={booking.status} />
      </PageHeader>
      <NextStep booking={booking} side="FARMER" />
      <JobCodePanel booking={booking} />
      {booking.allowedActions.length > 0 && (
        <div className="booking-actions">
          {can("payAdvance") && <PayAdvance booking={booking} />}
          {can("payBalance") && <PayAdvance booking={booking} purpose="BALANCE" />}
          <FarmerCompletionActions booking={booking} onDone={update} />
          {can("requestReschedule") && (
            <RescheduleDialog booking={booking} side="FARMER" onDone={update} />
          )}
          {can("findAlternatives") && (
            <Button onClick={() => setShowAlternatives(true)}>{t("bkFindAlternatives")}</Button>
          )}
          {can("cancel") && (
            <RemarksDialog
              trigger={
                <Button variant="outline" disabled={cancel.isPending}>
                  <XCircle aria-hidden="true" size={17} />
                  {t("bkCancelBooking")}
                </Button>
              }
              title={t("bkCancelTitle")}
              description={t(
                booking.status === "REQUESTED" || booking.status === "AWAITING_ADVANCE"
                  ? "bkCancelFree"
                  : "bkCancelTerms",
              )}
              label={t("reason")}
              maxLength={500}
              action={t("bkCancelConfirm")}
              onConfirm={(reason) => cancel.mutate(reason)}
            />
          )}
        </div>
      )}
      {cancel.isError && (
        <p className="form-alert" role="alert">
          {t(errorKey(cancel.error))}
        </p>
      )}
      {showAlternatives && <Alternatives booking={booking} />}
      <ReschedulePanel booking={booking} side="FARMER" onDone={update} />
      <FinalBill booking={booking} />

      <section className="panel dashboard-section" aria-labelledby="bk-facts">
        <h2 id="bk-facts">{t("bkDetails")}</h2>
        <BookingFacts
          booking={booking}
          extra={
            <>
              <div>
                <dt>{t("serviceProvider")}</dt>
                <dd>
                  {booking.provider.name}
                  {booking.provider.mobile ? (
                    <>
                      {" · "}
                      <a href={"tel:+91" + booking.provider.mobile}>{booking.provider.mobile}</a>
                    </>
                  ) : (
                    <span className="muted"> · {t("bkContactLater")}</span>
                  )}
                </dd>
              </div>
              <div>
                <dt>{t("searchPlot")}</dt>
                <dd>{booking.plot.surveyNo}</dd>
              </div>
              <CrewFact booking={booking} side="FARMER" />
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

function Alternatives({ booking }: { booking: FarmerBooking }) {
  const { t, i18n } = useTranslation();
  const alternatives = useQuery({
    queryKey: ["booking-alternatives", booking.id],
    queryFn: ({ signal }) => farmerBookingsApi.alternatives(booking.id, signal),
    retry: false,
  });
  const context = {
    plotId: booking.plot.id,
    date: booking.request.date,
    slot: booking.request.slot,
    areaAcres: booking.request.areaAcres,
  };
  return (
    <section className="panel dashboard-section" aria-labelledby="bk-alt" aria-live="polite">
      <h2 id="bk-alt">{t("bkAlternatives")}</h2>
      {alternatives.isPending ? (
        <p role="status">
          <LoadingSpinner /> {t("loading")}
        </p>
      ) : alternatives.isError ? (
        <p className="form-alert" role="alert">
          {t(errorKey(alternatives.error))}
        </p>
      ) : alternatives.data.dateUnavailable || alternatives.data.items.length === 0 ? (
        <>
          <p>{t(alternatives.data.dateUnavailable ? "bkAltDatePassed" : "bkAltNone")}</p>
          <Button asChild variant="outline">
            <Link to="/farmer/search">{t("findServices")}</Link>
          </Button>
        </>
      ) : (
        <ul className="plain-list alt-list">
          {alternatives.data.items.slice(0, 5).map((item) => (
            <li key={item.equipmentServiceId}>
              <Link to={detailHref(item.equipmentServiceId, context)}>{item.provider.name}</Link>
              <span className="muted">
                {" · "}
                {t("kmAway", { km: item.distanceKm })} ·{" "}
                {formatInr(item.estimate.totalPaise, i18n.language)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
