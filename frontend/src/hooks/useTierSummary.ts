import { useTranslation } from "react-i18next";
import type { Tier } from "@/api/booking-settings.api";

/** "24 h or more: 100% · 6 h or more: 50% · under 6 h: 0%" in the current language. */
export function useTierSummary() {
  const { t } = useTranslation();
  return (tiers: Tier[]) =>
    tiers
      .map((tier, i) =>
        tier.hoursBefore === 0 && i > 0
          ? t("tierBelow", { hours: tiers[i - 1].hoursBefore, pct: tier.refundPct })
          : t("tierAtLeast", { hours: tier.hoursBefore, pct: tier.refundPct }),
      )
      .join(" · ");
}
