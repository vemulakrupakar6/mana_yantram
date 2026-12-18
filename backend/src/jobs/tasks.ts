import { purgeIdempotencyKeys } from "../middleware/idempotency.js";
import { purgeReadNotifications } from "../modules/notifications/notifications.service.js";
import { cancelUnpaidAdvances, expireRequests } from "../modules/bookings/booking-actions.js";
import { pollPayments, pollRefunds } from "../modules/payments/payments.service.js";
import { sendReminders } from "../modules/scheduling/reminders.js";
import { expireReschedules } from "../modules/scheduling/reschedule.service.js";
import { autoComplete } from "../modules/completion/completion.service.js";
import type { Task } from "./scheduler.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * Every background task the API runs. The booking sweeps are a backstop: every read and action on a
 * booking settles a passed deadline first, so correctness does not depend on the scheduler running.
 */
export const tasks: Task[] = [
  {
    name: "purge",
    intervalMs: HOUR,
    run: async () => (await purgeReadNotifications()) + (await purgeIdempotencyKeys()),
  },
  { name: "expire-requests", intervalMs: MINUTE, run: () => expireRequests() },
  { name: "payment-timeouts", intervalMs: MINUTE, run: () => cancelUnpaidAdvances() },
  // Gateway calls happen outside transactions; captures and refunds are applied idempotently.
  { name: "poll-payments", intervalMs: MINUTE, run: () => pollPayments() },
  { name: "poll-refunds", intervalMs: 5 * MINUTE, run: () => pollRefunds() },
  // Reminders are deduplicated by key, so a late or repeated tick never sends one twice.
  { name: "reminders", intervalMs: MINUTE, run: () => sendReminders() },
  { name: "expire-reschedules", intervalMs: 5 * MINUTE, run: () => expireReschedules() },
  // Does nothing unless autoCompleteHours is set (bookings snapshot it at creation).
  { name: "auto-complete", intervalMs: 5 * MINUTE, run: () => autoComplete() },
];
