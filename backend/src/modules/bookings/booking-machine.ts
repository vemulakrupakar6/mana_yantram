import type { BookingActor, BookingStatus, PaymentMode } from "@prisma/client";
import { AppError } from "../../common/errors/app-error.js";

/**
 * The booking state machine (implementation plan §8.1). Pure: the services ask it whether an
 * actor may take an action from a status, and it lists the actions a screen may offer. The browser
 * never re-implements these rules; every booking response carries `allowedActions`.
 */
export type Action =
  | "accept"
  | "reject"
  | "expire"
  | "cancel"
  | "advancePaid"
  | "paymentTimeout"
  | "assign"
  | "reassign"
  | "start"
  | "submitWork"
  | "confirm"
  | "autoComplete"
  | "dispute"
  | "disputeCash"
  | "close";

interface Transition {
  from: BookingStatus[];
  action: Action;
  actors: BookingActor[];
  /** Where the booking goes; accept depends on the payment mode. */
  to: BookingStatus | ((ctx: { paymentMode: PaymentMode }) => BookingStatus);
}

const transitions: Transition[] = [
  {
    from: ["REQUESTED"],
    action: "accept",
    actors: ["PROVIDER"],
    to: ({ paymentMode }) => (paymentMode === "ONLINE_ADVANCE" ? "AWAITING_ADVANCE" : "CONFIRMED"),
  },
  { from: ["REQUESTED"], action: "reject", actors: ["PROVIDER"], to: "REJECTED" },
  { from: ["REQUESTED"], action: "expire", actors: ["SYSTEM"], to: "EXPIRED" },
  { from: ["REQUESTED"], action: "cancel", actors: ["FARMER"], to: "CANCELLED" },
  { from: ["AWAITING_ADVANCE"], action: "advancePaid", actors: ["SYSTEM"], to: "CONFIRMED" },
  { from: ["AWAITING_ADVANCE"], action: "paymentTimeout", actors: ["SYSTEM"], to: "CANCELLED" },
  {
    from: ["AWAITING_ADVANCE", "CONFIRMED", "SCHEDULED"],
    action: "cancel",
    actors: ["FARMER", "PROVIDER"],
    to: "CANCELLED",
  },
  { from: ["CONFIRMED"], action: "assign", actors: ["PROVIDER"], to: "SCHEDULED" },
  { from: ["SCHEDULED"], action: "reassign", actors: ["PROVIDER"], to: "SCHEDULED" },
  { from: ["SCHEDULED"], action: "start", actors: ["OPERATOR", "PROVIDER"], to: "IN_PROGRESS" },
  {
    from: ["IN_PROGRESS"],
    action: "submitWork",
    actors: ["OPERATOR", "PROVIDER"],
    to: "WORK_SUBMITTED",
  },
  { from: ["WORK_SUBMITTED"], action: "confirm", actors: ["FARMER"], to: "COMPLETED" },
  { from: ["WORK_SUBMITTED"], action: "autoComplete", actors: ["SYSTEM"], to: "COMPLETED" },
  { from: ["WORK_SUBMITTED"], action: "dispute", actors: ["FARMER"], to: "DISPUTED" },
  // The farmer says the cash the provider recorded was not paid (offered only while CASH_RECORDED).
  { from: ["COMPLETED"], action: "disputeCash", actors: ["FARMER"], to: "DISPUTED" },
  { from: ["COMPLETED"], action: "close", actors: ["SYSTEM"], to: "CLOSED" },
];

/**
 * Actions whose endpoints exist. Later phases add to this list as they ship (P3 payments, P4
 * scheduling, P5 completion), so screens never offer a button the API cannot honour.
 */
export const LIVE_ACTIONS: ReadonlySet<Action> = new Set<Action>([
  "accept",
  "reject",
  "expire",
  "cancel",
  "advancePaid",
  "paymentTimeout",
  "assign",
  "reassign",
  "start",
  "submitWork",
  "confirm",
  "autoComplete",
  "dispute",
  "close",
]);

export const OPEN_STATUSES: BookingStatus[] = [
  "REQUESTED",
  "AWAITING_ADVANCE",
  "CONFIRMED",
  "SCHEDULED",
  "IN_PROGRESS",
  "WORK_SUBMITTED",
];
/** Statuses in which a unit is reserved for the booking. */
export const RESERVING_STATUSES: BookingStatus[] = [
  "AWAITING_ADVANCE",
  "CONFIRMED",
  "SCHEDULED",
  "IN_PROGRESS",
];
/** From these statuses the provider and the assigned operator may see the exact plot location. */
export const LOCATION_VISIBLE: BookingStatus[] = [
  "CONFIRMED",
  "SCHEDULED",
  "IN_PROGRESS",
  "WORK_SUBMITTED",
];

function find(status: BookingStatus, action: Action, actor: BookingActor) {
  return transitions.find(
    (t) => t.action === action && t.from.includes(status) && t.actors.includes(actor),
  );
}
export function canTransition(status: BookingStatus, action: Action, actor: BookingActor) {
  return Boolean(find(status, action, actor));
}
/** The next status, or 409 INVALID_STATE when the action is not allowed from here. */
export function assertTransition(
  status: BookingStatus,
  action: Action,
  actor: BookingActor,
  ctx: { paymentMode: PaymentMode },
): BookingStatus {
  const t = find(status, action, actor);
  if (!t) throw new AppError(409, "INVALID_STATE", "This booking cannot be changed that way now.");
  return typeof t.to === "function" ? t.to(ctx) : t.to;
}

/** Extra, non-transition actions a screen can offer. */
export type ViewAction =
  | Action
  | "findAlternatives"
  | "payAdvance"
  | "requestReschedule"
  | "respondReschedule"
  | "payBalance"
  | "recordCash"
  | "confirmCash";
/** Statuses in which either party may ask to move the booking to another date and slot. */
export const RESCHEDULABLE: BookingStatus[] = ["CONFIRMED", "SCHEDULED"];
/** What the actor may do now (live, user-facing actions only). */
export function allowedActions(status: BookingStatus, actor: BookingActor): ViewAction[] {
  const actions: ViewAction[] = transitions
    .filter(
      (t) =>
        t.from.includes(status) &&
        t.actors.includes(actor) &&
        !t.actors.every((a) => a === "SYSTEM") &&
        LIVE_ACTIONS.has(t.action),
    )
    .map((t) => t.action);
  if (actor === "FARMER" && (status === "REJECTED" || status === "EXPIRED"))
    actions.push("findAlternatives");
  // Paying is not a transition the farmer makes (the verified capture is), but the screen offers it.
  if (actor === "FARMER" && status === "AWAITING_ADVANCE") actions.unshift("payAdvance");
  return [...new Set(actions)];
}

/** List buckets (SRS §12.1 dashboards). */
export const buckets = {
  requests: ["REQUESTED"],
  active: [
    "REQUESTED",
    "AWAITING_ADVANCE",
    "CONFIRMED",
    "SCHEDULED",
    "IN_PROGRESS",
    "WORK_SUBMITTED",
    "COMPLETED",
    "DISPUTED",
  ],
  upcoming: ["AWAITING_ADVANCE", "CONFIRMED", "SCHEDULED"],
  inProgress: ["IN_PROGRESS", "WORK_SUBMITTED"],
  past: ["COMPLETED", "CLOSED", "REJECTED", "EXPIRED", "CANCELLED"],
} satisfies Record<string, BookingStatus[]>;
export type Bucket = keyof typeof buckets;
