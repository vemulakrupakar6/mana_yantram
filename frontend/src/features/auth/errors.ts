import axios from "axios";
import type { FieldPath, FieldValues, UseFormSetError } from "react-hook-form";
import type { ApiError } from "@/types/auth";

const labels: Record<string, string> = {
  INVALID_CREDENTIALS: "invalidCredentials",
  USERNAME_TAKEN: "usernameTaken",
  RATE_LIMITED: "rateLimited",
  INVALID_SESSION: "sessionExpired",
  INCORRECT_CURRENT_PASSWORD: "invalidCurrent",
  VALIDATION_ERROR: "validation",
  ACCESS_DENIED: "denied",
  ACCOUNT_DEACTIVATED: "accountDeactivated",
  PASSWORD_CHANGE_REQUIRED: "passwordChangeRequired",
  MOBILE_TAKEN: "mobileTaken",
  ROLE_EXISTS: "roleExists",
  ROLE_NOT_GRANTABLE: "roleNotGrantable",
  OUT_OF_JURISDICTION: "outOfJurisdiction",
  INVALID_STATE: "invalidState",
  NOT_FOUND: "notFound",
  AADHAAR_TAKEN: "aadhaarTaken",
  PROFILE_EXISTS: "profileExists",
  PROFILE_REQUIRED: "profileRequired",
  PLOT_LIMIT: "plotLimit",
  SERVICE_EXISTS: "serviceExists",
  UNIT_LIMIT: "unitLimit",
  BLOCK_OVERLAP: "blockOverlap",
  APPLICATION_INCOMPLETE: "applicationIncomplete",
  RATE_ABOVE_CAP: "rateAboveCap",
  CAP_EXISTS: "capExists",
  RULE_CONFLICT: "ruleConflict",
  LAST_STATEWIDE_RULE: "lastStatewideRule",
  SLOT_UNAVAILABLE: "errSlotUnavailable",
  DUPLICATE_REQUEST: "errDuplicateRequest",
  TOO_LATE_TO_REQUEST: "errTooLateToRequest",
  REQUEST_EXPIRED: "errRequestExpired",
  UNIT_NOT_AVAILABLE: "errUnitNotAvailable",
  OPERATOR_BUSY: "errOperatorBusy",
  EQUIPMENT_INACTIVE: "errEquipmentInactive",
  PROVIDER_NOT_ACTIVE: "errProviderNotActive",
  CONFLICT_RETRY: "errConflictRetry",
  BLOCK_CONFLICTS_BOOKING: "errBlockConflictsBooking",
  IDEMPOTENCY_IN_PROGRESS: "errInProgress",
  PAYMENT_WINDOW_CLOSED: "errPaymentWindowClosed",
  PAYMENT_GATEWAY_UNAVAILABLE: "errPaymentGatewayUnavailable",
  PAYMENT_SIGNATURE_INVALID: "errPaymentSignatureInvalid",
  NO_RESERVATION: "errNoReservation",
  RESCHEDULE_PENDING: "errReschedulePending",
  RESCHEDULE_LIMIT: "errRescheduleLimit",
  RESCHEDULE_EXPIRED: "errRescheduleExpired",
  RESCHEDULE_NOT_PENDING: "errRescheduleNotPending",
  RESCHEDULE_OWN_REQUEST: "errRescheduleOwnRequest",
  TOO_LATE_TO_RESCHEDULE: "errTooLateToReschedule",
  OPERATOR_HAS_JOBS: "errOperatorHasJobs",
  UNIT_HAS_BOOKINGS: "errUnitHasBookings",
  EQUIPMENT_HAS_BOOKINGS: "errEquipmentHasBookings",
  TOO_EARLY_TO_START: "errTooEarlyToStart",
  CASH_NOT_ALLOWED: "errCashNotAllowed",
  LGD_CODE_TAKEN: "errLgdCodeTaken",
  CODE_TAKEN: "errCodeTaken",
  PARENT_INACTIVE: "errParentInactive",
  PROTECTED_MASTER: "errProtectedMaster",
  OPERATION_IN_USE: "errOperationInUse",
  OTP_INVALID: "errOtpInvalid",
  OTP_NOT_ACTIVE: "errOtpNotActive",
};
export function errorKey(error: unknown) {
  return axios.isAxiosError<ApiError>(error)
    ? (labels[error.response?.data?.code ?? ""] ?? "error")
    : "error";
}
/**
 * Maps the API's per-field errors (422 / 409) onto react-hook-form. Returns true when at least
 * one field error was applied; otherwise the caller should show a form-level message.
 */
export function applyServerErrors<T extends FieldValues>(
  error: unknown,
  setError: UseFormSetError<T>,
  known?: readonly string[],
) {
  if (!axios.isAxiosError<ApiError>(error)) return false;
  let applied = false;
  for (const item of error.response?.data?.errors ?? []) {
    if (known && !known.includes(item.field)) continue;
    // The cap message carries the allowed amount, so it is shown as sent by the server.
    const code = error.response?.data?.code ?? "";
    setError(item.field as FieldPath<T>, {
      message: code === "RATE_ABOVE_CAP" ? item.message : (labels[code] ?? "validation"),
    });
    applied = true;
  }
  return applied;
}
