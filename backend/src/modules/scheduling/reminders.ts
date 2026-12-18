import { database } from "../../config/database.js";
import { addDays, istDateKey, istInstant } from "../../common/time/ist.js";
import { notify, type NotifyInput } from "../notifications/notifications.service.js";
import { dateKeyOf } from "../bookings/bookings.repository.js";

/**
 * FR-SCH-05 reminders, run every minute by the scheduler (implementation plan §10):
 * - the day before at 18:00 IST, until the day-of reminder is due;
 * - on the day at 06:00 IST, or an hour before the start when work begins earlier, until it starts.
 * Each tick looks at confirmed and scheduled bookings for today and tomorrow and writes whichever
 * reminder is due. The notification dedupe key (`reminder:<booking>:<kind>:<date>:<user>`) makes
 * repeats, overlapping ticks and restarts harmless; a tick that was missed is caught up by the next.
 * Recipients: the farmer, and the operator (the provider when self-operated or not yet assigned).
 */
const DAY_BEFORE_MINUTE = 18 * 60;
const DAY_OF_MINUTE = 6 * 60;
const DAY_OF_LEAD_MS = 60 * 60_000;

export type ReminderKind = "DAY_BEFORE" | "DAY_OF";
/** Which reminder is due at `now` for work on IST date `day` starting at `startsAt`, if any. */
export function dueReminder(day: string, startsAt: Date, now: Date): ReminderKind | null {
  if (now >= startsAt) return null;
  const dayOf = Math.min(
    istInstant(day, DAY_OF_MINUTE).getTime(),
    startsAt.getTime() - DAY_OF_LEAD_MS,
  );
  if (now.getTime() >= dayOf) return "DAY_OF";
  if (now >= istInstant(addDays(day, -1), DAY_BEFORE_MINUTE)) return "DAY_BEFORE";
  return null;
}

export async function sendReminders(now = new Date()) {
  const today = istDateKey(now);
  const days = [today, addDays(today, 1)].map((d) => new Date(d + "T00:00:00Z"));
  const bookings = await database.booking.findMany({
    where: {
      status: { in: ["CONFIRMED", "SCHEDULED"] },
      preferredDate: { in: days },
      slotStartsAt: { gt: now },
    },
    select: {
      id: true,
      bookingNo: true,
      preferredDate: true,
      slot: true,
      slotStartsAt: true,
      farmer: { select: { userId: true } },
      provider: { select: { userId: true } },
      assignments: {
        where: { status: "ACTIVE" },
        orderBy: { startsAt: "asc" },
        take: 1,
        select: { operator: { select: { userId: true } } },
      },
    },
  });
  const messages: NotifyInput[] = [];
  for (const b of bookings) {
    const day = dateKeyOf(b.preferredDate);
    const kind = dueReminder(day, b.slotStartsAt, now);
    if (!kind) continue;
    const crew = b.assignments[0]?.operator?.userId ?? b.provider.userId;
    for (const userId of new Set([b.farmer.userId, crew]))
      messages.push({
        userId,
        event: kind === "DAY_BEFORE" ? "REMINDER_DAY_BEFORE" : "REMINDER_DAY_OF",
        params: { bookingNo: b.bookingNo, date: day, slot: b.slot },
        entityType: "booking",
        entityId: b.id,
        dedupeKey: `reminder:${b.id}:${kind}:${day}:${userId}`,
      });
  }
  return notify(database, messages);
}
