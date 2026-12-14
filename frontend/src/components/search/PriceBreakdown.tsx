import { useTranslation } from "react-i18next";
import type { PaymentMode, Price, PricingBasis } from "@/api/search.api";
import { formatInr } from "@/utils/money";

/** Line items, total and what is due when (shared by the calculator and, later, booking review). */
export function PriceBreakdown({
  price,
  basis,
  paymentMode,
  showDue = true,
}: {
  price: Price;
  basis: PricingBasis;
  paymentMode: PaymentMode;
  /** The "advance now, balance later" line; off for a final bill, which shows what was paid. */
  showDue?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const inr = (paise: number) => formatInr(paise, i18n.language);
  const detail = (line: Price["lines"][number]) => {
    if (line.quantityH === null) return null;
    const qty = line.quantityH / 100;
    if (line.code === "TRAVEL") return t("lineDetailKm", { qty, rate: inr(line.unitPaise ?? 0) });
    if (line.code === "BASE")
      return t("lineDetail", { qty, unit: t("unit_" + basis), rate: inr(line.unitPaise ?? 0) });
    return t("lineDetailQty", { qty, unit: t("unit_" + basis) });
  };
  return (
    <div className="price-breakdown">
      <table>
        <caption className="sr-only">{t("priceBreakdown")}</caption>
        <tbody>
          {price.lines.map((line) => (
            <tr key={line.code}>
              <th scope="row">
                {t("line_" + line.code)}
                {detail(line) && <span className="muted line-detail">{detail(line)}</span>}
              </th>
              <td>{inr(line.amountPaise)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">{t("priceTotal")}</th>
            <td>{inr(price.totalPaise)}</td>
          </tr>
        </tfoot>
      </table>
      {showDue && (
        <p className="price-due">
          {paymentMode === "ONLINE_ADVANCE"
            ? t("advanceDue", {
                advance: inr(price.advancePaise),
                balance: inr(price.totalPaise - price.advancePaise),
              })
            : t("payOnCompletion", { total: inr(price.totalPaise) })}
        </p>
      )}
    </div>
  );
}
