/** Rupees text ("1,250.5") → integer paise, or null when empty/invalid. */
export function rupeesToPaise(text: string): number | null {
  const cleaned = text.replace(/,/g, "").trim();
  if (!/^\d+(\.\d{0,2})?$/.test(cleaned)) return null;
  return Math.round(Number(cleaned) * 100);
}
export function paiseToRupees(paise: number | null | undefined): string {
  if (paise == null) return "";
  return (paise / 100).toFixed(2);
}
/** Paise → "₹1,250.50" with Indian digit grouping (whole rupees drop the decimals). */
export function formatInr(paise: number, language = "en"): string {
  return new Intl.NumberFormat(language === "te" ? "te-IN" : "en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: paise % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(paise / 100);
}
