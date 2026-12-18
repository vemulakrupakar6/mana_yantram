import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, expect, test, vi } from "vitest";
import { notificationsApi, type AppNotification } from "@/api/notifications.api";
import { setLanguage } from "@/config/i18n";
import { useAuth } from "@/stores/auth";
import { NotificationBell } from "./NotificationBell";

vi.mock("@/api/notifications.api", () => ({
  notificationsApi: {
    list: vi.fn(),
    unreadCount: vi.fn(),
    markRead: vi.fn(),
    markAllRead: vi.fn(),
  },
}));

const item = (overrides: Partial<AppNotification> = {}): AppNotification => ({
  id: "n1",
  eventCode: "BOOKING_CONFIRMED",
  params: { bookingNo: "MY-1001" },
  entityType: "booking",
  entityId: null,
  readAt: null,
  createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  ...overrides,
});

beforeEach(async () => {
  await setLanguage("en");
  vi.resetAllMocks();
  useAuth.setState({ user: { id: "u1" } as never });
  vi.mocked(notificationsApi.unreadCount).mockResolvedValue(2);
  vi.mocked(notificationsApi.list).mockResolvedValue({
    items: [
      item(),
      item({
        id: "n2",
        eventCode: "BOOKING_REQUESTED",
        readAt: new Date().toISOString(),
        createdAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
      }),
    ],
    nextCursor: null,
  });
});
const renderBell = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={["/farmer/dashboard"]}>
        <NotificationBell />
      </MemoryRouter>
    </QueryClientProvider>,
  );

test("shows the unread count and loads the list only when opened", async () => {
  const user = userEvent.setup();
  renderBell();
  const bell = await screen.findByRole("button", { name: "Notifications, 2 unread" });
  expect(notificationsApi.list).not.toHaveBeenCalled();
  expect(bell).toHaveAttribute("aria-expanded", "false");
  await user.click(bell);
  expect(bell).toHaveAttribute("aria-expanded", "true");
  const panel = await screen.findByRole("region", { name: "Notifications" });
  expect(await within(panel).findByText("Booking confirmed")).toBeInTheDocument();
  expect(within(panel).getByText("Booking MY-1001 is confirmed.")).toBeInTheDocument();
  expect(within(panel).getByText("5 minutes ago")).toBeInTheDocument();
  expect(within(panel).getByText("New booking request")).toBeInTheDocument();
});

test("marks one or all as read, and Escape closes the panel back onto the bell", async () => {
  vi.mocked(notificationsApi.markRead).mockResolvedValue(
    item({ readAt: new Date().toISOString() }),
  );
  vi.mocked(notificationsApi.markAllRead).mockResolvedValue({ updated: 1 });
  const user = userEvent.setup();
  renderBell();
  await user.click(await screen.findByRole("button", { name: "Notifications, 2 unread" }));
  await user.click(await screen.findByRole("button", { name: "Booking confirmed. Mark as read" }));
  await waitFor(() => expect(notificationsApi.markRead).toHaveBeenCalledWith("n1"));
  // Already-read rows do nothing when clicked.
  await user.click(screen.getByRole("button", { name: "New booking request" }));
  expect(notificationsApi.markRead).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "Mark all as read" }));
  await waitFor(() => expect(notificationsApi.markAllRead).toHaveBeenCalled());
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("region", { name: "Notifications" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Notifications/ })).toHaveFocus();
});

test("shows an empty state, a plain label with nothing unread, and Telugu text", async () => {
  vi.mocked(notificationsApi.unreadCount).mockResolvedValue(0);
  vi.mocked(notificationsApi.list).mockResolvedValue({ items: [], nextCursor: null });
  const user = userEvent.setup();
  renderBell();
  await user.click(await screen.findByRole("button", { name: "Notifications" }));
  expect(await screen.findByText("You have no notifications yet.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Mark all as read" })).toBeDisabled();
  await setLanguage("te");
  expect(await screen.findByText("మీకు ఇంకా నోటిఫికేషన్లు లేవు.")).toBeInTheDocument();
});

test("opens the booking a notification is about, in the current portal", async () => {
  vi.mocked(notificationsApi.list).mockResolvedValue({
    items: [item({ entityId: "b1" })],
    nextCursor: null,
  });
  vi.mocked(notificationsApi.markRead).mockResolvedValue(
    item({ entityId: "b1", readAt: new Date().toISOString() }),
  );
  function Where() {
    return <p data-testid="where">{useLocation().pathname}</p>;
  }
  const user = userEvent.setup();
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={["/provider/dashboard"]}>
        <NotificationBell />
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await user.click(await screen.findByRole("button", { name: "Notifications, 2 unread" }));
  await user.click(await screen.findByRole("button", { name: "Booking confirmed. Open booking" }));
  await waitFor(() => expect(notificationsApi.markRead).toHaveBeenCalledWith("n1"));
  expect(screen.getByTestId("where")).toHaveTextContent("/provider/bookings/b1");
  expect(screen.queryByRole("region", { name: "Notifications" })).not.toBeInTheDocument();
});
