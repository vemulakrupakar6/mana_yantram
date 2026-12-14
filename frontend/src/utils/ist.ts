/** IST (Asia/Kolkata) date helpers for the browser; dates are YYYY-MM-DD keys like the API's. */
const keyFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
export const istToday = (now = new Date()) => keyFormat.format(now);
export function addDaysKey(key: string, days: number) {
  return new Date(Date.parse(key + "T00:00:00Z") + days * 86_400_000).toISOString().slice(0, 10);
}
/** 360 → "06:00". */
export const minutesToHhmm = (minutes: number) =>
  String(Math.floor(minutes / 60)).padStart(2, "0") + ":" + String(minutes % 60).padStart(2, "0");
const locale = (language: string) => (language === "te" ? "te-IN" : "en-IN");
/** An instant as an IST time of day, e.g. "6:00 am". */
export const istTime = (iso: string, language = "en") =>
  new Intl.DateTimeFormat(locale(language), {
    timeZone: "Asia/Kolkata",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(iso));
/** A date key in words, e.g. "Mon, 7 Dec 2026". */
export const dateKeyLabel = (key: string, language = "en") =>
  new Intl.DateTimeFormat(locale(language), {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(new Date(key + "T00:00:00Z"));
