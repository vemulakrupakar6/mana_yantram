import { addDays, istInstant, isoWeekday, slotWindow, type Slot } from "../../common/time/ist.js";

/**
 * The working windows a job occupies (implementation plan §8.2). The first window is the chosen
 * slot on the chosen day. A job longer than the slot needs the full-day slot; a job longer than a
 * working day continues on the provider's next working days (one window per day).
 */
export interface WorkingDay {
  weekday: number;
  startMinute: number;
  endMinute: number;
}
export interface Window {
  date: string;
  startsAt: Date;
  endsAt: Date;
}
export type ScheduleProblem = "NOT_WORKING_DAY" | "SLOT_TOO_SHORT" | "NEEDS_FULL_DAY" | "TOO_LONG";
export const MAX_JOB_DAYS = 7;
/** User-facing reasons a date and slot cannot be booked (booking, estimate and reschedule). */
export const scheduleProblemMessages: Record<ScheduleProblem | "TOO_SOON" | "UNAVAILABLE", string> =
  {
    NOT_WORKING_DAY: "The provider does not work on that day.",
    SLOT_TOO_SHORT: "The provider does not work long enough in that part of the day.",
    NEEDS_FULL_DAY: "This job takes longer than that slot. Choose the full day.",
    TOO_LONG: "This job is longer than the provider can take in one booking.",
    TOO_SOON: "That slot starts too soon. Choose a later date.",
    UNAVAILABLE: "The provider is not available then. Choose another date or provider.",
  };
/** How far ahead to look for the following working days. */
const SEARCH_DAYS = 21;

export function planSchedule(
  hours: WorkingDay[],
  date: string,
  slot: Slot,
  minutes: number,
): { windows: Window[] } | { problem: ScheduleProblem } {
  const byWeekday = new Map(hours.map((h) => [h.weekday, h]));
  const first = byWeekday.get(isoWeekday(date));
  if (!first) return { problem: "NOT_WORKING_DAY" };
  const firstWindow = slotWindow(slot, first);
  if (!firstWindow) return { problem: "SLOT_TOO_SHORT" };
  const at = (day: string, w: { startMinute: number; endMinute: number }): Window => ({
    date: day,
    startsAt: istInstant(day, w.startMinute),
    endsAt: istInstant(day, w.endMinute),
  });
  const windows = [at(date, firstWindow)];
  let remaining = minutes - (firstWindow.endMinute - firstWindow.startMinute);
  if (remaining <= 0) return { windows };
  if (slot !== "FULL_DAY") return { problem: "NEEDS_FULL_DAY" };
  for (let i = 1; i <= SEARCH_DAYS && remaining > 0; i++) {
    const day = addDays(date, i);
    const h = byWeekday.get(isoWeekday(day));
    if (!h) continue;
    windows.push(at(day, h));
    remaining -= h.endMinute - h.startMinute;
    if (windows.length > MAX_JOB_DAYS) return { problem: "TOO_LONG" };
  }
  return remaining > 0 ? { problem: "TOO_LONG" } : { windows };
}
