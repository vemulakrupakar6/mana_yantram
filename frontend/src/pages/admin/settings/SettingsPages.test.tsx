import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  bookingSettingsApi,
  cancellationRulesApi,
  tierProblem,
  type BookingSettings,
  type CancellationRule,
} from "@/api/booking-settings.api";
import { equipmentApi } from "@/api/equipment.api";
import { mastersApi } from "@/api/masters.api";
import { setLanguage } from "@/config/i18n";
import { BookingSettingsPage, settingsProblems } from "./BookingSettingsPage";
import { CancellationRulesPage } from "./CancellationRulesPage";

vi.mock("@/api/booking-settings.api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/booking-settings.api")>();
  return {
    ...actual,
    bookingSettingsApi: { get: vi.fn(), update: vi.fn() },
    cancellationRulesApi: { list: vi.fn(), create: vi.fn(), deactivate: vi.fn(), preview: vi.fn() },
  };
});
vi.mock("@/api/equipment.api", () => ({ equipmentApi: { categories: vi.fn() } }));
vi.mock("@/api/masters.api", () => ({ mastersApi: { districts: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const defaults: BookingSettings = {
  acceptWindowMinutes: 120,
  acceptBeforeSlotMinutes: 60,
  paymentWindowMinutes: 120,
  advancePct: 30,
  enabledPaymentModes: ["ONLINE_ADVANCE", "CASH_ON_COMPLETION"],
  allowCashBalance: true,
  priceTolerancePct: 10,
  maxOpenRequestsPerPlotOperationDate: 1,
  minLeadHours: 12,
  maxDaysAhead: 60,
  rescheduleExpiryHours: 12,
  maxReschedules: 2,
  actualAreaMaxOverPct: 20,
  autoCompleteHours: null,
  platformFee: { pct: 0, chargedTo: "PROVIDER" },
  taxPct: 0,
  rankingWeights: { distance: 0.4, price: 0.3, completion: 0.3, rating: 0 },
};
const tiers = [
  { hoursBefore: 24, refundPct: 100 },
  { hoursBefore: 6, refundPct: 50 },
  { hoursBefore: 0, refundPct: 0 },
];
const statewide: CancellationRule = {
  id: "r1",
  scope: "STATEWIDE",
  status: "CURRENT",
  tiers,
  effectiveFrom: "2025-12-31T18:30:00.000Z",
  effectiveTo: null,
  note: null,
  category: null,
  district: null,
};
const district: CancellationRule = {
  ...statewide,
  id: "r2",
  scope: "DISTRICT",
  status: "SCHEDULED",
  district: { id: "d1", nameEn: "Adilabad", nameTe: "ఆదిలాబాద్" },
};

beforeEach(async () => {
  await setLanguage("en");
  vi.resetAllMocks();
  vi.mocked(equipmentApi.categories).mockResolvedValue([]);
  vi.mocked(mastersApi.districts).mockResolvedValue([
    { id: "d1", lgdCode: "1", nameEn: "Adilabad", nameTe: "ఆదిలాబాద్" },
  ]);
  vi.mocked(cancellationRulesApi.list).mockResolvedValue({
    items: [statewide, district],
    page: 1,
    pageSize: 50,
    total: 2,
  });
  vi.mocked(cancellationRulesApi.preview).mockResolvedValue({
    refundPct: 50,
    rule: { id: "r1", scope: "STATEWIDE", tiers, effectiveFrom: statewide.effectiveFrom },
  });
  vi.mocked(bookingSettingsApi.get).mockResolvedValue({
    settings: defaults,
    defaults,
    updatedAt: null,
  });
});
const renderPage = (page: React.ReactNode) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {page}
    </QueryClientProvider>,
  );

describe("tier checks", () => {
  test("match the server's rules", () => {
    expect(tierProblem(tiers)).toBeNull();
    expect(tierProblem([])).toBe("tiersCount");
    expect(tierProblem([{ hoursBefore: 6, refundPct: 50 }])).toBe("tiersLastZero");
    expect(
      tierProblem([
        { hoursBefore: 6, refundPct: 50 },
        { hoursBefore: 24, refundPct: 0 },
      ]),
    ).toBe("tiersOrder");
    expect(
      tierProblem([
        { hoursBefore: 6, refundPct: 50 },
        { hoursBefore: 0, refundPct: 60 },
      ]),
    ).toBe("tiersRising");
    expect(tierProblem([{ hoursBefore: 0, refundPct: 101 }])).toBe("tiersPctRange");
    expect(tierProblem([{ hoursBefore: Number.NaN, refundPct: 1 }])).toBe("tiersHoursRange");
  });
});

describe("cancellation rules page", () => {
  test("lists versions, locks the statewide rule in force, and previews a refund", async () => {
    renderPage(<CancellationRulesPage />);
    expect(await screen.findByText("Replace by publishing a new version")).toBeInTheDocument();
    expect(
      screen.getAllByText("24 h or more: 100% · 6 h or more: 50% · under 6 h: 0%").length,
    ).toBeGreaterThan(0);
    expect(within(screen.getByRole("table")).getByText("Scheduled")).toBeInTheDocument();
    expect(await screen.findByText("Refund: 50% (rule: statewide)")).toBeInTheDocument();
    expect(cancellationRulesApi.preview).toHaveBeenCalledWith({ hoursBefore: 12 });
  });

  test("switches off a scheduled version after confirmation", async () => {
    vi.mocked(cancellationRulesApi.deactivate).mockResolvedValue({
      ...district,
      status: "INACTIVE",
    });
    const user = userEvent.setup();
    renderPage(<CancellationRulesPage />);
    await user.click(await screen.findByRole("button", { name: "Switch off" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(/version before it stays in force/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Switch off" }));
    await waitFor(() => expect(cancellationRulesApi.deactivate).toHaveBeenCalledWith("r2"));
  });

  test("blocks invalid tiers and publishes a district rule starting at an IST time", async () => {
    vi.mocked(cancellationRulesApi.create).mockResolvedValue(district);
    const user = userEvent.setup();
    renderPage(<CancellationRulesPage />);
    const publish = await screen.findByRole("button", { name: "Publish rule" });
    const pct = screen.getByLabelText("Tier 3: refund %");
    await user.clear(pct);
    await user.type(pct, "70");
    expect(
      await screen.findByText("The refund % cannot rise closer to the slot."),
    ).toBeInTheDocument();
    expect(publish).toBeDisabled();
    await user.clear(pct);
    await user.type(pct, "10");
    expect(publish).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Remove tier 2" }));
    const form = screen.getByRole("region", { name: "Publish a new version" });
    await within(form).findByRole("option", { name: "Adilabad" });
    await user.selectOptions(within(form).getByLabelText("District"), "d1");
    await user.type(screen.getByLabelText("Starts (IST)"), "2027-01-05T06:00");
    await user.click(publish);
    const dialog = await screen.findByRole("alertdialog");
    expect(
      within(dialog).getByText(/All categories · Adilabad: 24 h or more: 100% · under 24 h: 10%/),
    ).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Publish rule" }));
    await waitFor(() =>
      expect(cancellationRulesApi.create).toHaveBeenCalledWith({
        districtId: "d1",
        tiers: [
          { hoursBefore: 24, refundPct: 100 },
          { hoursBefore: 0, refundPct: 10 },
        ],
        effectiveFrom: "2027-01-05T06:00:00+05:30",
      }),
    );
  });
});

describe("booking settings page", () => {
  test("checks values like the server", () => {
    expect(settingsProblems(defaults)).toEqual({});
    expect(settingsProblems({ ...defaults, advancePct: 0 })).toEqual({
      advancePct: "settingOutOfRange",
    });
    expect(settingsProblems({ ...defaults, taxPct: 1.234 })).toEqual({
      taxPct: "settingOutOfRange",
    });
    expect(settingsProblems({ ...defaults, enabledPaymentModes: [] })).toEqual({
      enabledPaymentModes: "settingModesRequired",
    });
    expect(
      settingsProblems({
        ...defaults,
        rankingWeights: { distance: 0.5, price: 0.5, completion: 0.5, rating: 0 },
      }),
    ).toEqual({ rankingWeights: "settingWeightsSum" });
    expect(settingsProblems({ ...defaults, minLeadHours: 48, maxDaysAhead: 1 })).toEqual({
      minLeadHours: "settingLeadBeyondHorizon",
    });
    expect(settingsProblems({ ...defaults, autoCompleteHours: 5 })).toEqual({
      autoCompleteHours: "settingOutOfRange",
    });
  });

  test("edits and saves after confirmation, and blocks saving while invalid", async () => {
    vi.mocked(bookingSettingsApi.update).mockImplementation(async (settings) => ({
      settings,
      defaults,
      updatedAt: "2026-12-03T07:00:00.000Z",
    }));
    const user = userEvent.setup();
    renderPage(<BookingSettingsPage />);
    expect(await screen.findByText("Using the default values.")).toBeInTheDocument();
    const advance = screen.getByLabelText("Advance (% of the estimate)");
    const save = screen.getByRole("button", { name: "Save changes" });
    await user.clear(advance);
    expect(save).toBeDisabled();
    expect(screen.getByText("Enter a value within the range.")).toBeInTheDocument();
    await user.type(advance, "25");
    await user.click(screen.getByLabelText("Cash when the work is complete"));
    await user.type(screen.getByLabelText("Auto-complete after (hours)"), "48");
    expect(save).toBeEnabled();
    await user.click(save);
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Save changes" }),
    );
    await waitFor(() =>
      expect(bookingSettingsApi.update).toHaveBeenCalledWith({
        ...defaults,
        advancePct: 25,
        enabledPaymentModes: ["ONLINE_ADVANCE"],
        autoCompleteHours: 48,
      }),
    );
    expect(await screen.findByText(/Last changed/)).toBeInTheDocument();
  });
});
