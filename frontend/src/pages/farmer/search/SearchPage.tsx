import { lazy, Suspense, useMemo, useState, type FormEvent } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { List, MapPinned, Search } from "lucide-react";
import axios from "axios";
import { equipmentApi } from "@/api/equipment.api";
import { farmersApi } from "@/api/farmers.api";
import {
  providerTypes,
  searchApi,
  slots,
  type MapFeature,
  type ProviderType,
  type SearchFilters,
  type SearchResult,
  type SearchSort,
  type Slot,
} from "@/api/search.api";
import {
  EmptyState,
  ErrorState,
  FullPageLoader,
  LoadingSpinner,
  PageHeader,
  StatusBadge,
} from "@/components/common/shared";
import { FormField, SelectField } from "@/components/forms/fields";
import { ServicePhoto } from "@/components/search/ServicePhoto";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorKey } from "@/features/auth/errors";
import { useLocalizedName } from "@/hooks/useLocalizedName";
import type { ApiError } from "@/types/auth";
import type { Plot } from "@/types/farmer";
import { formatInr, rupeesToPaise } from "@/utils/money";
import { addDaysKey, dateKeyLabel, istTime, istToday } from "@/utils/ist";
import { detailHref } from "@/utils/booking-links";

const MapView = lazy(() => import("@/components/search/MapView"));
const sorts: SearchSort[] = ["recommended", "price", "distance"];
const distances = [5, 10, 25, 50];

/** Filters live in the URL, so results survive a refresh and the back button. */
function readFilters(params: URLSearchParams) {
  const number = (key: string) => {
    const value = params.get(key);
    return value === null || value === "" || Number.isNaN(Number(value))
      ? undefined
      : Number(value);
  };
  const types = (params.get("providerTypes") ?? "")
    .split(",")
    .filter((v): v is ProviderType => (providerTypes as string[]).includes(v));
  const slot = params.get("slot");
  return {
    plotId: params.get("plotId") ?? "",
    operationId: params.get("operationId") ?? "",
    categoryId: params.get("categoryId") ?? "",
    date: params.get("date") ?? "",
    slot: (slots as string[]).includes(slot ?? "") ? (slot as Slot) : "MORNING",
    areaAcres: number("areaAcres"),
    maxDistanceKm: number("maxDistanceKm"),
    maxPricePaise: number("maxPricePaise"),
    providerTypes: types,
    sort: (sorts as string[]).includes(params.get("sort") ?? "")
      ? (params.get("sort") as SearchSort)
      : "recommended",
    page: Math.max(1, number("page") ?? 1),
    view: params.get("view") === "map" ? ("map" as const) : ("list" as const),
  };
}
type Filters = ReturnType<typeof readFilters>;
const apiFilters = (f: Filters): SearchFilters => ({
  plotId: f.plotId,
  operationId: f.operationId,
  categoryId: f.categoryId || undefined,
  date: f.date,
  slot: f.slot,
  areaAcres: f.areaAcres,
  maxDistanceKm: f.maxDistanceKm,
  maxPricePaise: f.maxPricePaise,
  providerTypes: f.providerTypes.length ? f.providerTypes : undefined,
});
function toParams(f: Filters) {
  const out = new URLSearchParams();
  for (const [key, value] of Object.entries(f)) {
    if (value === undefined || value === "" || (Array.isArray(value) && value.length === 0))
      continue;
    if (key === "page" && value === 1) continue;
    if (key === "view" && value === "list") continue;
    if (key === "sort" && value === "recommended") continue;
    out.set(key, Array.isArray(value) ? value.join(",") : String(value));
  }
  return out;
}
export { detailHref };
const profileMissing = (error: unknown) =>
  axios.isAxiosError<ApiError>(error) && error.response?.data?.code === "PROFILE_REQUIRED";
const fieldErrorOf = (error: unknown) =>
  axios.isAxiosError<ApiError>(error) ? error.response?.data?.errors?.[0] : undefined;

export function SearchPage() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const filters = useMemo(() => readFilters(params), [params]);
  const plots = useQuery({
    queryKey: ["farmer-plots"],
    queryFn: ({ signal }) => farmersApi.plots(signal),
    retry: false,
  });
  const categories = useQuery({
    queryKey: ["categories"],
    queryFn: equipmentApi.categories,
    staleTime: 10 * 60_000,
  });
  if (profileMissing(plots.error)) return <Navigate to="/onboarding" replace />;
  if (plots.isError || categories.isError)
    return <ErrorState title={t("error")} retry={() => void plots.refetch()} />;
  if (!plots.data || !categories.data) return <FullPageLoader />;
  const submitted = Boolean(filters.plotId && filters.operationId && filters.date);
  const update = (next: Partial<Filters>) =>
    setParams(toParams({ ...filters, ...next }), { replace: false });
  return (
    <div className="dashboard-content">
      <PageHeader title={t("searchTitle")} description={t("searchDescription")} />
      {plots.data.length === 0 ? (
        <section className="panel dashboard-section">
          <EmptyState title={t("searchNeedPlot")} />
          <Button asChild>
            <Link to="/farmer/plots/new">{t("addPlot")}</Link>
          </Button>
        </section>
      ) : (
        <>
          <SearchForm
            key={params.toString()}
            filters={filters}
            plots={plots.data}
            categories={categories.data}
            onSubmit={(next) => update({ ...next, page: 1 })}
          />
          {submitted && <Results filters={filters} plots={plots.data} update={update} />}
        </>
      )}
    </div>
  );
}

type Category = Awaited<ReturnType<typeof equipmentApi.categories>>[number];
function SearchForm({
  filters,
  plots,
  categories,
  onSubmit,
}: {
  filters: Filters;
  plots: Plot[];
  categories: Category[];
  onSubmit: (next: Partial<Filters>) => void;
}) {
  const { t } = useTranslation();
  const name = useLocalizedName();
  const today = istToday();
  const [plotId, setPlotId] = useState(filters.plotId || plots[0].id);
  const [operationId, setOperationId] = useState(filters.operationId);
  const [categoryId, setCategoryId] = useState(filters.categoryId);
  const [date, setDate] = useState(filters.date || addDaysKey(today, 1));
  const [slot, setSlot] = useState<Slot>(filters.slot);
  const [area, setArea] = useState(
    filters.areaAcres === undefined ? "" : String(filters.areaAcres),
  );
  const [distance, setDistance] = useState(
    filters.maxDistanceKm ? String(filters.maxDistanceKm) : "",
  );
  const [maxPrice, setMaxPrice] = useState(
    filters.maxPricePaise === undefined ? "" : String(filters.maxPricePaise / 100),
  );
  const [types, setTypes] = useState<ProviderType[]>(filters.providerTypes);
  const [problem, setProblem] = useState<string | null>(null);
  const plot = plots.find((p) => p.id === plotId) ?? plots[0];
  const operations = useMemo(() => {
    const seen = new Map<string, Category["operations"][number]>();
    for (const c of categories) for (const o of c.operations) seen.set(o.id, o);
    return [...seen.values()].sort((a, b) => name(a).localeCompare(name(b)));
  }, [categories, name]);
  const offering = categories.filter((c) => c.operations.some((o) => o.id === operationId));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const areaAcres = area.trim() === "" ? undefined : Number(area);
    if (areaAcres !== undefined && !(areaAcres > 0 && areaAcres <= Number(plot.extentAcres)))
      return setProblem("searchAreaInvalid");
    const pricePaise = maxPrice.trim() === "" ? undefined : rupeesToPaise(maxPrice);
    if (pricePaise === null) return setProblem("searchPriceInvalid");
    setProblem(null);
    onSubmit({
      plotId,
      operationId,
      categoryId: offering.some((c) => c.id === categoryId) ? categoryId : "",
      date,
      slot,
      areaAcres,
      maxDistanceKm: distance ? Number(distance) : undefined,
      maxPricePaise: pricePaise,
      providerTypes: types,
    });
  };
  return (
    <form
      className="panel dashboard-section search-form"
      onSubmit={submit}
      aria-label={t("searchTitle")}
    >
      <div className="form-grid">
        <FormField id="search-plot" label={t("searchPlot")}>
          <SelectField id="search-plot" value={plotId} onChange={(e) => setPlotId(e.target.value)}>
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
        <FormField id="search-operation" label={t("searchWork")}>
          <SelectField
            id="search-operation"
            value={operationId}
            required
            onChange={(e) => setOperationId(e.target.value)}
          >
            <option value="">{t("searchChooseWork")}</option>
            {operations.map((o) => (
              <option key={o.id} value={o.id}>
                {name(o)}
              </option>
            ))}
          </SelectField>
        </FormField>
        <FormField id="search-category" label={t("searchCategory")}>
          <SelectField
            id="search-category"
            value={categoryId}
            disabled={offering.length < 2}
            onChange={(e) => setCategoryId(e.target.value)}
          >
            <option value="">{t("searchAnyCategory")}</option>
            {offering.map((c) => (
              <option key={c.id} value={c.id}>
                {name(c)}
              </option>
            ))}
          </SelectField>
        </FormField>
        <FormField id="search-date" label={t("searchDate")}>
          <Input
            id="search-date"
            type="date"
            required
            min={today}
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </FormField>
        <FormField id="search-slot" label={t("searchSlot")}>
          <SelectField
            id="search-slot"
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
        <FormField
          id="search-area"
          label={t("searchArea")}
          hint={t("searchAreaHint", { acres: Number(plot.extentAcres) })}
        >
          <Input
            id="search-area"
            type="number"
            inputMode="decimal"
            min={0.01}
            max={Number(plot.extentAcres)}
            step={0.01}
            value={area}
            aria-describedby="search-area-hint"
            onChange={(e) => setArea(e.target.value)}
          />
        </FormField>
      </div>
      <details className="search-filters" open={Boolean(distance || maxPrice || types.length)}>
        <summary>{t("searchFilters")}</summary>
        <div className="form-grid">
          <FormField id="search-distance" label={t("searchDistance")}>
            <SelectField
              id="search-distance"
              value={distance}
              onChange={(e) => setDistance(e.target.value)}
            >
              <option value="">{t("searchAnyDistance")}</option>
              {distances.map((km) => (
                <option key={km} value={km}>
                  {t("searchWithinKm", { km })}
                </option>
              ))}
            </SelectField>
          </FormField>
          <FormField id="search-max-price" label={t("searchMaxPrice")}>
            <Input
              id="search-max-price"
              inputMode="decimal"
              value={maxPrice}
              onChange={(e) => setMaxPrice(e.target.value)}
            />
          </FormField>
          <fieldset className="form-field">
            <legend>{t("providerType")}</legend>
            {providerTypes.map((type) => (
              <label key={type} className="checkbox-row">
                <input
                  type="checkbox"
                  checked={types.includes(type)}
                  onChange={(e) =>
                    setTypes(e.target.checked ? [...types, type] : types.filter((x) => x !== type))
                  }
                />
                {t("type_" + type)}
              </label>
            ))}
          </fieldset>
        </div>
      </details>
      {problem && (
        <p role="alert" className="form-alert">
          {t(problem)}
        </p>
      )}
      <div className="form-actions">
        <Button type="submit" disabled={!operationId || !date}>
          <Search aria-hidden="true" size={17} />
          {t("search")}
        </Button>
      </div>
    </form>
  );
}

function Results({
  filters,
  plots,
  update,
}: {
  filters: Filters;
  plots: Plot[];
  update: (next: Partial<Filters>) => void;
}) {
  const { t } = useTranslation();
  const query = useQuery({
    queryKey: ["search", apiFilters(filters), filters.sort, filters.page],
    queryFn: ({ signal }) =>
      searchApi.search({ ...apiFilters(filters), sort: filters.sort, page: filters.page }, signal),
    enabled: filters.view === "list",
    placeholderData: keepPreviousData,
    retry: false,
  });
  const plot = plots.find((p) => p.id === filters.plotId);
  const pages = query.data ? Math.max(1, Math.ceil(query.data.total / query.data.pageSize)) : 1;
  return (
    <section className="panel dashboard-section" aria-labelledby="results-title">
      <div className="results-toolbar">
        <h2 id="results-title">
          {t("searchResultsFor", {
            date: dateKeyLabel(filters.date),
            slot: t("slot_" + filters.slot),
          })}
        </h2>
        <div className="results-controls">
          {filters.view === "list" && (
            <label className="inline-select">
              {t("searchSort")}
              <SelectField
                value={filters.sort}
                onChange={(e) => update({ sort: e.target.value as SearchSort, page: 1 })}
              >
                {sorts.map((s) => (
                  <option key={s} value={s}>
                    {t("sort_" + s)}
                  </option>
                ))}
              </SelectField>
            </label>
          )}
          <div className="segmented" role="group" aria-label={t("searchView")}>
            <Button
              variant={filters.view === "list" ? "default" : "outline"}
              size="small"
              aria-pressed={filters.view === "list"}
              onClick={() => update({ view: "list" })}
            >
              <List aria-hidden="true" size={16} />
              {t("searchViewList")}
            </Button>
            <Button
              variant={filters.view === "map" ? "default" : "outline"}
              size="small"
              aria-pressed={filters.view === "map"}
              onClick={() => update({ view: "map" })}
            >
              <MapPinned aria-hidden="true" size={16} />
              {t("searchViewMap")}
            </Button>
          </div>
        </div>
      </div>
      {filters.view === "map" ? (
        <MapResults filters={filters} plot={plot} />
      ) : query.isError ? (
        <SearchError error={query.error} retry={() => void query.refetch()} />
      ) : !query.data ? (
        <div className="full-loader" role="status">
          <LoadingSpinner /> {t("loading")}
        </div>
      ) : query.data.items.length === 0 ? (
        <EmptyState title={t("searchNoResults")} />
      ) : (
        <>
          <p className="muted" role="status">
            {t("searchCount", { count: query.data.total })}
            {query.data.truncated && " " + t("searchTruncated")}
          </p>
          <ul className="result-list">
            {query.data.items.map((item) => (
              <ResultCard key={item.equipmentServiceId} item={item} filters={filters} />
            ))}
          </ul>
          {pages > 1 && (
            <nav className="pager" aria-label={t("pagination")}>
              <Button
                variant="outline"
                size="small"
                disabled={filters.page <= 1}
                onClick={() => update({ page: filters.page - 1 })}
              >
                {t("previous")}
              </Button>
              <span>{t("pageOf", { page: filters.page, pages, total: query.data.total })}</span>
              <Button
                variant="outline"
                size="small"
                disabled={filters.page >= pages}
                onClick={() => update({ page: filters.page + 1 })}
              >
                {t("next")}
              </Button>
            </nav>
          )}
        </>
      )}
    </section>
  );
}

function SearchError({ error, retry }: { error: unknown; retry: () => void }) {
  const { t } = useTranslation();
  const field = fieldErrorOf(error);
  if (field)
    return (
      <p className="form-alert" role="alert">
        {field.message}
      </p>
    );
  return <ErrorState title={t(errorKey(error))} retry={retry} />;
}

function ResultCard({ item, filters }: { item: SearchResult; filters: Filters }) {
  const { t, i18n } = useTranslation();
  const name = useLocalizedName();
  const inr = (paise: number) => formatInr(paise, i18n.language);
  const place = [item.provider.village, item.provider.mandal]
    .filter(Boolean)
    .map((p) => name(p!))
    .join(", ");
  const { estimate } = item;
  return (
    <li className="result-card">
      <ServicePhoto
        url={item.equipment.photoUrl}
        alt={t("photoOf", { name: item.equipment.make + " " + item.equipment.model })}
      />
      <div className="result-main">
        <h3>
          <Link to={detailHref(item.equipmentServiceId, filters)}>{item.provider.name}</Link>
        </h3>
        <p className="muted">
          {place} · {t("kmAway", { km: item.distanceKm })}
        </p>
        <p>
          {item.equipment.make} {item.equipment.model} ({item.equipment.year})
          {item.equipment.category && " · " + name(item.equipment.category)}
        </p>
        <div className="result-badges">
          <StatusBadge>{t("type_" + item.provider.type)}</StatusBadge>
          <StatusBadge tone="success">
            {t("searchWindow", {
              from: istTime(item.window.startsAt, i18n.language),
              to: istTime(item.window.endsAt, i18n.language),
            })}
          </StatusBadge>
        </div>
      </div>
      <div className="result-price">
        <span className="muted">
          {t("ratePer", {
            rate: inr(item.rateCard.ratePaise),
            unit: t("perUnit_" + item.rateCard.pricingBasis),
          })}
        </span>
        <strong>{inr(estimate.totalPaise)}</strong>
        <span className="muted">
          {t(estimate.derived ? "estimateForDerived" : "estimateFor", {
            qty: estimate.quantity,
            unit: t("unit_" + estimate.basis),
          })}
        </span>
        <Button asChild size="small" variant="outline">
          <Link
            to={detailHref(item.equipmentServiceId, filters)}
            aria-label={t("viewDetailsOf", { name: item.provider.name })}
          >
            {t("viewDetails")}
          </Link>
        </Button>
      </div>
    </li>
  );
}

function MapResults({ filters, plot }: { filters: Filters; plot: Plot | undefined }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const query = useQuery({
    queryKey: ["search-map", apiFilters(filters)],
    queryFn: ({ signal }) => searchApi.map(apiFilters(filters), signal),
    retry: false,
  });
  if (query.isError) return <SearchError error={query.error} retry={() => void query.refetch()} />;
  if (!query.data || !plot)
    return (
      <div className="full-loader" role="status">
        <LoadingSpinner /> {t("loading")}
      </div>
    );
  const center = { lat: Number(plot.latitude), lng: Number(plot.longitude) };
  const popup = (p: MapFeature["properties"]) => {
    const box = document.createElement("div");
    box.className = "map-popup";
    const title = document.createElement("strong");
    title.textContent = p.providerName;
    const facts = document.createElement("p");
    facts.textContent =
      t("kmAway", { km: p.distanceKm }) +
      " · " +
      t("mapFrom", { price: formatInr(p.fromPaise, i18n.language) }) +
      " · " +
      t("mapServices", { count: p.services });
    const open = document.createElement("button");
    open.type = "button";
    open.className = "button button-primary button-sm";
    open.textContent = t("viewDetails");
    open.addEventListener("click", () => navigate(detailHref(p.bestServiceId, filters)));
    box.append(title, facts, open);
    return box;
  };
  return (
    <>
      <p className="muted" role="status">
        {query.data.tooMany
          ? t("mapTooMany", { count: query.data.count })
          : t("searchCount", { count: query.data.count })}
      </p>
      <Suspense
        fallback={
          <div className="map-view map-loading" role="status">
            <LoadingSpinner /> {t("mapLoading")}
          </div>
        }
      >
        <MapView
          label={t("mapLabel")}
          fallback={t("mapUnavailable")}
          center={center}
          plot={{ ...center, label: t("mapYourPlot") }}
          features={query.data.features}
          popup={popup}
        />
      </Suspense>
    </>
  );
}
