import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  farmerBookingsApi,
  providerBookingsApi,
  type FarmerBooking,
  type ProviderBooking,
} from "@/api/bookings.api";
import { equipmentApi } from "@/api/equipment.api";
import { farmersApi } from "@/api/farmers.api";
import { searchApi, type Estimate, type Price } from "@/api/search.api";
import { setLanguage } from "@/config/i18n";
import type { Plot } from "@/types/farmer";
import {
  BookRequestPage,
  FarmerBookingDetailPage,
} from "@/pages/farmer/bookings/FarmerBookingPages";
import { ProviderBookingDetailPage } from "@/pages/provider/bookings/ProviderBookingPages";

vi.mock("@/api/bookings.api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/bookings.api")>();
  return {
    ...actual,
    newIdempotencyKey: () => "key-0001",
    farmerBookingsApi: {
      create: vi.fn(),
      list: vi.fn(),
      get: vi.fn(),
      cancel: vi.fn(),
      alternatives: vi.fn(),
      requestReschedule: vi.fn(),
      respondReschedule: vi.fn(),
      confirmCompletion: vi.fn(),
      dispute: vi.fn(),
      confirmCash: vi.fn(),
      disputeCash: vi.fn(),
      issueJobOtp: vi.fn(),
    },
    providerBookingsApi: {
      list: vi.fn(),
      get: vi.fn(),
      accept: vi.fn(),
      reject: vi.fn(),
      cancel: vi.fn(),
      rejectionReasons: vi.fn(),
      assignOptions: vi.fn(),
      assign: vi.fn(),
      requestReschedule: vi.fn(),
      respondReschedule: vi.fn(),
      start: vi.fn(),
      submitWork: vi.fn(),
      recordCash: vi.fn(),
    },
  };
});
vi.mock("@/api/search.api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/search.api")>();
  return { ...actual, searchApi: { estimate: vi.fn() } };
});
vi.mock("@/api/farmers.api", () => ({ farmersApi: { plots: vi.fn() } }));
vi.mock("@/api/equipment.api", () => ({ equipmentApi: { get: vi.fn() } }));

const named = (id: string, en: string) => ({ id, nameEn: en, nameTe: en });
const price: Price = {
  lines: [{ code: "BASE", quantityH: 250, unitPaise: 100_000, amountPaise: 250_000 }],
  basePaise: 250_000,
  travelPaise: 0,
  adjustmentPaise: 0,
  chemicalPaise: 0,
  platformFeePaise: 0,
  platformFeeChargedTo: "PROVIDER",
  taxPaise: 0,
  totalPaise: 250_000,
  advancePaise: 75_000,
};
const plot: Plot = {
  id: "p1",
  surveyNo: "12/A",
  extentAcres: "2.50",
  latitude: "17.385",
  longitude: "78.4867",
  boundary: null,
  village: { ...named("v1", "Kondapur"), lgdCode: "1", mandalId: "m1", districtId: "d1" },
  crops: [
    {
      crop: { ...named("c1", "Paddy"), code: "PADDY" } as never,
      season: "KHARIF",
      year: 2026,
    },
  ],
  createdAt: "2026-11-01T00:00:00.000Z",
};
const estimate: Estimate = {
  equipmentServiceId: "s1",
  plotId: "p1",
  distanceKm: 2.1,
  paymentMode: "ONLINE_ADVANCE",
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
  quantity: { basis: "ACRE", value: 2.5, derived: false, estimatedMinutes: 150 },
  price,
  availability: {
    available: true,
    startsAt: "2026-12-10T00:30:00.000Z",
    endsAt: "2026-12-10T07:30:00.000Z",
  },
  cancellation: null,
};
const base = {
  id: "b1",
  bookingNo: "MY-T001-261207-00001",
  version: 1,
  status: "REQUESTED" as const,
  paymentStatus: "NOT_DUE" as const,
  paymentMode: "ONLINE_ADVANCE" as const,
  operation: { ...named("o1", "Ploughing"), code: "PLOUGHING" },
  equipment: {
    id: "e1",
    make: "Mahindra",
    model: "575",
    year: 2020,
    category: { ...named("cat", "Tractor"), code: "TRACTOR" },
  },
  crop: null,
  place: {
    village: named("v1", "Kondapur"),
    mandal: named("m1", "Serilingampally"),
    district: named("d1", "Rangareddy"),
  },
  request: {
    equipmentServiceId: "s1",
    pricingBasis: "ACRE" as const,
    areaAcres: 2.5,
    hours: null,
    days: null,
    date: "2026-12-10",
    slot: "MORNING" as const,
    chemicalBy: "NOT_APPLICABLE" as const,
    instructions: null,
  },
  schedule: [
    {
      date: "2026-12-10",
      startsAt: "2026-12-10T00:30:00.000Z",
      endsAt: "2026-12-10T07:30:00.000Z",
    },
  ],
  price: {
    estimate: price,
    confirmed: null,
    totalPaise: 250_000,
    advancePaise: 75_000,
    quantity: { basis: "ACRE" as const, value: 2.5, derived: false },
  },
  money: { paidOnlinePaise: 0, cashCollectedPaise: 0, refundedPaise: 0, cancellationFeePaise: 0 },
  cancellationTerms: null,
  distanceKm: 2.1,
  deadlines: { acceptBy: "2026-12-07T08:00:00.000Z", payBy: null },
  rejection: null,
  cancellation: null,
  timeline: [
    {
      action: "create",
      fromStatus: null,
      toStatus: "REQUESTED" as const,
      actorRole: "FARMER" as const,
      reason: null,
      createdAt: "2026-12-07T06:00:00.000Z",
    },
  ],
  payments: { transactions: [], refunds: [] },
  crew: null,
  reschedule: { pending: null, accepted: 0, max: 2, history: [] },
  completion: {
    startedAt: null,
    workSubmittedAt: null,
    completedAt: null,
    closedAt: null,
    autoCompleteAt: null,
    startableFrom: "2026-12-09T18:30:00.000Z",
    limits: { basis: "ACRE" as const, booked: 2.5, max: 3 },
    actual: null,
    remarks: null,
    proof: { photosMin: 1, photosMax: 5 },
    photos: { before: [], after: [] },
    finalPrice: null,
    finalAmountPaise: null,
    balancePaise: null,
    cash: { allowed: true, collectedPaise: 0, recordedAt: null, confirmedAt: null },
    disputeReason: null,
  },
  createdAt: "2026-12-07T06:00:00.000Z",
  updatedAt: "2026-12-07T06:00:00.000Z",
};
const farmerBooking = (over: Partial<FarmerBooking> = {}): FarmerBooking => ({
  ...base,
  allowedActions: ["cancel"],
  jobOtp: null,
  plot: { id: "p1", surveyNo: "12/A" },
  provider: { id: "pr1", name: "Sri Rama Agro", type: "FPO", mobile: null },
  ...over,
});
const providerBooking = (over: Partial<ProviderBooking> = {}): ProviderBooking => ({
  ...base,
  allowedActions: ["accept", "reject"],
  farmer: { name: "Ravi Kumar", mobile: null },
  plot: { surveyNo: "12/A", location: null },
  reservedUnits: [],
  adjustmentLimitPaise: 25_000,
  ...over,
});

function Where() {
  const location = useLocation();
  return <p data-testid="where">{location.pathname}</p>;
}
function renderAt(path: string, routePath: string, element: React.ReactNode) {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path={routePath} element={element} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(async () => {
  await setLanguage("en");
  vi.resetAllMocks();
});

describe("requesting a booking", () => {
  test("reviews the server price and sends the request once with an idempotency key", async () => {
    vi.mocked(searchApi.estimate).mockResolvedValue(estimate);
    vi.mocked(farmersApi.plots).mockResolvedValue([plot]);
    vi.mocked(farmerBookingsApi.create).mockResolvedValue(farmerBooking());
    const user = userEvent.setup();
    renderAt(
      "/farmer/book/s1?plotId=p1&date=2026-12-10&slot=MORNING&paymentMode=ONLINE_ADVANCE&areaAcres=2.5",
      "/farmer/book/:equipmentServiceId",
      <BookRequestPage />,
    );
    expect(await screen.findByRole("heading", { name: "Request a booking" })).toBeInTheDocument();
    expect(searchApi.estimate).toHaveBeenCalledWith(
      expect.objectContaining({
        plotId: "p1",
        date: "2026-12-10",
        slot: "MORNING",
        areaAcres: 2.5,
      }),
    );
    await user.selectOptions(screen.getByLabelText("Crop"), "c1");
    await user.type(screen.getByLabelText("Instructions for the provider"), "East gate");
    const send = screen.getByRole("button", { name: /Send request/ });
    await user.click(send);
    await waitFor(() =>
      expect(farmerBookingsApi.create).toHaveBeenCalledWith(
        expect.objectContaining({
          equipmentServiceId: "s1",
          plotId: "p1",
          cropId: "c1",
          chemicalBy: "NOT_APPLICABLE",
          instructions: "East gate",
          paymentMode: "ONLINE_ADVANCE",
        }),
        "key-0001",
      ),
    );
    expect(await screen.findByTestId("where")).toHaveTextContent("/farmer/bookings/b1");
  });

  test("does not let an unavailable slot be requested", async () => {
    vi.mocked(searchApi.estimate).mockResolvedValue({
      ...estimate,
      availability: { available: false, startsAt: null, endsAt: null },
    });
    vi.mocked(farmersApi.plots).mockResolvedValue([plot]);
    renderAt(
      "/farmer/book/s1?plotId=p1&date=2026-12-10&slot=MORNING",
      "/farmer/book/:equipmentServiceId",
      <BookRequestPage />,
    );
    expect(await screen.findByRole("button", { name: /Send request/ })).toBeDisabled();
  });
});

describe("farmer booking detail", () => {
  test("shows what happens next and cancels with a reason", async () => {
    vi.mocked(farmerBookingsApi.get).mockResolvedValue(farmerBooking());
    vi.mocked(farmerBookingsApi.cancel).mockResolvedValue(
      farmerBooking({
        status: "CANCELLED",
        allowedActions: [],
        cancellation: {
          byRole: "FARMER",
          reason: "Plans changed",
          at: "2026-12-07T07:00:00.000Z",
          weatherWaiver: false,
        },
      }),
    );
    const user = userEvent.setup();
    renderAt("/farmer/bookings/b1", "/farmer/bookings/:bookingId", <FarmerBookingDetailPage />);
    expect(await screen.findByText(/Waiting for the provider to answer/)).toBeInTheDocument();
    expect(screen.getByText(/shown once the booking is confirmed/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel booking" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(/no cancellation charge/)).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText("Reason"), "Plans changed");
    await user.click(within(dialog).getByRole("button", { name: "Cancel booking" }));
    await waitFor(() =>
      expect(farmerBookingsApi.cancel).toHaveBeenCalledWith("b1", "Plans changed", "key-0001"),
    );
    expect(await screen.findByText("Cancelled by the Farmer.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancel booking" })).not.toBeInTheDocument();
  });

  test("offers other providers after a rejection", async () => {
    vi.mocked(farmerBookingsApi.get).mockResolvedValue(
      farmerBooking({
        status: "REJECTED",
        allowedActions: ["findAlternatives"],
        rejection: {
          reason: { code: "BUSY_ON_DATE", nameEn: "Busy on that date", nameTe: "ఆ రోజు ఖాళీ లేదు" },
          note: null,
        },
      }),
    );
    vi.mocked(farmerBookingsApi.alternatives).mockResolvedValue({
      items: [
        {
          equipmentServiceId: "s2",
          provider: { name: "Lakshmi Agro" },
          distanceKm: 3.4,
          estimate: { totalPaise: 240_000 },
        } as never,
      ],
      page: 1,
      pageSize: 20,
      total: 1,
      truncated: false,
      dateUnavailable: false,
    });
    const user = userEvent.setup();
    renderAt("/farmer/bookings/b1", "/farmer/bookings/:bookingId", <FarmerBookingDetailPage />);
    expect(
      await screen.findByText("The provider declined: Busy on that date."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Find other providers" }));
    const link = await screen.findByRole("link", { name: "Lakshmi Agro" });
    expect(link).toHaveAttribute(
      "href",
      "/farmer/search/s2?plotId=p1&date=2026-12-10&slot=MORNING&areaAcres=2.5",
    );
  });
});

describe("provider booking detail", () => {
  test("hides the farmer's contact on a request and accepts within the price tolerance", async () => {
    vi.mocked(providerBookingsApi.get).mockResolvedValue(providerBooking());
    vi.mocked(equipmentApi.get).mockResolvedValue({
      units: [
        { id: "u1", unitLabel: "Unit 1", registrationNo: null, droneUin: null, status: "ACTIVE" },
        { id: "u2", unitLabel: "Unit 2", registrationNo: null, droneUin: null, status: "INACTIVE" },
      ],
    } as never);
    vi.mocked(providerBookingsApi.accept).mockResolvedValue(
      providerBooking({
        status: "AWAITING_ADVANCE",
        allowedActions: ["cancel"],
        deadlines: { acceptBy: base.deadlines.acceptBy, payBy: "2026-12-07T10:00:00.000Z" },
      }),
    );
    const user = userEvent.setup();
    renderAt(
      "/provider/bookings/b1",
      "/provider/bookings/:bookingId",
      <ProviderBookingDetailPage />,
    );
    expect(await screen.findByText(/Accept or decline this request by/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Directions/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Accept" }));
    const dialog = await screen.findByRole("alertdialog");
    const submit = within(dialog).getByRole("button", { name: "Accept request" });
    await user.type(within(dialog).getByLabelText("Price adjustment (₹)"), "300");
    expect(within(dialog).getByRole("alert")).toHaveTextContent(/up to ₹250 either way/);
    expect(submit).toBeDisabled();
    await user.clear(within(dialog).getByLabelText("Price adjustment (₹)"));
    await user.type(within(dialog).getByLabelText("Price adjustment (₹)"), "-200");
    expect(within(dialog).getByText("New total about ₹2,300.")).toBeInTheDocument();
    // Only active units are offered.
    const unit = within(dialog).getByLabelText("Unit to send");
    expect(within(unit).queryByRole("option", { name: "Unit 2" })).not.toBeInTheDocument();
    await user.selectOptions(unit, "u1");
    await user.click(submit);
    await waitFor(() =>
      expect(providerBookingsApi.accept).toHaveBeenCalledWith(
        "b1",
        { adjustmentPaise: -20_000, chemicalPaise: 0, unitId: "u1", note: undefined },
        "key-0001",
      ),
    );
    expect(await screen.findByText(/Waiting for the farmer's advance/)).toBeInTheDocument();
  });

  test("declines with a listed reason, asking for a note when the reason is Other", async () => {
    vi.mocked(providerBookingsApi.get).mockResolvedValue(providerBooking());
    vi.mocked(providerBookingsApi.rejectionReasons).mockResolvedValue([
      { code: "BUSY_ON_DATE", nameEn: "Busy on that date", nameTe: "ఆ రోజు ఖాళీ లేదు" },
      { code: "OTHER", nameEn: "Other", nameTe: "ఇతర" },
    ]);
    vi.mocked(providerBookingsApi.reject).mockResolvedValue(
      providerBooking({ status: "REJECTED", allowedActions: [] }),
    );
    const user = userEvent.setup();
    renderAt(
      "/provider/bookings/b1",
      "/provider/bookings/:bookingId",
      <ProviderBookingDetailPage />,
    );
    await user.click(await screen.findByRole("button", { name: "Decline" }));
    const dialog = await screen.findByRole("alertdialog");
    const submit = within(dialog).getByRole("button", { name: "Decline request" });
    expect(submit).toBeDisabled();
    await within(dialog).findByRole("option", { name: "Other" });
    await user.selectOptions(within(dialog).getByLabelText("Reason"), "OTHER");
    expect(submit).toBeDisabled();
    await user.type(within(dialog).getByLabelText("Explain the reason"), "Tyre puncture");
    await user.click(submit);
    await waitFor(() =>
      expect(providerBookingsApi.reject).toHaveBeenCalledWith("b1", {
        reasonCode: "OTHER",
        note: "Tyre puncture",
      }),
    );
  });

  test("shows contact and directions once confirmed", async () => {
    vi.mocked(providerBookingsApi.get).mockResolvedValue(
      providerBooking({
        status: "CONFIRMED",
        allowedActions: ["cancel"],
        farmer: { name: "Ravi Kumar", mobile: "9876543210" },
        plot: {
          surveyNo: "12/A",
          location: {
            lat: 17.385,
            lng: 78.4867,
            directionsUrl: "https://www.google.com/maps/dir/?api=1&destination=17.385,78.4867",
          },
        },
        reservedUnits: [
          {
            startsAt: base.schedule[0].startsAt,
            endsAt: base.schedule[0].endsAt,
            selfOperated: false,
            unit: { id: "u1", unitLabel: "Unit 1" },
            operator: null,
          },
        ],
      }),
    );
    renderAt(
      "/provider/bookings/b1",
      "/provider/bookings/:bookingId",
      <ProviderBookingDetailPage />,
    );
    expect(await screen.findByRole("link", { name: "9876543210" })).toHaveAttribute(
      "href",
      "tel:+919876543210",
    );
    expect(screen.getByRole("link", { name: /Directions/ })).toHaveAttribute(
      "href",
      expect.stringContaining("destination=17.385,78.4867"),
    );
    expect(screen.getByText("Unit 1")).toBeInTheDocument();
  });
});

describe("scheduling", () => {
  const unit = {
    startsAt: base.schedule[0].startsAt,
    endsAt: base.schedule[0].endsAt,
    selfOperated: false,
    unit: { id: "u1", unitLabel: "Unit 1" },
    operator: null,
  };

  test("the provider assigns a free operator; busy ones cannot be chosen", async () => {
    const confirmed = providerBooking({
      status: "CONFIRMED",
      allowedActions: ["cancel", "assign", "requestReschedule"],
      reservedUnits: [unit],
    });
    vi.mocked(providerBookingsApi.get).mockResolvedValue(confirmed);
    vi.mocked(providerBookingsApi.assignOptions).mockResolvedValue({
      current: { unitId: "u1", operatorId: null, selfOperated: false },
      units: [
        { id: "u1", unitLabel: "Unit 1", registrationNo: null, free: true },
        { id: "u2", unitLabel: "Unit 2", registrationNo: null, free: false },
      ],
      operators: [
        { id: "op1", fullName: "Venkat", busy: false },
        { id: "op2", fullName: "Suresh", busy: true },
      ],
    });
    vi.mocked(providerBookingsApi.assign).mockResolvedValue({
      ...confirmed,
      status: "SCHEDULED",
      allowedActions: ["cancel", "reassign", "requestReschedule"],
      crew: { selfOperated: false, operator: { id: "op1", name: "Venkat", mobile: "9876543210" } },
    });
    const user = userEvent.setup();
    renderAt(
      "/provider/bookings/b1",
      "/provider/bookings/:bookingId",
      <ProviderBookingDetailPage />,
    );
    expect(await screen.findByText(/Assign an operator \(or yourself\)/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Assign operator" }));
    const dialog = await screen.findByRole("alertdialog");
    const crew = within(dialog).getByLabelText("Operator");
    await waitFor(() => expect(crew).toBeEnabled());
    expect(within(dialog).getByRole("option", { name: /Suresh/ })).toBeDisabled();
    expect(within(dialog).getByRole("option", { name: /Unit 2/ })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Save" })).toBeDisabled();
    await user.selectOptions(crew, "op1");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(providerBookingsApi.assign).toHaveBeenCalledWith(
        "b1",
        { operatorId: "op1" },
        "key-0001",
      ),
    );
    expect(await screen.findByRole("button", { name: "Change operator or unit" })).toBeVisible();
    expect(screen.getByRole("link", { name: "9876543210" })).toHaveAttribute(
      "href",
      "tel:+919876543210",
    );
  });

  test("the farmer asks for another date", async () => {
    const booking = farmerBooking({
      status: "CONFIRMED",
      allowedActions: ["cancel", "requestReschedule"],
    });
    vi.mocked(farmerBookingsApi.get).mockResolvedValue(booking);
    vi.mocked(farmerBookingsApi.requestReschedule).mockResolvedValue(booking);
    const user = userEvent.setup();
    renderAt("/farmer/bookings/b1", "/farmer/bookings/:bookingId", <FarmerBookingDetailPage />);
    await user.click(await screen.findByRole("button", { name: "Ask for another date" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByLabelText("New date")).toHaveValue("2026-12-11");
    await user.selectOptions(within(dialog).getByLabelText("New slot"), "AFTERNOON");
    await user.type(within(dialog).getByLabelText("Reason"), "Family function");
    await user.click(within(dialog).getByRole("button", { name: "Send request" }));
    await waitFor(() =>
      expect(farmerBookingsApi.requestReschedule).toHaveBeenCalledWith(
        "b1",
        { date: "2026-12-11", slot: "AFTERNOON", reason: "Family function", weather: false },
        "key-0001",
      ),
    );
  });

  test("the farmer answers the provider's request", async () => {
    const booking = farmerBooking({
      status: "SCHEDULED",
      allowedActions: ["cancel", "respondReschedule"],
      reschedule: {
        pending: {
          id: "r1",
          requestedBy: "PROVIDER",
          mine: false,
          from: { date: "2026-12-10", slot: "MORNING" },
          to: { date: "2026-12-11", slot: "AFTERNOON" },
          reason: "Rain expected",
          weather: true,
          status: "PENDING",
          expiresAt: "2026-12-08T06:00:00.000Z",
          respondedAt: null,
          responseNote: null,
          createdAt: "2026-12-07T06:00:00.000Z",
        },
        accepted: 0,
        max: 2,
        history: [],
      },
    });
    vi.mocked(farmerBookingsApi.get).mockResolvedValue(booking);
    vi.mocked(farmerBookingsApi.respondReschedule).mockResolvedValue({
      ...booking,
      allowedActions: ["cancel"],
      reschedule: { ...booking.reschedule, pending: null, accepted: 1 },
    });
    const user = userEvent.setup();
    renderAt("/farmer/bookings/b1", "/farmer/bookings/:bookingId", <FarmerBookingDetailPage />);
    const panel = (
      await screen.findByRole("heading", { name: "Request for another date" })
    ).closest("section")!;
    expect(within(panel).getByText("The provider asks to move this booking.")).toBeVisible();
    expect(within(panel).getByText("Rain expected")).toBeVisible();
    await user.click(within(panel).getByRole("button", { name: "Accept new date" }));
    await waitFor(() =>
      expect(farmerBookingsApi.respondReschedule).toHaveBeenCalledWith(
        "b1",
        "r1",
        { accept: true },
        "key-0001",
      ),
    );
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Request for another date" })).toBeNull(),
    );
  });
});

describe("completion and settlement", () => {
  const finalPrice: Price = {
    ...price,
    lines: [{ code: "BASE", quantityH: 300, unitPaise: 100_000, amountPaise: 300_000 }],
    basePaise: 300_000,
    totalPaise: 300_000,
  };
  const submitted = {
    status: "WORK_SUBMITTED" as const,
    completion: {
      ...base.completion,
      startedAt: "2026-12-10T01:00:00.000Z",
      workSubmittedAt: "2026-12-10T05:00:00.000Z",
      actual: { basis: "ACRE" as const, value: 3 },
      remarks: "Extra corner ploughed",
      finalPrice,
      finalAmountPaise: 300_000,
      balancePaise: 300_000,
    },
  };
  const completed = (over: Partial<FarmerBooking["completion"]> = {}) => ({
    ...submitted,
    status: "COMPLETED" as const,
    paymentStatus: "BALANCE_DUE" as const,
    completion: { ...submitted.completion, completedAt: "2026-12-10T06:00:00.000Z", ...over },
  });

  test("the farmer checks the final bill and confirms the work", async () => {
    vi.mocked(farmerBookingsApi.get).mockResolvedValue(
      farmerBooking({ ...submitted, allowedActions: ["confirm", "dispute"] }),
    );
    vi.mocked(farmerBookingsApi.confirmCompletion).mockResolvedValue(
      farmerBooking({ ...completed(), allowedActions: ["payBalance"] }),
    );
    const user = userEvent.setup();
    renderAt("/farmer/bookings/b1", "/farmer/bookings/:bookingId", <FarmerBookingDetailPage />);
    const bill = (await screen.findByRole("heading", { name: "Final bill" })).closest("section")!;
    expect(within(bill).getByText("3 acres")).toBeVisible();
    expect(within(bill).getByText(/booked 2.5 acres/)).toBeVisible();
    expect(within(bill).getByText("Extra corner ploughed")).toBeVisible();
    expect(screen.getByText(/Check the final bill below/)).toBeVisible();

    // A dispute needs a real reason.
    await user.click(screen.getByRole("button", { name: "Report a problem" }));
    let dialog = await screen.findByRole("alertdialog");
    await user.type(within(dialog).getByLabelText("Reason"), "short");
    expect(within(dialog).getByRole("button", { name: "Report a problem" })).toBeDisabled();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await user.click(screen.getByRole("button", { name: "Confirm work done" }));
    dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(/a balance of ₹3,000 is due/)).toBeVisible();
    await user.click(within(dialog).getByRole("button", { name: "Confirm work done" }));
    await waitFor(() =>
      expect(farmerBookingsApi.confirmCompletion).toHaveBeenCalledWith("b1", "key-0001"),
    );
    expect(await screen.findByRole("button", { name: "Pay balance ₹3,000" })).toBeVisible();
    expect(screen.getByText(/Pay the balance online, or in cash/)).toBeVisible();
  });

  test("the provider records the cash; the farmer can say it was not paid", async () => {
    vi.mocked(providerBookingsApi.get).mockResolvedValue(
      providerBooking({ ...completed(), allowedActions: ["recordCash"] }),
    );
    vi.mocked(providerBookingsApi.recordCash).mockResolvedValue(
      providerBooking({
        ...completed({
          balancePaise: 0,
          cash: {
            allowed: true,
            collectedPaise: 300_000,
            recordedAt: "2026-12-10T07:00:00.000Z",
            confirmedAt: null,
          },
        }),
        paymentStatus: "CASH_RECORDED",
        allowedActions: [],
      }),
    );
    const user = userEvent.setup();
    const { unmount } = renderAt(
      "/provider/bookings/b1",
      "/provider/bookings/:bookingId",
      <ProviderBookingDetailPage />,
    );
    await user.click(await screen.findByRole("button", { name: "Record cash received" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "I received ₹3,000" }));
    await waitFor(() =>
      expect(providerBookingsApi.recordCash).toHaveBeenCalledWith("b1", 300_000, "key-0001"),
    );
    expect(await screen.findByText(/Waiting for the farmer to confirm it/)).toBeVisible();
    unmount();

    const recorded = farmerBooking({
      ...completed({
        balancePaise: 0,
        cash: {
          allowed: true,
          collectedPaise: 300_000,
          recordedAt: "2026-12-10T07:00:00.000Z",
          confirmedAt: null,
        },
      }),
      paymentStatus: "CASH_RECORDED",
      allowedActions: ["confirmCash", "disputeCash"],
    });
    vi.mocked(farmerBookingsApi.get).mockResolvedValue(recorded);
    vi.mocked(farmerBookingsApi.disputeCash).mockResolvedValue({
      ...recorded,
      status: "DISPUTED",
      allowedActions: [],
      completion: { ...recorded.completion, disputeReason: "I paid nothing in cash" },
    });
    renderAt("/farmer/bookings/b1", "/farmer/bookings/:bookingId", <FarmerBookingDetailPage />);
    expect(await screen.findByText("Cash recorded by the provider")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "I did not pay this" }));
    const ask = await screen.findByRole("alertdialog");
    await user.type(within(ask).getByLabelText("Reason"), "I paid nothing in cash");
    await user.click(within(ask).getByRole("button", { name: "I did not pay this" }));
    await waitFor(() =>
      expect(farmerBookingsApi.disputeCash).toHaveBeenCalledWith(
        "b1",
        "I paid nothing in cash",
        "key-0001",
      ),
    );
    expect(await screen.findByText(/on hold while our team reviews it/)).toBeVisible();
  });
});

describe("codes for the job", () => {
  test("the farmer shows a code, sees when it ends, and can replace it", async () => {
    vi.mocked(farmerBookingsApi.get).mockResolvedValue(
      farmerBooking({
        status: "SCHEDULED",
        allowedActions: [],
        jobOtp: { purpose: "START", canIssue: true, activeUntil: null },
      }),
    );
    vi.mocked(farmerBookingsApi.issueJobOtp)
      .mockResolvedValueOnce({
        purpose: "START",
        code: "482913",
        expiresAt: "2026-12-10T01:15:00.000Z",
      })
      .mockResolvedValueOnce({
        purpose: "START",
        code: "730016",
        expiresAt: "2026-12-10T01:30:00.000Z",
      });
    const user = userEvent.setup();
    renderAt("/farmer/bookings/b1", "/farmer/bookings/:bookingId", <FarmerBookingDetailPage />);
    expect(await screen.findByText("Start code for the person doing the work")).toBeInTheDocument();
    expect(screen.queryByText("482913")).not.toBeInTheDocument(); // never shown until asked for
    await user.click(screen.getByRole("button", { name: "Show the code" }));
    expect(await screen.findByText("482913")).toBeInTheDocument();
    expect(farmerBookingsApi.issueJobOtp).toHaveBeenCalledWith("b1", "START");
    expect(screen.getByText(/Valid until/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Get a new code" }));
    expect(await screen.findByText("730016")).toBeInTheDocument();
    expect(screen.queryByText("482913")).not.toBeInTheDocument();
  });

  test("a code issued earlier is not shown again after a reload", async () => {
    vi.mocked(farmerBookingsApi.get).mockResolvedValue(
      farmerBooking({
        status: "IN_PROGRESS",
        allowedActions: [],
        jobOtp: { purpose: "COMPLETE", canIssue: true, activeUntil: "2026-12-10T05:15:00.000Z" },
      }),
    );
    renderAt("/farmer/bookings/b1", "/farmer/bookings/:bookingId", <FarmerBookingDetailPage />);
    expect(
      await screen.findByText("Completion code for the person doing the work"),
    ).toBeInTheDocument();
    expect(screen.getByText(/A code was already issued/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Get a new code" })).toBeInTheDocument();
  });

  test("the provider working the job starts it with the farmer's code", async () => {
    vi.mocked(providerBookingsApi.get).mockResolvedValue(
      providerBooking({ status: "SCHEDULED", allowedActions: ["start"] }),
    );
    vi.mocked(providerBookingsApi.start).mockResolvedValue(
      providerBooking({ status: "IN_PROGRESS", allowedActions: ["submitWork"] }),
    );
    const user = userEvent.setup();
    renderAt(
      "/provider/bookings/b1",
      "/provider/bookings/:bookingId",
      <ProviderBookingDetailPage />,
    );
    await user.click(await screen.findByRole("button", { name: "Start job" }));
    const dialog = await screen.findByRole("alertdialog");
    const start = within(dialog).getByRole("button", { name: "Start job" });
    expect(start).toBeDisabled();
    await user.type(within(dialog).getByLabelText("Code from the farmer"), "123456");
    await user.click(start);
    await waitFor(() =>
      expect(providerBookingsApi.start).toHaveBeenCalledWith("b1", "123456", expect.any(String)),
    );
    expect(await screen.findByRole("button", { name: "Submit work done" })).toBeVisible();
  });

  test("the provider closes the job only with photos and the completion code", async () => {
    vi.mocked(providerBookingsApi.get).mockResolvedValue(
      providerBooking({ status: "IN_PROGRESS", allowedActions: ["submitWork"] }),
    );
    const user = userEvent.setup();
    renderAt(
      "/provider/bookings/b1",
      "/provider/bookings/:bookingId",
      <ProviderBookingDetailPage />,
    );
    await user.click(await screen.findByRole("button", { name: "Submit work done" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Photos before the work")).toBeInTheDocument();
    expect(within(dialog).getByText("Photos after the work")).toBeInTheDocument();
    expect(within(dialog).getAllByText(/Upload geo-tagged photos only/)).toHaveLength(2);
    await user.type(within(dialog).getByLabelText("Code from the farmer"), "123456");
    // Still no photos: the work cannot be submitted.
    expect(within(dialog).getByRole("button", { name: "Submit work done" })).toBeDisabled();
    expect(providerBookingsApi.submitWork).not.toHaveBeenCalled();
  });

  test("before the booked day the farmer is told codes come later", async () => {
    vi.mocked(farmerBookingsApi.get).mockResolvedValue(
      farmerBooking({
        status: "SCHEDULED",
        allowedActions: [],
        jobOtp: { purpose: "START", canIssue: false, activeUntil: null },
      }),
    );
    renderAt("/farmer/bookings/b1", "/farmer/bookings/:bookingId", <FarmerBookingDetailPage />);
    expect(await screen.findByText(/available from the booked day/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show the code" })).not.toBeInTheDocument();
  });
});
