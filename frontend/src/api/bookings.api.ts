import type { ApiResponse } from "@/types/auth";
import { api } from "./axios";
import type { FileRef } from "./files.api";
import type { PaymentMode, Price, PricingBasis, SearchPage, Slot } from "./search.api";

export type BookingStatus =
  | "REQUESTED"
  | "AWAITING_ADVANCE"
  | "CONFIRMED"
  | "SCHEDULED"
  | "IN_PROGRESS"
  | "WORK_SUBMITTED"
  | "COMPLETED"
  | "CLOSED"
  | "REJECTED"
  | "EXPIRED"
  | "CANCELLED"
  | "DISPUTED";
export type PaymentStatus =
  | "NOT_DUE"
  | "ADVANCE_DUE"
  | "ADVANCE_PAID"
  | "BALANCE_DUE"
  | "CASH_RECORDED"
  | "PAID"
  | "REFUND_PENDING"
  | "REFUNDED"
  | "PARTIALLY_REFUNDED";
export type ChemicalBy = "FARMER" | "PROVIDER" | "NOT_APPLICABLE";
export const chemicalOptions: ChemicalBy[] = ["NOT_APPLICABLE", "FARMER", "PROVIDER"];
export type BookingActor = "FARMER" | "PROVIDER" | "OPERATOR" | "SYSTEM" | "ADMIN";
/** What the server says the caller may do now; screens offer only these. */
export type BookingAction =
  | "accept"
  | "reject"
  | "cancel"
  | "findAlternatives"
  | "payAdvance"
  | "assign"
  | "reassign"
  | "requestReschedule"
  | "respondReschedule"
  | "start"
  | "submitWork"
  | "confirm"
  | "dispute"
  | "payBalance"
  | "recordCash"
  | "confirmCash"
  | "disputeCash"
  | (string & {});
export type RescheduleStatus = "PENDING" | "ACCEPTED" | "DECLINED" | "EXPIRED" | "WITHDRAWN";
export interface RescheduleRequest {
  id: string;
  requestedBy: "FARMER" | "PROVIDER";
  /** True when the caller made the request. */
  mine: boolean;
  from: { date: string; slot: Slot };
  to: { date: string; slot: Slot };
  reason: string;
  weather: boolean;
  status: RescheduleStatus;
  expiresAt: string;
  respondedAt: string | null;
  responseNote: string | null;
  createdAt: string;
}
export interface RescheduleState {
  pending: RescheduleRequest | null;
  accepted: number;
  max: number;
  history: RescheduleRequest[];
}
/** Who works the job, once assigned; the operator's mobile only from CONFIRMED. */
export interface Crew {
  selfOperated: boolean;
  operator: { id: string; name: string; mobile: string | null } | null;
}
export type RefundReason =
  | "CANCELLATION"
  | "PROVIDER_CANCELLED"
  | "REJECTED_AFTER_PAYMENT"
  | "LATE_PAYMENT"
  | "OVERPAID_ADVANCE";
export interface BookingPayments {
  transactions: {
    id: string;
    amountPaise: number;
    method: string | null;
    capturedAt: string;
    purpose: "ADVANCE" | "BALANCE";
  }[];
  refunds: {
    id: string;
    amountPaise: number;
    reason: RefundReason;
    status: "PENDING" | "PROCESSED" | "FAILED";
    createdAt: string;
    processedAt: string | null;
  }[];
}
/** Execution and settlement (P5): what was done, the final bill and what is still owed. */
export interface Completion {
  startedAt: string | null;
  workSubmittedAt: string | null;
  completedAt: string | null;
  closedAt: string | null;
  autoCompleteAt: string | null;
  /** The job may be started from here (start of the booked day, IST). */
  startableFrom: string;
  /** Booked quantity and the most that may be recorded, in the pricing unit. */
  limits: { basis: PricingBasis; booked: number; max: number };
  actual: { basis: PricingBasis; value: number } | null;
  remarks: string | null;
  /** How many before and after photos closing the job needs and allows. */
  proof: { photosMin: number; photosMax: number };
  /** The photos recorded when the work was submitted. */
  photos: { before: FileRef[]; after: FileRef[] };
  finalPrice: Price | null;
  finalAmountPaise: number | null;
  /** Still owed after the work (negative while an over-paid advance is refunded). */
  balancePaise: number | null;
  cash: {
    allowed: boolean;
    collectedPaise: number;
    recordedAt: string | null;
    confirmedAt: string | null;
  };
  disputeReason: string | null;
}
export interface SubmitWorkInput {
  actualAreaAcres?: number;
  actualHours?: number;
  actualDays?: number;
  remarks?: string;
  /** The before and after photos (JOB_PHOTO file ids) and the farmer's completion code. */
  beforePhotoIds: string[];
  afterPhotoIds: string[];
  completionOtp: string;
}
export type JobOtpPurpose = "START" | "COMPLETE";
/** Whether the farmer can ask for a code now (never the code itself). */
export interface JobOtpSummary {
  purpose: JobOtpPurpose;
  canIssue: boolean;
  activeUntil: string | null;
}
/** Shown once, to the farmer who asked; not stored. */
export interface JobOtp {
  purpose: JobOtpPurpose;
  code: string;
  expiresAt: string;
}
export type Bucket = "requests" | "active" | "upcoming" | "inProgress" | "past";

interface Named {
  id: string;
  nameEn: string;
  nameTe: string;
}
type Coded = Named & { code: string };

export interface BookingEvent {
  action: string;
  fromStatus: BookingStatus | null;
  toStatus: BookingStatus;
  actorRole: BookingActor;
  reason: string | null;
  createdAt: string;
}
export interface Booking {
  id: string;
  bookingNo: string;
  version: number;
  status: BookingStatus;
  paymentStatus: PaymentStatus;
  paymentMode: PaymentMode;
  operation: Coded;
  equipment: {
    id: string;
    make: string;
    model: string;
    year: number;
    category: Coded;
  };
  crop: Coded | null;
  place: { village: Named; mandal: Named; district: Named };
  request: {
    equipmentServiceId: string;
    pricingBasis: PricingBasis;
    areaAcres: number;
    hours: number | null;
    days: number | null;
    date: string;
    slot: Slot;
    chemicalBy: ChemicalBy;
    instructions: string | null;
  };
  schedule: { date: string; startsAt: string; endsAt: string }[];
  price: {
    estimate: Price;
    confirmed: Price | null;
    totalPaise: number;
    advancePaise: number;
    quantity: { basis: PricingBasis; value: number; derived: boolean };
  };
  money: {
    paidOnlinePaise: number;
    cashCollectedPaise: number;
    refundedPaise: number;
    cancellationFeePaise: number;
  };
  cancellationTerms: { tiers: { hoursBefore: number; refundPct: number }[] } | null;
  distanceKm: number;
  deadlines: { acceptBy: string; payBy: string | null };
  rejection: {
    reason: { code: string; nameEn: string; nameTe: string };
    note: string | null;
  } | null;
  cancellation: {
    byRole: BookingActor;
    reason: string | null;
    at: string;
    weatherWaiver: boolean;
  } | null;
  timeline: BookingEvent[];
  payments: BookingPayments;
  crew: Crew | null;
  reschedule: RescheduleState;
  completion: Completion;
  allowedActions: BookingAction[];
  createdAt: string;
  updatedAt: string;
}
export interface FarmerBooking extends Booking {
  jobOtp: JobOtpSummary | null;
  plot: { id: string; surveyNo: string };
  provider: { id: string; name: string; type: string; mobile: string | null };
}
export interface ProviderBooking extends Booking {
  farmer: { name: string; mobile: string | null };
  plot: {
    surveyNo: string;
    location: { lat: number; lng: number; directionsUrl: string } | null;
  };
  reservedUnits: {
    startsAt: string;
    endsAt: string;
    selfOperated: boolean;
    unit: { id: string; unitLabel: string };
    operator: { id: string; fullName: string; user: { mobile: string | null } } | null;
  }[];
  /** How far the price may be moved at acceptance, either way. */
  adjustmentLimitPaise: number;
}
export interface BookingListItem {
  id: string;
  bookingNo: string;
  status: BookingStatus;
  paymentStatus: PaymentStatus;
  paymentMode: PaymentMode;
  date: string;
  slot: Slot;
  totalPaise: number;
  acceptDeadline: string;
  paymentDeadline: string | null;
  createdAt: string;
  operation: Coded;
  village: Named;
  provider?: { id: string; name: string };
  farmer?: { name: string };
  allowedActions: BookingAction[];
}
/** Read-only booking for the officer's monitor. */
export interface AdminBooking extends Booking {
  farmer: { name: string; mobile: string | null };
  provider: { id: string; name: string; mobile: string | null };
  plot: { surveyNo: string; location: { lat: number; lng: number } };
  disputeReason: string | null;
}
export interface AdminBookingItem extends BookingListItem {
  district: Named;
  disputed: boolean;
}
export interface AdminBookingQuery {
  status?: BookingStatus;
  from?: string;
  to?: string;
  bookingNo?: string;
  page?: number;
}
export interface BookingList {
  items: BookingListItem[];
  page: number;
  pageSize: number;
  total: number;
}
export interface CreateBookingRequest {
  equipmentServiceId: string;
  plotId: string;
  cropId?: string;
  areaAcres?: number;
  hours?: number;
  days?: number;
  date: string;
  slot: Slot;
  chemicalBy: ChemicalBy;
  instructions?: string;
  paymentMode: PaymentMode;
}
export interface AcceptRequest {
  adjustmentPaise: number;
  chemicalPaise: number;
  unitId?: string;
  note?: string;
}
export interface RejectionReason {
  code: string;
  nameEn: string;
  nameTe: string;
}
export type Alternatives = SearchPage & { dateUnavailable: boolean };
export interface RescheduleInput {
  date: string;
  slot: Slot;
  reason: string;
  weather: boolean;
}
export interface AssignRequest {
  operatorId?: string;
  selfOperated?: true;
  unitId?: string;
}
export interface AssignOptions {
  current: { unitId: string; operatorId: string | null; selfOperated: boolean } | null;
  units: { id: string; unitLabel: string; registrationNo: string | null; free: boolean }[];
  operators: { id: string; fullName: string; busy: boolean }[];
}

const data = <T>(response: { data: ApiResponse<T> }) => response.data.data;
/** Writes that move money or reserve machines carry a key so a retried click is harmless. */
const keyed = (key: string) => ({ headers: { "Idempotency-Key": key } });
export const newIdempotencyKey = () => crypto.randomUUID();
const listParams = (query: { bucket?: Bucket; page?: number }) => ({
  ...(query.bucket ? { bucket: query.bucket } : {}),
  page: query.page ?? 1,
});

export const farmerBookingsApi = {
  create: async (payload: CreateBookingRequest, key: string) =>
    data(await api.post<ApiResponse<FarmerBooking>>("/bookings", payload, keyed(key))),
  list: async (query: { bucket?: Bucket; page?: number }, signal?: AbortSignal) =>
    data(
      await api.get<ApiResponse<BookingList>>("/bookings", { params: listParams(query), signal }),
    ),
  get: async (id: string, signal?: AbortSignal) =>
    data(await api.get<ApiResponse<FarmerBooking>>(`/bookings/${id}`, { signal })),
  cancel: async (id: string, reason: string, key: string) =>
    data(
      await api.post<ApiResponse<FarmerBooking>>(`/bookings/${id}/cancel`, { reason }, keyed(key)),
    ),
  alternatives: async (id: string, signal?: AbortSignal) =>
    data(await api.get<ApiResponse<Alternatives>>(`/bookings/${id}/alternatives`, { signal })),
  requestReschedule: async (id: string, payload: RescheduleInput, key: string) =>
    data(
      await api.post<ApiResponse<FarmerBooking>>(
        `/bookings/${id}/reschedule-requests`,
        payload,
        keyed(key),
      ),
    ),
  /** Not idempotent on purpose: the code is in this response only. */
  issueJobOtp: async (id: string, purpose: JobOtpPurpose) =>
    data(await api.post<ApiResponse<JobOtp>>(`/bookings/${id}/job-otp`, { purpose })),
  confirmCompletion: async (id: string, key: string) =>
    data(
      await api.post<ApiResponse<FarmerBooking>>(
        `/bookings/${id}/confirm-completion`,
        {},
        keyed(key),
      ),
    ),
  dispute: async (id: string, reason: string, key: string) =>
    data(
      await api.post<ApiResponse<FarmerBooking>>(`/bookings/${id}/dispute`, { reason }, keyed(key)),
    ),
  confirmCash: async (id: string, key: string) =>
    data(
      await api.post<ApiResponse<FarmerBooking>>(`/bookings/${id}/confirm-cash`, {}, keyed(key)),
    ),
  disputeCash: async (id: string, reason: string, key: string) =>
    data(
      await api.post<ApiResponse<FarmerBooking>>(
        `/bookings/${id}/dispute-cash`,
        { reason },
        keyed(key),
      ),
    ),
  respondReschedule: async (
    id: string,
    requestId: string,
    payload: { accept: boolean; note?: string },
    key: string,
  ) =>
    data(
      await api.post<ApiResponse<FarmerBooking>>(
        `/bookings/${id}/reschedule-requests/${requestId}/respond`,
        payload,
        keyed(key),
      ),
    ),
};

export const providerBookingsApi = {
  list: async (query: { bucket?: Bucket; page?: number }, signal?: AbortSignal) =>
    data(
      await api.get<ApiResponse<BookingList>>("/provider/bookings", {
        params: listParams(query),
        signal,
      }),
    ),
  get: async (id: string, signal?: AbortSignal) =>
    data(await api.get<ApiResponse<ProviderBooking>>(`/provider/bookings/${id}`, { signal })),
  accept: async (id: string, payload: AcceptRequest, key: string) =>
    data(
      await api.post<ApiResponse<ProviderBooking>>(
        `/provider/bookings/${id}/accept`,
        payload,
        keyed(key),
      ),
    ),
  reject: async (id: string, payload: { reasonCode: string; note?: string }) =>
    data(await api.post<ApiResponse<ProviderBooking>>(`/provider/bookings/${id}/reject`, payload)),
  cancel: async (id: string, payload: { reason: string; weather: boolean }, key: string) =>
    data(
      await api.post<ApiResponse<ProviderBooking>>(
        `/provider/bookings/${id}/cancel`,
        payload,
        keyed(key),
      ),
    ),
  assignOptions: async (id: string, signal?: AbortSignal) =>
    data(
      await api.get<ApiResponse<AssignOptions>>(`/provider/bookings/${id}/assign-options`, {
        signal,
      }),
    ),
  assign: async (id: string, payload: AssignRequest, key: string) =>
    data(
      await api.post<ApiResponse<ProviderBooking>>(
        `/provider/bookings/${id}/assign`,
        payload,
        keyed(key),
      ),
    ),
  requestReschedule: async (id: string, payload: RescheduleInput, key: string) =>
    data(
      await api.post<ApiResponse<ProviderBooking>>(
        `/provider/bookings/${id}/reschedule-requests`,
        payload,
        keyed(key),
      ),
    ),
  respondReschedule: async (
    id: string,
    requestId: string,
    payload: { accept: boolean; note?: string },
    key: string,
  ) =>
    data(
      await api.post<ApiResponse<ProviderBooking>>(
        `/provider/bookings/${id}/reschedule-requests/${requestId}/respond`,
        payload,
        keyed(key),
      ),
    ),
  /** Needs the start code the farmer read out. */
  start: async (id: string, otp: string, key: string) =>
    data(
      await api.post<ApiResponse<ProviderBooking>>(
        `/provider/bookings/${id}/start`,
        { otp },
        keyed(key),
      ),
    ),
  submitWork: async (id: string, payload: SubmitWorkInput, key: string) =>
    data(
      await api.post<ApiResponse<ProviderBooking>>(
        `/provider/bookings/${id}/submit-work`,
        payload,
        keyed(key),
      ),
    ),
  recordCash: async (id: string, amountPaise: number, key: string) =>
    data(
      await api.post<ApiResponse<ProviderBooking>>(
        `/provider/bookings/${id}/cash-received`,
        { amountPaise },
        keyed(key),
      ),
    ),
  rejectionReasons: async () =>
    data(await api.get<ApiResponse<RejectionReason[]>>("/masters/rejection-reasons")),
};

export const adminBookingsApi = {
  list: async (query: AdminBookingQuery, signal?: AbortSignal) =>
    data(
      await api.get<ApiResponse<BookingList & { items: AdminBookingItem[] }>>("/admin/bookings", {
        params: Object.fromEntries(
          Object.entries(query).filter(([, v]) => v !== undefined && v !== ""),
        ),
        signal,
      }),
    ),
  get: async (id: string, signal?: AbortSignal) =>
    data(await api.get<ApiResponse<AdminBooking>>(`/admin/bookings/${id}`, { signal })),
};
