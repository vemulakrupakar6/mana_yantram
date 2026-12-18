import { z } from "zod";

/**
 * India Standard Time helpers. IST is a fixed UTC+05:30 with no daylight saving, so plain offset
 * arithmetic is exact. Instants are stored in UTC; "date keys" are IST calendar days as YYYY-MM-DD.
 */
export const IST_OFFSET_MINUTES = 330;
const OFFSET_MS = IST_OFFSET_MINUTES * 60_000;
const DAY_MS = 86_400_000;

const isRealDate = (key: string) => {
  const [y, m, d] = key.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
};
export const dateKeySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD.")
  .refine(isRealDate, "Not a real calendar date.");

/** The IST calendar day containing the instant. */
export function istDateKey(at: Date): string {
  return new Date(at.getTime() + OFFSET_MS).toISOString().slice(0, 10);
}
/** Minutes since IST midnight for the instant (0–1439). */
export function istMinuteOfDay(at: Date): number {
  const shifted = new Date(at.getTime() + OFFSET_MS);
  return shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
}
/** The UTC instant for an IST date at a minute of the day (1440 = next midnight is allowed). */
export function istInstant(dateKey: string, minuteOfDay = 0): Date {
  const [y, m, d] = dateKey.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d) + minuteOfDay * 60_000 - OFFSET_MS);
}
/** ISO weekday of an IST date key: 1 = Monday … 7 = Sunday (the working-hours convention). */
export function isoWeekday(dateKey: string): number {
  const day = new Date(dateKey + "T00:00:00Z").getUTCDay();
  return day === 0 ? 7 : day;
}
export function addDays(dateKey: string, days: number): string {
  return new Date(Date.parse(dateKey + "T00:00:00Z") + days * DAY_MS).toISOString().slice(0, 10);
}
/** Whole days from one date key to another (b − a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / DAY_MS);
}

/* ----------------------------------- slots ----------------------------------- */

export const slots = ["MORNING", "AFTERNOON", "FULL_DAY"] as const;
export type Slot = (typeof slots)[number];
/** 13:00 IST splits the morning and afternoon slots. */
export const MIDDAY_MINUTE = 780;
/** A slot shorter than this (after clipping to working hours) is not offered. */
export const MIN_SLOT_MINUTES = 60;

/**
 * The part of a working day a slot covers, in IST minutes of the day: the morning runs from the
 * start of work to 13:00, the afternoon from 13:00 to the end of work, the full day is all of it.
 * Returns null when the clipped window is shorter than MIN_SLOT_MINUTES. The search SQL mirrors
 * this rule (search.repository.ts); the tests keep the two in step.
 */
export function slotWindow(
  slot: Slot,
  hours: { startMinute: number; endMinute: number },
): { startMinute: number; endMinute: number } | null {
  const startMinute =
    slot === "AFTERNOON" ? Math.max(hours.startMinute, MIDDAY_MINUTE) : hours.startMinute;
  const endMinute = slot === "MORNING" ? Math.min(hours.endMinute, MIDDAY_MINUTE) : hours.endMinute;
  return endMinute - startMinute >= MIN_SLOT_MINUTES ? { startMinute, endMinute } : null;
}
