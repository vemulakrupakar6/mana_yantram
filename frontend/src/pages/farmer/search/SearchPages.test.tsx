import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { equipmentApi } from "@/api/equipment.api";
import { farmersApi } from "@/api/farmers.api";
import {
  filterParams,
  searchApi,
  type Estimate,
  type SearchResult,
  type ServiceDetail,
} from "@/api/search.api";
import { setLanguage } from "@/config/i18n";
import type { Plot } from "@/types/farmer";
import { SearchPage } from "./SearchPage";
import { ServiceDetailPage } from "./ServiceDetailPage";

vi.mock("@/api/search.api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/search.api")>();
  return {
    ...actual,
    searchApi: { search: vi.fn(), map: vi.fn(), detail: vi.fn(), estimate: vi.fn() },
  };
});
vi.mock("@/api/farmers.api", () => ({ farmersApi: { plots: vi.fn() } }));
vi.mock("@/api/equipment.api", () => ({ equipmentApi: { categories: vi.fn() } }));
vi.mock("@/api/files.api", () => ({ filesApi: { blob: vi.fn(() => new Promise(() => {})) } }));
vi.mock("@/components/search/MapView", () => ({
  default: (props: { label: string; features?: unknown[] }) => (
    <div role="region" aria-label={props.label}>
      points: {props.features?.length ?? 0}
    </div>
  ),
}));

const plot: Plot = {
  id: "p1",
  surveyNo: "12/A",
  extentAcres: "2.50",
  latitude: "17.385000",
  longitude: "78.486700",
  boundary: null,
  village: {
    id: "v1",
    lgdCode: "1",
    nameEn: "Kondapur",
    nameTe: "కొండాపూర్",
    mandalId: "m1",
    districtId: "d1",
  },
  crops: [],
  createdAt: "2026-11-01T00:00:00.000Z",
};
const result: SearchResult = {
  equipmentServiceId: "s1",
  provider: {
    id: "pr1",
    name: "Sri Rama Agro",
    type: "FPO",
    memberSince: "2026-10-01T00:00:00.000Z",
    jobsCompleted: 0,
    rating: null,
    village: { id: "v1", nameEn: "Kondapur", nameTe: "కొండాపూర్" },
    mandal: { id: "m1", nameEn: "Serilingampally", nameTe: "శేరిలింగంపల్లి" },
    district: { id: "d1", nameEn: "Rangareddy", nameTe: "రంగారెడ్డి" },
  },
  equipment: {
    id: "e1",
    make: "Mahindra",
    model: "575",
    year: 2020,
    category: { id: "c1", code: "TRACTOR", nameEn: "Tractor", nameTe: "ట్రాక్టర్" },
    photoUrl: null,
  },
  rateCard: {
    pricingBasis: "ACRE",
    ratePaise: 100_000,
    minChargePaise: 0,
    travelMode: "NONE",
    travelFlatPaise: null,
    travelPerKmPaise: null,
    freeRadiusKm: 0,
    workRateAcresPerHour: 1,
  },
  distanceKm: 2.1,
  estimate: {
    basis: "ACRE",
    quantity: 2.5,
    derived: false,
    estimatedMinutes: 150,
    totalPaise: 250_000,
  },
  window: { startsAt: "2026-12-07T00:30:00.000Z", endsAt: "2026-12-07T07:30:00.000Z" },
  freeUnits: 1,
  score: 0.7,
};
const detail: ServiceDetail = {
  equipmentServiceId: "s1",
  operation: { id: "o1", code: "PLOUGHING", nameEn: "Ploughing", nameTe: "దుక్కి" },
  rateCard: result.rateCard,
  equipment: {
    ...result.equipment,
    category: result.equipment.category!,
    capacityValue: "50.00",
    capacityUnit: "HP",
    implements: ["Rotavator"],
    photoUrls: [],
    activeUnits: 2,
  },
  provider: {
    ...result.provider,
    approxLocation: { lat: 17.4, lng: 78.5 },
    workingHours: [{ weekday: 1, startMinute: 360, endMinute: 1080 }],
    coverage: { mode: "RADIUS", radiusKm: 25, circle: null, areas: [] },
  },
  distanceKm: 2.1,
};
const estimate: Estimate = {
  equipmentServiceId: "s1",
  plotId: "p1",
  distanceKm: 2.1,
  paymentMode: "ONLINE_ADVANCE",
  rateCard: result.rateCard,
  quantity: { basis: "ACRE", value: 2.5, derived: false, estimatedMinutes: 150 },
  price: {
    lines: [
      { code: "BASE", quantityH: 250, unitPaise: 100_000, amountPaise: 250_000 },
      { code: "TAX", quantityH: null, unitPaise: null, amountPaise: 12_500 },
    ],
    basePaise: 250_000,
    travelPaise: 0,
    adjustmentPaise: 0,
    chemicalPaise: 0,
    platformFeePaise: 0,
    platformFeeChargedTo: "PROVIDER",
    taxPaise: 12_500,
    totalPaise: 262_500,
    advancePaise: 78_750,
  },
  availability: { available: true, startsAt: result.window.startsAt, endsAt: result.window.endsAt },
  cancellation: {
    ruleId: "r1",
    scope: "STATEWIDE",
    tiers: [
      { hoursBefore: 24, refundPct: 100 },
      { hoursBefore: 0, refundPct: 0 },
    ],
  },
};

beforeEach(async () => {
  // The dates below must stay inside the booking window, so the clock is pinned (only Date, so
  // timers and user-event keep working).
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-01T05:00:00Z") });
  await setLanguage("en");
  vi.resetAllMocks();
  vi.mocked(farmersApi.plots).mockResolvedValue([plot]);
  vi.mocked(equipmentApi.categories).mockResolvedValue([
    {
      id: "c1",
      code: "TRACTOR",
      nameEn: "Tractor",
      nameTe: "ట్రాక్టర్",
      requiresPilotLicence: false,
      operations: [
        {
          id: "o1",
          code: "PLOUGHING",
          nameEn: "Ploughing",
          nameTe: "దుక్కి",
          defaultPricingBasis: "ACRE",
        },
      ],
      requiredDocumentTypes: [],
    },
  ] as never);
  vi.mocked(searchApi.search).mockResolvedValue({
    items: [result],
    page: 1,
    pageSize: 20,
    total: 1,
    truncated: false,
  });
  vi.mocked(searchApi.map).mockResolvedValue({
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        geometry: { type: "Point", coordinates: [78.5, 17.4] },
        properties: {
          providerId: "pr1",
          providerName: "Sri Rama Agro",
          providerType: "FPO",
          distanceKm: 2.1,
          services: 1,
          fromPaise: 250_000,
          bestServiceId: "s1",
        },
      },
    ],
    tooMany: false,
    count: 1,
  });
  vi.mocked(searchApi.detail).mockResolvedValue(detail);
  vi.mocked(searchApi.estimate).mockResolvedValue(estimate);
});

function Where() {
  const location = useLocation();
  return <output aria-label="location">{location.pathname + location.search}</output>;
}
const renderAt = (path: string) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/farmer/search" element={<SearchPage />} />
          <Route path="/farmer/search/:equipmentServiceId" element={<ServiceDetailPage />} />
          <Route path="*" element={<p>elsewhere</p>} />
        </Routes>
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );

afterEach(() => vi.useRealTimers());

describe("search page", () => {
  test("searches from the form, keeps the filters in the URL and lists priced results", async () => {
    const user = userEvent.setup();
    renderAt("/farmer/search");
    const form = await screen.findByRole("form", { name: "Find a service" });
    expect(within(form).getByLabelText("Plot")).toHaveDisplayValue("12/A · Kondapur · 2.5 acres");
    await user.selectOptions(within(form).getByLabelText("Work"), "o1");
    await user.clear(within(form).getByLabelText("Date"));
    await user.type(within(form).getByLabelText("Date"), "2026-12-07");
    await user.selectOptions(within(form).getByLabelText("Time of day"), "MORNING");
    await user.click(within(form).getByText("More filters"));
    await user.selectOptions(within(form).getByLabelText("Distance"), "10");
    await user.click(within(form).getByLabelText("FPO"));
    await user.click(within(form).getByRole("button", { name: "Search" }));

    expect(await screen.findByRole("link", { name: "Sri Rama Agro" })).toHaveAttribute(
      "href",
      "/farmer/search/s1?plotId=p1&date=2026-12-07&slot=MORNING",
    );
    expect(searchApi.search).toHaveBeenCalledWith(
      {
        plotId: "p1",
        operationId: "o1",
        categoryId: undefined,
        date: "2026-12-07",
        slot: "MORNING",
        areaAcres: undefined,
        maxDistanceKm: 10,
        maxPricePaise: undefined,
        providerTypes: ["FPO"],
        sort: "recommended",
        page: 1,
      },
      expect.anything(),
    );
    expect(screen.getByText("₹2,500")).toBeInTheDocument();
    expect(screen.getByText("for 2.5 acres")).toBeInTheDocument();
    expect(screen.getByText(/about 2.1 km away/)).toBeInTheDocument();
    expect(screen.getByText("Services found: 1.")).toBeInTheDocument();
    expect(screen.getByLabelText("location")).toHaveTextContent(
      "plotId=p1&operationId=o1&date=2026-12-07&slot=MORNING&maxDistanceKm=10&providerTypes=FPO",
    );
  });

  test("switches to the map, which loads lazily with one point per provider", async () => {
    const user = userEvent.setup();
    renderAt("/farmer/search?plotId=p1&operationId=o1&date=2026-12-07&slot=MORNING");
    await screen.findByRole("link", { name: "Sri Rama Agro" });
    await user.click(screen.getByRole("button", { name: "Map" }));
    expect(
      await screen.findByRole("region", { name: "Map of providers near your plot" }),
    ).toHaveTextContent("points: 1");
    expect(screen.getByRole("button", { name: "Map" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText("location")).toHaveTextContent("view=map");
  });

  test("asks for a plot first, and shows the server's field message", async () => {
    vi.mocked(farmersApi.plots).mockResolvedValueOnce([]);
    const first = renderAt("/farmer/search");
    expect(await screen.findByText("Add a plot first to search for services.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Add plot" })).toHaveAttribute(
      "href",
      "/farmer/plots/new",
    );
    first.unmount();

    vi.mocked(searchApi.search).mockRejectedValue(
      Object.assign(new Error("422"), {
        isAxiosError: true,
        response: {
          status: 422,
          data: {
            code: "VALIDATION_ERROR",
            errors: [{ field: "date", message: "Choose a date from 2026-12-04 to 2027-02-01." }],
          },
        },
      }),
    );
    renderAt("/farmer/search?plotId=p1&operationId=o1&date=2026-12-03&slot=MORNING");
    expect(
      await screen.findByText("Choose a date from 2026-12-04 to 2027-02-01."),
    ).toBeInTheDocument();
  });

  test("builds query strings without empty values", () => {
    expect(
      filterParams({ plotId: "p1", categoryId: undefined, providerTypes: [], maxDistanceKm: 5 }),
    ).toEqual({ plotId: "p1", maxDistanceKm: "5" });
    expect(filterParams({ providerTypes: ["FPO", "CHC"] })).toEqual({ providerTypes: "FPO,CHC" });
  });
});

describe("service detail page", () => {
  test("shows the provider without contact details and calculates from the search context", async () => {
    const user = userEvent.setup();
    renderAt("/farmer/search/s1?plotId=p1&date=2026-12-07&slot=MORNING&operationId=o1");
    expect(await screen.findByRole("heading", { name: "Sri Rama Agro" })).toBeInTheDocument();
    expect(searchApi.detail).toHaveBeenCalledWith("s1", "p1", expect.anything());
    expect(screen.getByText("Within 25 km of their base")).toBeInTheDocument();
    expect(screen.getByText("06:00–18:00")).toBeInTheDocument();
    expect(screen.getAllByText("Closed")).toHaveLength(6);
    expect(screen.getByRole("link", { name: "Back to results" })).toHaveAttribute(
      "href",
      "/farmer/search?plotId=p1&date=2026-12-07&slot=MORNING&operationId=o1",
    );

    // Calculated on arrival with the search's plot, date and slot.
    await waitFor(() =>
      expect(searchApi.estimate).toHaveBeenCalledWith({
        equipmentServiceId: "s1",
        plotId: "p1",
        areaAcres: undefined,
        hours: undefined,
        days: undefined,
        date: "2026-12-07",
        slot: "MORNING",
        paymentMode: "ONLINE_ADVANCE",
      }),
    );
    const breakdown = await screen.findByRole("table");
    expect(within(breakdown).getByText("₹2,625")).toBeInTheDocument();
    expect(within(breakdown).getByText("2.5 acres × ₹1,000")).toBeInTheDocument();
    expect(
      screen.getByText("Pay ₹787.50 online to confirm; ₹1,837.50 after the work."),
    ).toBeInTheDocument();
    expect(screen.getByText("24 h or more: 100% · under 24 h: 0%")).toBeInTheDocument();
    expect(screen.getByText(/^Available on/)).toBeInTheDocument();

    vi.mocked(searchApi.estimate).mockResolvedValue({
      ...estimate,
      paymentMode: "CASH_ON_COMPLETION",
      cancellation: null,
      price: { ...estimate.price, advancePaise: 0 },
    });
    await user.selectOptions(screen.getByLabelText("How you will pay"), "CASH_ON_COMPLETION");
    await user.type(screen.getByLabelText("Area to work (acres)"), "1.5");
    await user.click(screen.getByRole("button", { name: "Calculate" }));
    expect(
      await screen.findByText("Pay ₹2,625 in cash when the work is done."),
    ).toBeInTheDocument();
    expect(searchApi.estimate).toHaveBeenLastCalledWith(
      expect.objectContaining({ areaAcres: 1.5, paymentMode: "CASH_ON_COMPLETION" }),
    );
    await user.click(screen.getByRole("button", { name: "Show on map" }));
    expect(
      await screen.findByRole("region", { name: "Map of the provider's service area" }),
    ).toBeInTheDocument();
  });

  test("explains a service that is no longer listed", async () => {
    vi.mocked(searchApi.detail).mockRejectedValue(
      Object.assign(new Error("404"), {
        isAxiosError: true,
        response: { status: 404, data: { code: "NOT_FOUND" } },
      }),
    );
    renderAt("/farmer/search/s9");
    expect(await screen.findByText("This service is not available any more.")).toBeInTheDocument();
  });

  test("renders Telugu", async () => {
    await setLanguage("te");
    renderAt("/farmer/search/s1?plotId=p1");
    expect(await screen.findByRole("heading", { name: "ధర లెక్కింపు" })).toBeInTheDocument();
    expect(screen.getByText("వారి కేంద్రం నుండి 25 కి.మీ. లోపు")).toBeInTheDocument();
  });
});
