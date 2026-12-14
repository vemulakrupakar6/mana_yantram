import type { Polygon } from "geojson";
import type { ApiResponse } from "@/types/auth";
import { api } from "./axios";

export type Slot = "MORNING" | "AFTERNOON" | "FULL_DAY";
export const slots: Slot[] = ["MORNING", "AFTERNOON", "FULL_DAY"];
export type PricingBasis = "ACRE" | "HOUR" | "DAY";
export type ProviderType = "INDIVIDUAL" | "FPO" | "CHC" | "AGENCY";
export const providerTypes: ProviderType[] = ["INDIVIDUAL", "FPO", "CHC", "AGENCY"];
export type SearchSort = "recommended" | "price" | "distance";
export type PaymentMode = "ONLINE_ADVANCE" | "CASH_ON_COMPLETION";

interface Named {
  id: string;
  nameEn: string;
  nameTe: string;
}
export interface RateCard {
  pricingBasis: PricingBasis;
  ratePaise: number;
  minChargePaise: number;
  travelMode: "NONE" | "FLAT" | "PER_KM";
  travelFlatPaise: number | null;
  travelPerKmPaise: number | null;
  freeRadiusKm: number;
  workRateAcresPerHour: number;
}
export interface ProviderCard {
  id: string;
  name: string;
  type: ProviderType;
  memberSince: string | null;
  jobsCompleted: number;
  rating: number | null;
  village: Named | null;
  mandal: Named | null;
  district: Named | null;
}
export interface SearchResult {
  equipmentServiceId: string;
  provider: ProviderCard;
  equipment: {
    id: string;
    make: string;
    model: string;
    year: number;
    category: (Named & { code: string }) | null;
    photoUrl: string | null;
  };
  rateCard: RateCard;
  distanceKm: number;
  estimate: {
    basis: PricingBasis;
    quantity: number;
    derived: boolean;
    estimatedMinutes: number;
    totalPaise: number;
  };
  window: { startsAt: string; endsAt: string };
  freeUnits: number;
  score: number;
}
export interface SearchPage {
  items: SearchResult[];
  page: number;
  pageSize: number;
  total: number;
  truncated: boolean;
}
export interface SearchFilters {
  plotId: string;
  operationId: string;
  categoryId?: string;
  date: string;
  slot: Slot;
  areaAcres?: number;
  maxDistanceKm?: number;
  maxPricePaise?: number;
  providerTypes?: ProviderType[];
}
export interface MapFeature {
  type: "Feature";
  geometry: { type: "Point"; coordinates: [number, number] };
  properties: {
    providerId: string;
    providerName: string;
    providerType: ProviderType;
    distanceKm: number;
    services: number;
    fromPaise: number;
    bestServiceId: string;
  };
}
export interface MapResult {
  type: "FeatureCollection";
  features: MapFeature[];
  tooMany: boolean;
  count: number;
}
export interface ServiceDetail {
  equipmentServiceId: string;
  operation: Named & { code: string };
  rateCard: RateCard;
  equipment: {
    id: string;
    make: string;
    model: string;
    year: number;
    capacityValue: string | null;
    capacityUnit: string | null;
    implements: string[];
    category: Named & { code: string };
    photoUrls: string[];
    activeUnits: number;
  };
  provider: ProviderCard & {
    approxLocation: { lat: number; lng: number };
    workingHours: { weekday: number; startMinute: number; endMinute: number }[];
    coverage: {
      mode: "RADIUS" | "AREAS" | null;
      radiusKm: number | null;
      circle: Polygon | null;
      areas: { mandal: Named | null; village: Named | null }[];
    };
  };
  distanceKm: number | null;
}
export type LineCode =
  "BASE" | "MINIMUM_CHARGE" | "TRAVEL" | "ADJUSTMENT" | "CHEMICAL" | "PLATFORM_FEE" | "TAX";
export interface Price {
  lines: {
    code: LineCode;
    quantityH: number | null;
    unitPaise: number | null;
    amountPaise: number;
  }[];
  basePaise: number;
  travelPaise: number;
  adjustmentPaise: number;
  chemicalPaise: number;
  platformFeePaise: number;
  platformFeeChargedTo: "PROVIDER" | "FARMER";
  taxPaise: number;
  totalPaise: number;
  advancePaise: number;
}
export interface EstimateRequest {
  equipmentServiceId: string;
  plotId: string;
  areaAcres?: number;
  hours?: number;
  days?: number;
  date?: string;
  slot?: Slot;
  paymentMode?: PaymentMode;
}
export interface Estimate {
  equipmentServiceId: string;
  plotId: string;
  distanceKm: number;
  paymentMode: PaymentMode;
  rateCard: RateCard;
  quantity: { basis: PricingBasis; value: number; derived: boolean; estimatedMinutes: number };
  price: Price;
  availability: { available: boolean; startsAt: string | null; endsAt: string | null } | null;
  cancellation: {
    ruleId: string;
    scope: string;
    tiers: { hoursBefore: number; refundPct: number }[];
  } | null;
}

/** Query-string form of the filters (arrays as comma lists, empty values left out). */
export function filterParams(filters: Partial<SearchFilters>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(filters)) {
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value)) {
      if (value.length) out[key] = value.join(",");
    } else out[key] = String(value);
  }
  return out;
}

export const searchApi = {
  search: async (
    filters: SearchFilters & { sort?: SearchSort; page?: number },
    signal?: AbortSignal,
  ) =>
    (
      await api.get<ApiResponse<SearchPage>>("/search/services", {
        params: filterParams(filters),
        signal,
      })
    ).data.data,
  map: async (
    filters: SearchFilters & { bbox?: [number, number, number, number] },
    signal?: AbortSignal,
  ) => {
    const { bbox, ...rest } = filters;
    return (
      await api.get<ApiResponse<MapResult>>("/search/services/map", {
        params: { ...filterParams(rest), ...(bbox ? { bbox: bbox.join(",") } : {}) },
        signal,
      })
    ).data.data;
  },
  detail: async (id: string, plotId?: string, signal?: AbortSignal) =>
    (
      await api.get<ApiResponse<ServiceDetail>>("/search/services/" + id, {
        params: plotId ? { plotId } : {},
        signal,
      })
    ).data.data,
  estimate: async (body: EstimateRequest) =>
    (await api.post<ApiResponse<Estimate>>("/pricing/estimate", body)).data.data,
};
