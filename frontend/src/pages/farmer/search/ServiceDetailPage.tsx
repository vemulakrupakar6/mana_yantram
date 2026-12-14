import { lazy, Suspense, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Calculator as CalculatorIcon, MapPinned, Send } from "lucide-react";
import axios from "axios";
import { farmersApi } from "@/api/farmers.api";
import {
  searchApi,
  slots,
  type EstimateRequest,
  type PaymentMode,
  type ServiceDetail,
  type Slot,
} from "@/api/search.api";
import {
  ErrorState,
  FullPageLoader,
  LoadingSpinner,
  PageHeader,
  StatusBadge,
} from "@/components/common/shared";
import { FormField, SelectField } from "@/components/forms/fields";
import { PriceBreakdown } from "@/components/search/PriceBreakdown";
import { ServicePhoto } from "@/components/search/ServicePhoto";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorKey } from "@/features/auth/errors";
import { useLocalizedName } from "@/hooks/useLocalizedName";
import { useTierSummary } from "@/hooks/useTierSummary";
import type { ApiError } from "@/types/auth";
import type { Plot } from "@/types/farmer";
import { formatInr } from "@/utils/money";
import { addDaysKey, dateKeyLabel, istTime, istToday, minutesToHhmm } from "@/utils/ist";
import { bookHref } from "@/utils/booking-links";

const MapView = lazy(() => import("@/components/search/MapView"));
const paymentModes: PaymentMode[] = ["ONLINE_ADVANCE", "CASH_ON_COMPLETION"];

export function ServiceDetailPage() {
  const { t } = useTranslation();
  const { equipmentServiceId = "" } = useParams();
  const [params] = useSearchParams();
  const plotId = params.get("plotId") ?? undefined;
  const detail = useQuery({
    queryKey: ["service-detail", equipmentServiceId, plotId],
    queryFn: ({ signal }) => searchApi.detail(equipmentServiceId, plotId, signal),
    retry: false,
  });
  const plots = useQuery({
    queryKey: ["farmer-plots"],
    queryFn: ({ signal }) => farmersApi.plots(signal),
    retry: false,
  });
  const back = params.toString() ? "/farmer/search?" + backParams(params) : "/farmer/search";
  if (detail.isError)
    return (
      <div className="dashboard-content">
        <ErrorState
          title={t(
            axios.isAxiosError(detail.error) && detail.error.response?.status === 404
              ? "serviceNotFound"
              : errorKey(detail.error),
          )}
        />
        <Button asChild variant="outline">
          <Link to={back}>{t("backToResults")}</Link>
        </Button>
      </div>
    );
  if (!detail.data || !plots.data) return <FullPageLoader />;
  return <Detail service={detail.data} plots={plots.data} back={back} />;
}
/** The search page reads its own filters; keep only what it understands. */
function backParams(params: URLSearchParams) {
  const keep = new URLSearchParams();
  for (const key of ["plotId", "date", "slot", "areaAcres", "operationId"]) {
    const value = params.get(key);
    if (value) keep.set(key, value);
  }
  return keep.toString();
}

function Detail({ service, plots, back }: { service: ServiceDetail; plots: Plot[]; back: string }) {
  const { t, i18n } = useTranslation();
  const name = useLocalizedName();
  const inr = (paise: number) => formatInr(paise, i18n.language);
  const [showMap, setShowMap] = useState(false);
  const { provider, equipment, rateCard } = service;
  const place = [provider.village, provider.mandal, provider.district]
    .filter(Boolean)
    .map((p) => name(p!))
    .join(", ");
  const travel =
    rateCard.travelMode === "FLAT"
      ? t("travelText_FLAT", { amount: inr(rateCard.travelFlatPaise ?? 0) })
      : rateCard.travelMode === "PER_KM"
        ? t("travelText_PER_KM", {
            amount: inr(rateCard.travelPerKmPaise ?? 0),
            free: rateCard.freeRadiusKm,
          })
        : t("travelText_NONE");
  return (
    <div className="dashboard-content">
      <Link to={back} className="back-link">
        <ArrowLeft aria-hidden="true" size={16} />
        {t("backToResults")}
      </Link>
      <PageHeader title={provider.name} description={name(service.operation) + " · " + place}>
        <StatusBadge>{t("type_" + provider.type)}</StatusBadge>
      </PageHeader>

      <section className="panel dashboard-section" aria-labelledby="machine-title">
        <h2 id="machine-title">{t("serviceMachine")}</h2>
        {equipment.photoUrls.length > 0 && (
          <ul className="photo-strip">
            {equipment.photoUrls.map((url, i) => (
              <li key={url}>
                <ServicePhoto
                  url={url}
                  alt={t("photoNumberOf", {
                    n: i + 1,
                    name: equipment.make + " " + equipment.model,
                  })}
                />
              </li>
            ))}
          </ul>
        )}
        <dl className="account-facts">
          <div>
            <dt>{t("serviceEquipment")}</dt>
            <dd>
              {equipment.make} {equipment.model} ({equipment.year}) · {name(equipment.category)}
            </dd>
          </div>
          {equipment.capacityValue && (
            <div>
              <dt>{t("serviceCapacity")}</dt>
              <dd>
                {Number(equipment.capacityValue)} {equipment.capacityUnit}
              </dd>
            </div>
          )}
          {equipment.implements.length > 0 && (
            <div>
              <dt>{t("serviceImplements")}</dt>
              <dd>{equipment.implements.join(", ")}</dd>
            </div>
          )}
          <div>
            <dt>{t("serviceUnits")}</dt>
            <dd>{equipment.activeUnits}</dd>
          </div>
          <div>
            <dt>{t("serviceProvider")}</dt>
            <dd>
              {provider.memberSince
                ? t("memberSince", {
                    date: dateKeyLabel(provider.memberSince.slice(0, 10), i18n.language),
                  })
                : "—"}
              {" · "}
              {t("jobsCompleted", { count: provider.jobsCompleted })}
            </dd>
          </div>
          {service.distanceKm !== null && (
            <div>
              <dt>{t("serviceDistance")}</dt>
              <dd>{t("kmAway", { km: service.distanceKm })}</dd>
            </div>
          )}
        </dl>
      </section>

      <section className="panel dashboard-section" aria-labelledby="rates-title">
        <h2 id="rates-title">{t("serviceRates")}</h2>
        <dl className="account-facts">
          <div>
            <dt>{t("serviceRate")}</dt>
            <dd>
              {t("ratePer", {
                rate: inr(rateCard.ratePaise),
                unit: t("perUnit_" + rateCard.pricingBasis),
              })}
            </dd>
          </div>
          {rateCard.minChargePaise > 0 && (
            <div>
              <dt>{t("line_MINIMUM_CHARGE")}</dt>
              <dd>{inr(rateCard.minChargePaise)}</dd>
            </div>
          )}
          <div>
            <dt>{t("line_TRAVEL")}</dt>
            <dd>{travel}</dd>
          </div>
          <div>
            <dt>{t("serviceWorkRate")}</dt>
            <dd>{t("workRateValue", { rate: rateCard.workRateAcresPerHour })}</dd>
          </div>
        </dl>
      </section>

      <section className="panel dashboard-section" aria-labelledby="coverage-title">
        <h2 id="coverage-title">{t("serviceWhere")}</h2>
        {provider.coverage.mode === "RADIUS" ? (
          <p>{t("coverageRadiusText", { km: provider.coverage.radiusKm })}</p>
        ) : (
          <ul className="plain-list">
            {provider.coverage.areas.map((a, i) => (
              <li key={i}>
                {a.village
                  ? name(a.village)
                  : a.mandal
                    ? t("wholeMandal", { mandal: name(a.mandal) })
                    : ""}
              </li>
            ))}
          </ul>
        )}
        <h3>{t("workingHours")}</h3>
        <ul className="plain-list hours-list">
          {[1, 2, 3, 4, 5, 6, 7].map((weekday) => {
            const day = provider.workingHours.find((h) => h.weekday === weekday);
            return (
              <li key={weekday}>
                <span>{t("weekday_" + weekday)}</span>
                <span>
                  {day
                    ? minutesToHhmm(day.startMinute) + "–" + minutesToHhmm(day.endMinute)
                    : t("dayClosed")}
                </span>
              </li>
            );
          })}
        </ul>
        {showMap ? (
          <Suspense
            fallback={
              <div className="map-view map-loading" role="status">
                <LoadingSpinner /> {t("mapLoading")}
              </div>
            }
          >
            <MapView
              label={t("coverageMapLabel")}
              fallback={t("mapUnavailable")}
              center={provider.approxLocation}
              area={provider.coverage.circle}
              features={[
                {
                  type: "Feature",
                  geometry: {
                    type: "Point",
                    coordinates: [provider.approxLocation.lng, provider.approxLocation.lat],
                  },
                  properties: {
                    providerId: provider.id,
                    providerName: provider.name,
                    providerType: provider.type,
                    distanceKm: service.distanceKm ?? 0,
                    services: 1,
                    fromPaise: 0,
                    bestServiceId: service.equipmentServiceId,
                  },
                },
              ]}
            />
          </Suspense>
        ) : (
          <Button variant="outline" onClick={() => setShowMap(true)}>
            <MapPinned aria-hidden="true" size={16} />
            {t("showOnMap")}
          </Button>
        )}
      </section>

      <Calculator service={service} plots={plots} />
    </div>
  );
}

function Calculator({ service, plots }: { service: ServiceDetail; plots: Plot[] }) {
  const { t, i18n } = useTranslation();
  const name = useLocalizedName();
  const tierSummary = useTierSummary();
  const [params] = useSearchParams();
  const basis = service.rateCard.pricingBasis;
  const initialPlot = plots.find((p) => p.id === params.get("plotId"))?.id ?? plots[0]?.id ?? "";
  const [plotId, setPlotId] = useState(initialPlot);
  const [area, setArea] = useState(params.get("areaAcres") ?? "");
  const [hours, setHours] = useState("");
  const [days, setDays] = useState("");
  const [date, setDate] = useState(params.get("date") ?? addDaysKey(istToday(), 1));
  const [slot, setSlot] = useState<Slot>((params.get("slot") as Slot) || "MORNING");
  const [mode, setMode] = useState<PaymentMode>("ONLINE_ADVANCE");
  const build = (): EstimateRequest => ({
    equipmentServiceId: service.equipmentServiceId,
    plotId,
    areaAcres: area.trim() ? Number(area) : undefined,
    hours: basis === "HOUR" && hours.trim() ? Number(hours) : undefined,
    days: basis === "DAY" && days.trim() ? Number(days) : undefined,
    date: date || undefined,
    slot: date ? slot : undefined,
    paymentMode: mode,
  });
  // Calculated straight away when the farmer arrives from search with a plot.
  const [request, setRequest] = useState<EstimateRequest | null>(() =>
    initialPlot ? build() : null,
  );
  const estimate = useQuery({
    queryKey: ["estimate", request],
    queryFn: () => searchApi.estimate(request!),
    enabled: Boolean(request),
    retry: false,
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setRequest(build());
  };
  const plot = plots.find((p) => p.id === plotId);
  const fieldError = axios.isAxiosError<ApiError>(estimate.error)
    ? estimate.error.response?.data?.errors?.[0]
    : undefined;
  if (plots.length === 0)
    return (
      <section className="panel dashboard-section">
        <p>{t("searchNeedPlot")}</p>
        <Button asChild>
          <Link to="/farmer/plots/new">{t("addPlot")}</Link>
        </Button>
      </section>
    );
  return (
    <section className="panel dashboard-section" aria-labelledby="calc-title">
      <h2 id="calc-title">{t("calculatorTitle")}</h2>
      <form className="form-stack" onSubmit={submit} aria-labelledby="calc-title" noValidate>
        <div className="form-grid">
          <FormField id="calc-plot" label={t("searchPlot")}>
            <SelectField id="calc-plot" value={plotId} onChange={(e) => setPlotId(e.target.value)}>
              {plots.map((p) => (
                <option key={p.id} value={p.id}>
                  {t("searchPlotOption", {
                    survey: p.surveyNo,
                    village: name(p.village),
                    acres: Number(p.extentAcres),
                  })}
                </option>
              ))}
            </SelectField>
          </FormField>
          <FormField
            id="calc-area"
            label={t("searchArea")}
            hint={plot ? t("searchAreaHint", { acres: Number(plot.extentAcres) }) : undefined}
          >
            <Input
              id="calc-area"
              type="number"
              inputMode="decimal"
              min={0.01}
              step={0.01}
              value={area}
              aria-describedby="calc-area-hint"
              onChange={(e) => setArea(e.target.value)}
            />
          </FormField>
          {basis === "HOUR" && (
            <FormField id="calc-hours" label={t("calcHours")} hint={t("calcEstimatedHint")}>
              <Input
                id="calc-hours"
                type="number"
                inputMode="decimal"
                min={0.25}
                step={0.25}
                value={hours}
                aria-describedby="calc-hours-hint"
                onChange={(e) => setHours(e.target.value)}
              />
            </FormField>
          )}
          {basis === "DAY" && (
            <FormField id="calc-days" label={t("calcDays")} hint={t("calcEstimatedHint")}>
              <Input
                id="calc-days"
                type="number"
                inputMode="numeric"
                min={1}
                step={1}
                value={days}
                aria-describedby="calc-days-hint"
                onChange={(e) => setDays(e.target.value)}
              />
            </FormField>
          )}
          <FormField id="calc-date" label={t("searchDate")}>
            <Input
              id="calc-date"
              type="date"
              min={istToday()}
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </FormField>
          <FormField id="calc-slot" label={t("searchSlot")}>
            <SelectField
              id="calc-slot"
              value={slot}
              onChange={(e) => setSlot(e.target.value as Slot)}
            >
              {slots.map((s) => (
                <option key={s} value={s}>
                  {t("slot_" + s)}
                </option>
              ))}
            </SelectField>
          </FormField>
          <FormField id="calc-mode" label={t("calcPayment")}>
            <SelectField
              id="calc-mode"
              value={mode}
              onChange={(e) => setMode(e.target.value as PaymentMode)}
            >
              {paymentModes.map((m) => (
                <option key={m} value={m}>
                  {t("paymentMode_" + m)}
                </option>
              ))}
            </SelectField>
          </FormField>
        </div>
        <div className="form-actions">
          <Button
            type="submit"
            disabled={!plotId || estimate.isFetching}
            aria-busy={estimate.isFetching}
          >
            <CalculatorIcon aria-hidden="true" size={17} />
            {t("calculate")}
          </Button>
        </div>
      </form>
      <div aria-live="polite">
        {estimate.isFetching && (
          <p role="status">
            <LoadingSpinner /> {t("loading")}
          </p>
        )}
        {estimate.isError &&
          (fieldError ? (
            <p className="form-alert" role="alert">
              {fieldError.message}
            </p>
          ) : (
            <p className="form-alert" role="alert">
              {t(errorKey(estimate.error))}
            </p>
          ))}
        {estimate.data && !estimate.isFetching && (
          <div className="estimate-result">
            {estimate.data.availability && (
              <p
                className={estimate.data.availability.available ? "availability-ok" : "form-alert"}
                role="status"
              >
                {estimate.data.availability.available
                  ? t("availableAt", {
                      date: dateKeyLabel(request?.date ?? "", i18n.language),
                      from: istTime(estimate.data.availability.startsAt!, i18n.language),
                      to: istTime(estimate.data.availability.endsAt!, i18n.language),
                    })
                  : t("notAvailableAt")}
              </p>
            )}
            <p className="muted">
              {t(estimate.data.quantity.derived ? "estimateForDerived" : "estimateFor", {
                qty: estimate.data.quantity.value,
                unit: t("unit_" + estimate.data.quantity.basis),
              })}
              {" · "}
              {t("kmAway", { km: estimate.data.distanceKm })}
            </p>
            <PriceBreakdown
              price={estimate.data.price}
              basis={estimate.data.quantity.basis}
              paymentMode={estimate.data.paymentMode}
            />
            {estimate.data.cancellation && (
              <p className="muted">
                <strong>{t("cancellationTerms")}</strong>{" "}
                {tierSummary(estimate.data.cancellation.tiers)}
              </p>
            )}
            <p className="field-hint">{t("estimateNote")}</p>
            {request?.date && request.slot && estimate.data.availability?.available && (
              <div className="form-actions">
                <Button asChild>
                  <Link
                    to={bookHref(service.equipmentServiceId, {
                      plotId: request.plotId,
                      date: request.date,
                      slot: request.slot,
                      paymentMode: estimate.data.paymentMode,
                      areaAcres: request.areaAcres,
                      hours: request.hours,
                      days: request.days,
                    })}
                  >
                    <Send aria-hidden="true" size={17} />
                    {t("bkRequestBooking")}
                  </Link>
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
