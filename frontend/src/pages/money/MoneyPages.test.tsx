import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { adminBookingsApi } from "@/api/bookings.api";
import { paymentsApi, type EarningsJob } from "@/api/payments.api";
import { setLanguage } from "@/config/i18n";
import { AdminBookingsPage } from "@/pages/admin/bookings/AdminBookingPages";
import { FarmerPaymentsPage, ProviderEarningsPage } from "@/pages/money/MoneyPages";
import { istToday } from "@/utils/ist";

vi.mock("@/api/payments.api", () => ({
  paymentsApi: { history: vi.fn(), earnings: vi.fn() },
}));
vi.mock("@/api/bookings.api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/bookings.api")>();
  return { ...actual, adminBookingsApi: { list: vi.fn(), get: vi.fn() } };
});

const named = (id: string, en: string) => ({ id, nameEn: en, nameTe: en });
const ploughing = { code: "PLOUGHING", nameEn: "Ploughing", nameTe: "Ploughing" };

function renderPage(element: React.ReactNode) {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <Routes>
          <Route path="*" element={element} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(async () => {
  await setLanguage("en");
  vi.resetAllMocks();
});

describe("money pages", () => {
  test("the farmer sees payments, cash and refunds with totals", async () => {
    vi.mocked(paymentsApi.history).mockResolvedValue({
      items: [
        {
          kind: "REFUND",
          id: "r1",
          amountPaise: 25_000,
          at: "2026-12-10T08:00:00.000Z",
          detail: "OVERPAID_ADVANCE",
          method: null,
          state: "PENDING",
          booking: { id: "b1", bookingNo: "MY-T001-261207-00001" },
          operation: ploughing,
        },
        {
          kind: "CASH",
          id: "b2",
          amountPaise: 300_000,
          at: "2026-12-09T08:00:00.000Z",
          detail: null,
          method: null,
          state: "RECORDED",
          booking: { id: "b2", bookingNo: "MY-T001-261207-00002" },
          operation: ploughing,
        },
        {
          kind: "PAYMENT",
          id: "t1",
          amountPaise: 75_000,
          at: "2026-12-08T08:00:00.000Z",
          detail: "ADVANCE",
          method: "upi",
          state: null,
          booking: { id: "b1", bookingNo: "MY-T001-261207-00001" },
          operation: ploughing,
        },
      ],
      page: 1,
      pageSize: 20,
      total: 3,
      totals: {
        paidOnlinePaise: 75_000,
        refundedPaise: 0,
        refundPendingPaise: 25_000,
        cashPaise: 300_000,
      },
    });
    renderPage(<FarmerPaymentsPage />);
    const rows = await screen.findAllByRole("row");
    expect(rows).toHaveLength(4);
    expect(within(rows[1]).getByText("Refund: advance more than the final bill")).toBeVisible();
    expect(within(rows[1]).getByText("+ ₹250")).toBeVisible();
    expect(within(rows[2]).getByText("waiting for your confirmation")).toBeVisible();
    expect(within(rows[3]).getByText("Advance paid online · UPI")).toBeVisible();
    expect(within(rows[3]).getByRole("link")).toHaveAttribute("href", "/farmer/bookings/b1");
    // ₹3,000 cash: once in the table, once in the totals.
    expect(screen.getAllByText("₹3,000")).toHaveLength(2);
  });

  test("the provider sees earnings for a period and cannot ask for more than a year", async () => {
    const job: EarningsJob = {
      id: "b1",
      bookingNo: "MY-T001-261207-00001",
      status: "CLOSED",
      paymentStatus: "PAID",
      paymentMode: "ONLINE_ADVANCE",
      date: "2026-12-10",
      completedAt: "2026-12-10T08:00:00.000Z",
      operation: { ...ploughing, id: "o1" },
      village: named("v1", "Kondapur"),
      farmer: { name: "Ravi Kumar" },
      billedPaise: 250_000,
      platformFeePaise: 5_000,
      platformFeeChargedTo: "PROVIDER",
      taxPaise: 0,
      netPaise: 245_000,
      onlinePaise: 75_000,
      cashPaise: 175_000,
      refundedPaise: 0,
      outstandingPaise: 0,
    };
    vi.mocked(paymentsApi.earnings).mockResolvedValue({
      from: "2026-12-01",
      to: "2026-12-31",
      totals: {
        jobs: 1,
        billedPaise: 250_000,
        platformFeePaise: 5_000,
        netPaise: 245_000,
        onlinePaise: 75_000,
        cashPaise: 175_000,
        refundedPaise: 0,
        outstandingPaise: 0,
      },
      items: [job],
      page: 1,
      pageSize: 50,
      total: 1,
      truncated: false,
    });
    const user = userEvent.setup();
    renderPage(<ProviderEarningsPage />);
    expect(await screen.findByText("Completed jobs: 1")).toBeVisible();
    const today = istToday();
    expect(paymentsApi.earnings).toHaveBeenCalledWith(
      { from: today.slice(0, 8) + "01", to: today, page: 1 },
      expect.anything(),
    );
    const row = screen.getAllByRole("row")[1];
    expect(within(row).getByText("₹2,450")).toBeVisible();
    expect(within(row).getByText("₹750 online · ₹1,750 cash")).toBeVisible();

    const from = screen.getByLabelText("From");
    await user.clear(from);
    await user.type(from, "2024-01-01");
    expect(screen.getByText("Choose at most 366 days.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Apply filters" })).toBeDisabled();
  });

  test("the officer filters the booking monitor and sees disputes flagged", async () => {
    vi.mocked(adminBookingsApi.list).mockResolvedValue({
      items: [
        {
          id: "b1",
          bookingNo: "MY-T001-261207-00001",
          status: "DISPUTED",
          paymentStatus: "BALANCE_DUE",
          paymentMode: "CASH_ON_COMPLETION",
          date: "2026-12-10",
          slot: "MORNING",
          totalPaise: 250_000,
          acceptDeadline: "2026-12-07T08:00:00.000Z",
          paymentDeadline: null,
          createdAt: "2026-12-07T06:00:00.000Z",
          operation: { ...ploughing, id: "o1" },
          village: named("v1", "Kondapur"),
          district: named("d1", "Rangareddy"),
          provider: { id: "p1", name: "Sri Rama Agro" },
          farmer: { name: "Ravi Kumar" },
          disputed: true,
          allowedActions: [],
        },
      ],
      page: 1,
      pageSize: 20,
      total: 1,
    });
    const user = userEvent.setup();
    renderPage(<AdminBookingsPage />);
    const link = await screen.findByRole("link", { name: "MY-T001-261207-00001" });
    expect(link).toHaveAttribute("href", "/admin/bookings/b1");
    expect(screen.getByText("Problem reported")).toBeVisible();
    expect(screen.getByText("Ravi Kumar → Sri Rama Agro")).toBeVisible();

    await user.selectOptions(screen.getByLabelText("Status"), "DISPUTED");
    await user.click(screen.getByRole("button", { name: "Apply filters" }));
    await waitFor(() =>
      expect(adminBookingsApi.list).toHaveBeenLastCalledWith(
        { status: "DISPUTED", from: undefined, to: undefined, bookingNo: undefined, page: 1 },
        expect.anything(),
      ),
    );
  });
});
