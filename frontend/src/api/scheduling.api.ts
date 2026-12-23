import type { ApiResponse } from "@/types/auth";
import { api } from "./axios";
import type {
  BookingAction,
  BookingStatus,
  ChemicalBy,
  Completion,
  SubmitWorkInput,
} from "./bookings.api";
import type { FileRef } from "./files.api";
import type { PricingBasis, Slot } from "./search.api";

interface Named {
  id: string;
  nameEn: string;
  nameTe: string;
}
type Coded = Named & { code: string };

export interface CalendarUnit {
  id: string;
  unitLabel: string;
  status: "ACTIVE" | "INACTIVE";
  equipment: {
    id: string;
    make: string;
    model: string;
    status: "ACTIVE" | "INACTIVE";
    category: Coded;
  };
}
export interface CalendarAssignment {
  id: string;
  unitId: string;
  startsAt: string;
  endsAt: string;
  selfOperated: boolean;
  operator: { id: string; fullName: string } | null;
  booking: {
    id: string;
    bookingNo: string;
    status: BookingStatus;
    slot: Slot;
    operation: Coded;
    village: Named;
    farmerName: string;
  };
}
export interface CalendarBlock {
  id: string;
  unitId: string;
  startsAt: string;
  endsAt: string;
  reason: string;
}
export interface ProviderCalendar {
  from: string;
  to: string;
  units: CalendarUnit[];
  assignments: CalendarAssignment[];
  blocks: CalendarBlock[];
}

export interface OperatorJobItem {
  id: string;
  bookingNo: string;
  status: BookingStatus;
  date: string;
  slot: Slot;
  slotStartsAt: string;
  slotEndsAt: string;
  operation: Coded;
  equipment: { id: string; make: string; model: string };
  village: Named;
  mandal: Named;
  farmer: { name: string };
}
export interface OperatorJobList {
  items: OperatorJobItem[];
  page: number;
  pageSize: number;
  total: number;
}
export interface OperatorJob {
  id: string;
  bookingNo: string;
  status: BookingStatus;
  date: string;
  slot: Slot;
  windows: { startsAt: string; endsAt: string }[];
  unit: { id: string; unitLabel: string } | null;
  operation: Coded;
  crop: Coded | null;
  equipment: { id: string; make: string; model: string; category: Coded };
  place: { village: Named; mandal: Named; district: Named };
  work: {
    pricingBasis: PricingBasis;
    areaAcres: number;
    hours: number | null;
    days: number | null;
    chemicalBy: ChemicalBy;
    instructions: string | null;
  };
  farmer: { name: string; mobile: string | null };
  provider: { name: string; mobile: string };
  plot: {
    surveyNo: string;
    location: { lat: number; lng: number; directionsUrl: string } | null;
  };
  /** No money: what may be recorded, and what was. */
  completion: Pick<
    Completion,
    "startedAt" | "workSubmittedAt" | "startableFrom" | "limits" | "actual" | "remarks"
  > & {
    proof: { photosMin: number; photosMax: number };
    photos: { before: FileRef[]; after: FileRef[] };
  };
  allowedActions: BookingAction[];
}
export type JobBucket = "upcoming" | "past";

const data = <T>(response: { data: ApiResponse<T> }) => response.data.data;
const keyed = (key: string) => ({ headers: { "Idempotency-Key": key } });

export const schedulingApi = {
  calendar: async (query: { from: string; to: string; unitId?: string }, signal?: AbortSignal) =>
    data(
      await api.get<ApiResponse<ProviderCalendar>>("/provider/calendar", { params: query, signal }),
    ),
  operatorJobs: async (query: { bucket: JobBucket; page?: number }, signal?: AbortSignal) =>
    data(
      await api.get<ApiResponse<OperatorJobList>>("/operator/jobs", {
        params: { bucket: query.bucket, page: query.page ?? 1 },
        signal,
      }),
    ),
  operatorJob: async (id: string, signal?: AbortSignal) =>
    data(await api.get<ApiResponse<OperatorJob>>(`/operator/jobs/${id}`, { signal })),
  startJob: async (id: string, otp: string, key: string) =>
    data(
      await api.post<ApiResponse<OperatorJob>>(`/operator/jobs/${id}/start`, { otp }, keyed(key)),
    ),
  submitWork: async (id: string, payload: SubmitWorkInput, key: string) =>
    data(
      await api.post<ApiResponse<OperatorJob>>(
        `/operator/jobs/${id}/submit-work`,
        payload,
        keyed(key),
      ),
    ),
};
