import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { filesApi } from "@/api/files.api";
import { schedulingApi, type OperatorJob, type ProviderCalendar } from "@/api/scheduling.api";
import { setLanguage } from "@/config/i18n";
import { CalendarPage, weekStart } from "@/pages/provider/CalendarPage";
import { OperatorJobDetailPage, OperatorJobsPage } from "@/pages/operator/OperatorJobPages";

vi.mock("@/api/scheduling.api", () => ({
  schedulingApi: {
    calendar: vi.fn(),
    operatorJobs: vi.fn(),
    operatorJob: vi.fn(),
    startJob: vi.fn(),
    submitWork: vi.fn(),
  },
}));

vi.mock("@/api/files.api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/files.api")>()),
  filesApi: { upload: vi.fn(), blob: vi.fn() },
}));

const named = (id: string, en: string) => ({ id, nameEn: en, nameTe: en });
const calendar: ProviderCalendar = {
  from: "2026-12-07",
  to: "2026-12-13",
  units: [
    {
      id: "u1",
      unitLabel: "Unit 1",
      status: "ACTIVE",
      equipment: {
        id: "e1",
        make: "Mahindra",
        model: "575",
        status: "ACTIVE",
        category: { ...named("c1", "Tractor"), code: "TRACTOR" },
      },
    },
  ],
  assignments: [
    {
      id: "a1",
      unitId: "u1",
      // 06:00–13:00 IST on Thursday 10 December
      startsAt: "2026-12-10T00:30:00.000Z",
      endsAt: "2026-12-10T07:30:00.000Z",
      selfOperated: false,
      operator: { id: "op1", fullName: "Venkat" },
      booking: {
        id: "b1",
        bookingNo: "MY-T001-261207-00001",
        status: "SCHEDULED",
        slot: "MORNING",
        operation: { ...named("o1", "Ploughing"), code: "PLOUGHING" },
        village: named("v1", "Kondapur"),
        farmerName: "Ravi Kumar",
      },
    },
  ],
  blocks: [
    {
      id: "k1",
      unitId: "u1",
      startsAt: "2026-12-12T03:30:00.000Z",
      endsAt: "2026-12-12T12:30:00.000Z",
      reason: "Servicing",
    },
  ],
};

function renderAt(path: string, routePath: string, element: React.ReactNode) {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path={routePath} element={element} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(async () => {
  await setLanguage("en");
  vi.resetAllMocks();
});

const operatorJob = (over: Partial<OperatorJob> = {}): OperatorJob => ({
  id: "b1",
  bookingNo: "MY-T001-261207-00001",
  status: "SCHEDULED",
  date: "2026-12-10",
  slot: "MORNING",
  windows: [{ startsAt: "2026-12-10T00:30:00.000Z", endsAt: "2026-12-10T07:30:00.000Z" }],
  unit: { id: "u1", unitLabel: "Unit 1" },
  operation: { ...named("o1", "Ploughing"), code: "PLOUGHING" },
  crop: null,
  equipment: {
    id: "e1",
    make: "Mahindra",
    model: "575",
    category: { ...named("c1", "Tractor"), code: "TRACTOR" },
  },
  place: {
    village: named("v1", "Kondapur"),
    mandal: named("m1", "Serilingampally"),
    district: named("d1", "Rangareddy"),
  },
  work: {
    pricingBasis: "ACRE",
    areaAcres: 2.5,
    hours: null,
    days: null,
    chemicalBy: "NOT_APPLICABLE",
    instructions: "East gate",
  },
  farmer: { name: "Ravi Kumar", mobile: "9876543210" },
  provider: { name: "Sri Rama Agro", mobile: "9123456780" },
  plot: {
    surveyNo: "12/A",
    location: {
      lat: 17.385,
      lng: 78.4867,
      directionsUrl: "https://www.google.com/maps/dir/?api=1&destination=17.385,78.4867",
    },
  },
  completion: {
    startedAt: null,
    workSubmittedAt: null,
    startableFrom: "2026-12-09T18:30:00.000Z",
    limits: { basis: "ACRE", booked: 2.5, max: 3 },
    actual: null,
    remarks: null,
    proof: { photosMin: 1, photosMax: 5 },
    photos: { before: [], after: [] },
  },
  allowedActions: [],
  ...over,
});

describe("provider calendar", () => {
  test("weeks start on Monday in IST", () => {
    expect(weekStart("2026-12-10")).toBe("2026-12-07");
    expect(weekStart("2026-12-07")).toBe("2026-12-07");
    expect(weekStart("2026-12-13")).toBe("2026-12-07");
  });

  test("places work and blocks on their day, links to the booking and pages by week", async () => {
    vi.mocked(schedulingApi.calendar).mockResolvedValue(calendar);
    const user = userEvent.setup();
    renderAt("/provider/calendar?week=2026-12-09", "/provider/calendar", <CalendarPage />);
    const grid = await screen.findByRole("table");
    expect(schedulingApi.calendar).toHaveBeenCalledWith(
      { from: "2026-12-07", to: "2026-12-13" },
      expect.anything(),
    );
    const row = within(grid).getByRole("row", { name: /Unit 1/ });
    const cells = within(row).getAllByRole("cell");
    // Columns are Monday … Sunday: the job on Thursday (index 3), the block on Saturday (5).
    expect(within(cells[3]).getByRole("link")).toHaveAttribute("href", "/provider/bookings/b1");
    expect(cells[3]).toHaveTextContent("Ploughing");
    expect(cells[3]).toHaveTextContent("Venkat");
    expect(cells[5]).toHaveTextContent("Blocked");
    expect(cells[5]).toHaveTextContent("Servicing");
    expect(cells[0]).toBeEmptyDOMElement();

    await user.click(screen.getByRole("button", { name: "Day list" }));
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getAllByRole("heading", { level: 3 })).toHaveLength(2);

    await user.click(screen.getByRole("button", { name: "Next week" }));
    await waitFor(() =>
      expect(schedulingApi.calendar).toHaveBeenLastCalledWith(
        { from: "2026-12-14", to: "2026-12-20" },
        expect.anything(),
      ),
    );
  });
});

describe("operator jobs", () => {
  test("lists assigned jobs and shows directions and contacts on a job", async () => {
    vi.mocked(schedulingApi.operatorJobs).mockResolvedValue({
      items: [
        {
          id: "b1",
          bookingNo: "MY-T001-261207-00001",
          status: "SCHEDULED",
          date: "2026-12-10",
          slot: "MORNING",
          slotStartsAt: "2026-12-10T00:30:00.000Z",
          slotEndsAt: "2026-12-10T07:30:00.000Z",
          operation: { ...named("o1", "Ploughing"), code: "PLOUGHING" },
          equipment: { id: "e1", make: "Mahindra", model: "575" },
          village: named("v1", "Kondapur"),
          mandal: named("m1", "Serilingampally"),
          farmer: { name: "Ravi Kumar" },
        },
      ],
      page: 1,
      pageSize: 20,
      total: 1,
    });
    renderAt("/operator/jobs", "/operator/jobs", <OperatorJobsPage />);
    expect(await screen.findByRole("link", { name: /Ploughing/ })).toHaveAttribute(
      "href",
      "/operator/jobs/b1",
    );
    expect(schedulingApi.operatorJobs).toHaveBeenCalledWith(
      { bucket: "upcoming", page: 1 },
      expect.anything(),
    );
  });

  test("a job shows the way to the plot and who to call", async () => {
    vi.mocked(schedulingApi.operatorJob).mockResolvedValue(operatorJob());
    renderAt("/operator/jobs/b1", "/operator/jobs/:jobId", <OperatorJobDetailPage />);
    expect(await screen.findByRole("link", { name: /Directions/ })).toHaveAttribute(
      "href",
      "https://www.google.com/maps/dir/?api=1&destination=17.385,78.4867",
    );
    expect(screen.getByRole("link", { name: "9876543210" })).toHaveAttribute(
      "href",
      "tel:+919876543210",
    );
    expect(screen.getByText("East gate")).toBeVisible();
    expect(screen.queryByText(/₹/)).toBeNull();
    // Before the booked day the job cannot be started; the page says when it can.
    expect(screen.queryByRole("button", { name: "Start job" })).toBeNull();
    expect(screen.getByText(/You can start this job from/)).toBeVisible();
  });

  test("the operator closes the job with the work, both photo sets and the farmer's code", async () => {
    const user = userEvent.setup();
    let uploaded = 0;
    vi.mocked(filesApi.blob).mockRejectedValue(new Error("no preview in tests"));
    vi.mocked(filesApi.upload).mockImplementation(async (file) => ({
      id: "f" + ++uploaded,
      url: "/api/v1/files/f" + uploaded,
      originalName: file.name,
      mimeType: file.type,
    }));
    vi.mocked(schedulingApi.operatorJob).mockResolvedValue(
      operatorJob({ status: "IN_PROGRESS", allowedActions: ["submitWork"] }),
    );
    vi.mocked(schedulingApi.submitWork).mockResolvedValue(
      operatorJob({
        status: "WORK_SUBMITTED",
        completion: {
          ...operatorJob().completion,
          actual: { basis: "ACRE", value: 2.8 },
          remarks: "Corner left",
        },
      }),
    );
    renderAt("/operator/jobs/b1", "/operator/jobs/:jobId", <OperatorJobDetailPage />);
    await user.click(await screen.findByRole("button", { name: "Submit work done" }));
    const dialog = await screen.findByRole("alertdialog");
    const acres = within(dialog).getByLabelText("Area worked (acres)");
    expect(acres).toHaveValue(2.5);
    expect(within(dialog).getByText(/Booked 2.5; at most 3/)).toBeVisible();
    await user.clear(acres);
    await user.type(acres, "3.5");
    expect(within(dialog).getByText(/at most 3/, { selector: ".field-error" })).toBeVisible();
    await user.clear(acres);
    await user.type(acres, "2.8");
    await user.type(within(dialog).getByLabelText("Remarks (optional)"), "Corner left");
    // The photos are asked for, with the geo-tag rule under each field.
    expect(within(dialog).getAllByText(/Upload geo-tagged photos only/)).toHaveLength(2);
    const submit = within(dialog).getByRole("button", { name: "Submit work done" });
    expect(submit).toBeDisabled();
    const photo = (name: string) => new File(["x"], name, { type: "image/png" });
    await user.upload(within(dialog).getByLabelText("Photos before the work"), photo("before.png"));
    await user.upload(within(dialog).getByLabelText("Photos after the work"), photo("after.png"));
    expect(submit).toBeDisabled(); // still no code
    await user.type(within(dialog).getByLabelText("Code from the farmer"), "12ab34");
    expect(within(dialog).getByLabelText("Code from the farmer")).toHaveValue("1234");
    expect(submit).toBeDisabled();
    await user.type(within(dialog).getByLabelText("Code from the farmer"), "56");
    expect(submit).toBeEnabled();
    await user.click(submit);
    await waitFor(() =>
      expect(schedulingApi.submitWork).toHaveBeenCalledWith(
        "b1",
        {
          actualAreaAcres: 2.8,
          remarks: "Corner left",
          beforePhotoIds: ["f1"],
          afterPhotoIds: ["f2"],
          completionOtp: "123456",
        },
        expect.any(String),
      ),
    );
    expect(await screen.findByText("2.8 acres")).toBeVisible();
  });

  test("starting the job asks for the farmer's code", async () => {
    const user = userEvent.setup();
    vi.mocked(schedulingApi.operatorJob).mockResolvedValue(
      operatorJob({ status: "SCHEDULED", allowedActions: ["start"] }),
    );
    vi.mocked(schedulingApi.startJob).mockResolvedValue(
      operatorJob({ status: "IN_PROGRESS", allowedActions: ["submitWork"] }),
    );
    renderAt("/operator/jobs/b1", "/operator/jobs/:jobId", <OperatorJobDetailPage />);
    await user.click(await screen.findByRole("button", { name: "Start job" }));
    const dialog = await screen.findByRole("alertdialog");
    const start = within(dialog).getByRole("button", { name: "Start job" });
    expect(start).toBeDisabled();
    await user.type(within(dialog).getByLabelText("Code from the farmer"), "12345");
    expect(start).toBeDisabled();
    await user.type(within(dialog).getByLabelText("Code from the farmer"), "6");
    await user.click(start);
    await waitFor(() =>
      expect(schedulingApi.startJob).toHaveBeenCalledWith("b1", "123456", expect.any(String)),
    );
    expect(await screen.findByRole("button", { name: "Submit work done" })).toBeVisible();
  });

  test("a wrong code is explained and the dialog stays open", async () => {
    const user = userEvent.setup();
    vi.mocked(schedulingApi.operatorJob).mockResolvedValue(
      operatorJob({ status: "SCHEDULED", allowedActions: ["start"] }),
    );
    vi.mocked(schedulingApi.startJob).mockRejectedValue(
      Object.assign(new Error("invalid"), {
        isAxiosError: true,
        response: { status: 422, data: { code: "OTP_INVALID" } },
      }),
    );
    renderAt("/operator/jobs/b1", "/operator/jobs/:jobId", <OperatorJobDetailPage />);
    await user.click(await screen.findByRole("button", { name: "Start job" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.type(within(dialog).getByLabelText("Code from the farmer"), "000000");
    await user.click(within(dialog).getByRole("button", { name: "Start job" }));
    expect(await within(dialog).findByText(/That code is not correct/)).toBeVisible();
  });
});
