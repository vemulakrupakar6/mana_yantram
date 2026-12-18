import type { Page } from "@/types/admin";
import type { ApiResponse } from "@/types/auth";
import { api } from "./axios";

export const paymentModes = ["ONLINE_ADVANCE", "CASH_ON_COMPLETION"] as const;
export type PaymentMode = (typeof paymentModes)[number];

export interface BookingSettings {
  acceptWindowMinutes: number;
  acceptBeforeSlotMinutes: number;
  paymentWindowMinutes: number;
  advancePct: number;
  enabledPaymentModes: PaymentMode[];
  allowCashBalance: boolean;
  priceTolerancePct: number;
  maxOpenRequestsPerPlotOperationDate: number;
  minLeadHours: number;
  maxDaysAhead: number;
  rescheduleExpiryHours: number;
  maxReschedules: number;
  actualAreaMaxOverPct: number;
  autoCompleteHours: number | null;
  platformFee: { pct: number; chargedTo: "PROVIDER" | "FARMER" };
  taxPct: number;
  rankingWeights: { distance: number; price: number; completion: number; rating: number };
}
export interface BookingSettingsView {
  settings: BookingSettings;
  defaults: BookingSettings;
  updatedAt: string | null;
}

export interface Tier {
  hoursBefore: number;
  refundPct: number;
}
export type RuleScope = "STATEWIDE" | "CATEGORY" | "DISTRICT" | "DISTRICT_CATEGORY";
export type RuleStatus = "CURRENT" | "SCHEDULED" | "ENDED" | "INACTIVE";
export interface CancellationRule {
  id: string;
  scope: RuleScope;
  status: RuleStatus;
  tiers: Tier[];
  effectiveFrom: string;
  effectiveTo: string | null;
  note: string | null;
  category: { id: string; code: string; nameEn: string; nameTe: string } | null;
  district: { id: string; nameEn: string; nameTe: string } | null;
}
export interface RuleCreate {
  categoryId?: string;
  districtId?: string;
  tiers: Tier[];
  effectiveFrom?: string;
  note?: string;
}
export interface RulePreview {
  refundPct: number;
  rule: { id: string; scope: RuleScope; tiers: Tier[]; effectiveFrom: string };
}

export const bookingSettingsApi = {
  get: async () =>
    (await api.get<ApiResponse<BookingSettingsView>>("/admin/settings/booking")).data.data,
  update: async (settings: BookingSettings) =>
    (await api.put<ApiResponse<BookingSettingsView>>("/admin/settings/booking", settings)).data
      .data,
};

export const cancellationRulesApi = {
  list: async (query: { status?: RuleStatus; page?: number } = {}) =>
    (
      await api.get<ApiResponse<Page<CancellationRule>>>("/admin/cancellation-rules", {
        params: {
          pageSize: 50,
          page: query.page ?? 1,
          ...(query.status ? { status: query.status } : {}),
        },
      })
    ).data.data,
  create: async (payload: RuleCreate) =>
    (await api.post<ApiResponse<CancellationRule>>("/admin/cancellation-rules", payload)).data.data,
  deactivate: async (id: string) =>
    (
      await api.post<ApiResponse<CancellationRule>>(
        "/admin/cancellation-rules/" + id + "/deactivate",
      )
    ).data.data,
  preview: async (query: { hoursBefore: number; categoryId?: string; districtId?: string }) =>
    (
      await api.get<ApiResponse<RulePreview>>("/admin/cancellation-rules/preview", {
        params: query,
      })
    ).data.data,
};

/**
 * Same checks as the server (cancellation-policy.ts), so the admin sees problems before
 * publishing. Returns an i18n key, or null when the tiers are valid.
 */
export function tierProblem(tiers: Tier[]): string | null {
  if (tiers.length < 1 || tiers.length > 6) return "tiersCount";
  for (const tier of tiers) {
    if (!Number.isInteger(tier.hoursBefore) || tier.hoursBefore < 0 || tier.hoursBefore > 720)
      return "tiersHoursRange";
    if (!Number.isInteger(tier.refundPct) || tier.refundPct < 0 || tier.refundPct > 100)
      return "tiersPctRange";
  }
  for (let i = 1; i < tiers.length; i++) {
    if (tiers[i].hoursBefore >= tiers[i - 1].hoursBefore) return "tiersOrder";
    if (tiers[i].refundPct > tiers[i - 1].refundPct) return "tiersRising";
  }
  if (tiers[tiers.length - 1].hoursBefore !== 0) return "tiersLastZero";
  return null;
}
