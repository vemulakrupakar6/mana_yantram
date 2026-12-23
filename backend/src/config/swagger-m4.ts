import { object, operation, string, uuid, type Operation } from "./swagger-helpers.js";

/** Milestone 4 endpoints (search, booking, payments, scheduling). Phases add rows to `table`. */
const integer = { type: "integer" };
const number = { type: "number" };
const bool = { type: "boolean" };
const dateTime = { ...string, format: "date-time" };
const anyObject = { type: "object", additionalProperties: true };
const list = (items: unknown) => ({ type: "array", items });
const loose = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const enumOf = (...values: string[]) => ({ ...string, enum: values });
const int = (minimum: number, maximum: number) => ({ ...integer, minimum, maximum });
const hundredths = (minimum: number, maximum: number) => ({
  ...number,
  minimum,
  maximum,
  multipleOf: 0.01,
});

const tier = object({ hoursBefore: int(0, 720), refundPct: int(0, 100) });
const tiers = {
  ...list(tier),
  minItems: 1,
  maxItems: 6,
  description:
    "Ordered from the most hours before the slot to the fewest; refund % never rises; the last tier is at 0 hours. Cancelling h hours before gets the first tier with hoursBefore ≤ h.",
};

export const milestone4Schemas = {
  BookingSettings: object({
    acceptWindowMinutes: int(15, 1440),
    acceptBeforeSlotMinutes: int(0, 720),
    paymentWindowMinutes: int(15, 1440),
    advancePct: int(1, 100),
    enabledPaymentModes: {
      ...list(enumOf("ONLINE_ADVANCE", "CASH_ON_COMPLETION")),
      minItems: 1,
      uniqueItems: true,
    },
    allowCashBalance: bool,
    priceTolerancePct: int(0, 50),
    maxOpenRequestsPerPlotOperationDate: int(1, 10),
    minLeadHours: int(0, 168),
    maxDaysAhead: int(1, 180),
    rescheduleExpiryHours: int(1, 72),
    maxReschedules: int(0, 5),
    actualAreaMaxOverPct: int(0, 100),
    autoCompleteHours: { ...int(12, 720), nullable: true },
    platformFee: object({ pct: hundredths(0, 30), chargedTo: enumOf("PROVIDER", "FARMER") }),
    taxPct: hundredths(0, 28),
    rankingWeights: {
      ...object({
        distance: hundredths(0, 1),
        price: hundredths(0, 1),
        completion: hundredths(0, 1),
        rating: hundredths(0, 1),
      }),
      description: "Must add up to 1.",
    },
  }),
  CancellationRuleCreate: loose(
    {
      categoryId: { ...uuid, description: "Omit for every category" },
      districtId: { ...uuid, description: "Omit for every district" },
      tiers,
      effectiveFrom: {
        ...dateTime,
        description: "Defaults to now; at most 365 days ahead. Ends the version in force then.",
      },
      note: { ...string, minLength: 3, maxLength: 300 },
    },
    ["tiers"],
  ),
  CancellationRule: object({
    id: uuid,
    scope: enumOf("STATEWIDE", "CATEGORY", "DISTRICT", "DISTRICT_CATEGORY"),
    category: { ...anyObject, nullable: true },
    district: { ...anyObject, nullable: true },
    tiers: list(tier),
    effectiveFrom: dateTime,
    effectiveTo: { ...dateTime, nullable: true },
    status: enumOf("CURRENT", "SCHEDULED", "ENDED", "INACTIVE"),
    note: { ...string, nullable: true },
  }),
  EstimateRequest: loose(
    {
      equipmentServiceId: uuid,
      plotId: { ...uuid, description: "One of your active plots" },
      areaAcres: { ...hundredths(0.01, 1000), description: "Defaults to the plot's extent" },
      hours: { ...hundredths(0.25, 240), description: "HOUR services only; otherwise estimated" },
      days: { ...int(1, 30), description: "DAY services only; otherwise estimated" },
      date: {
        ...string,
        format: "date",
        description: "IST date; give with slot to check availability",
      },
      slot: enumOf("MORNING", "AFTERNOON", "FULL_DAY"),
      paymentMode: enumOf("ONLINE_ADVANCE", "CASH_ON_COMPLETION"),
    },
    ["equipmentServiceId", "plotId"],
  ),
  Price: object({
    lines: list(
      object({
        code: enumOf(
          "BASE",
          "MINIMUM_CHARGE",
          "TRAVEL",
          "ADJUSTMENT",
          "CHEMICAL",
          "PLATFORM_FEE",
          "TAX",
        ),
        quantityH: {
          ...integer,
          nullable: true,
          description: "Hundredths of acres, hours, days or km",
        },
        unitPaise: { ...integer, nullable: true },
        amountPaise: integer,
      }),
    ),
    basePaise: integer,
    travelPaise: integer,
    adjustmentPaise: integer,
    chemicalPaise: integer,
    platformFeePaise: integer,
    platformFeeChargedTo: enumOf("PROVIDER", "FARMER"),
    taxPaise: integer,
    totalPaise: integer,
    advancePaise: integer,
  }),
  SearchResult: object({
    equipmentServiceId: uuid,
    provider: anyObject,
    equipment: anyObject,
    rateCard: anyObject,
    distanceKm: { ...number, description: "Straight line, approximate" },
    estimate: object({
      basis: enumOf("ACRE", "HOUR", "DAY"),
      quantity: number,
      derived: bool,
      estimatedMinutes: integer,
      totalPaise: integer,
    }),
    window: object({ startsAt: dateTime, endsAt: dateTime }),
    freeUnits: integer,
    score: number,
  }),
  BookingCreate: loose(
    {
      equipmentServiceId: uuid,
      plotId: { ...uuid, description: "One of your active plots" },
      cropId: uuid,
      areaAcres: { ...hundredths(0.01, 1000), description: "Defaults to the plot's extent" },
      hours: { ...hundredths(0.25, 240), description: "HOUR services only" },
      days: { ...int(1, 30), description: "DAY services only" },
      date: { ...string, format: "date", description: "IST date" },
      slot: enumOf("MORNING", "AFTERNOON", "FULL_DAY"),
      chemicalBy: enumOf("FARMER", "PROVIDER", "NOT_APPLICABLE"),
      instructions: { ...string, maxLength: 500 },
      paymentMode: enumOf("ONLINE_ADVANCE", "CASH_ON_COMPLETION"),
    },
    ["equipmentServiceId", "plotId", "date", "slot", "paymentMode"],
  ),
  BookingAccept: loose({
    adjustmentPaise: {
      ...integer,
      description: "Change to the price, within ± priceTolerancePct of base + travel",
    },
    chemicalPaise: { ...integer, minimum: 0, description: "Only when chemicalBy is PROVIDER" },
    unitId: { ...uuid, description: "Reserve this unit; otherwise the first free one" },
    note: { ...string, maxLength: 500 },
  }),
  BookingReject: loose(
    {
      reasonCode: { ...string, description: "From /masters/rejection-reasons" },
      note: { ...string, minLength: 3, maxLength: 500, description: "Required for OTHER" },
    },
    ["reasonCode"],
  ),
  BookingCancel: loose(
    {
      reason: { ...string, minLength: 3, maxLength: 500 },
      weather: { ...bool, description: "Provider only: weather waives the farmer's fee" },
    },
    ["reason"],
  ),
  BookingAssign: loose(
    {
      operatorId: { ...uuid, description: "An active operator allowed on this machine" },
      selfOperated: { ...bool, enum: [true], description: "Instead of operatorId" },
      unitId: { ...uuid, description: "Move the reservation to this unit (swap)" },
    },
    [],
  ),
  AssignOptions: object({
    current: anyObject,
    units: list(object({ id: uuid, unitLabel: string, free: bool })),
    operators: list(object({ id: uuid, fullName: string, busy: bool })),
  }),
  RescheduleRequest: loose(
    {
      date: { ...string, format: "date", description: "IST date" },
      slot: enumOf("MORNING", "AFTERNOON", "FULL_DAY"),
      reason: { ...string, minLength: 3, maxLength: 500 },
      weather: { ...bool, description: "Bad weather: once accepted, a later cancellation is free" },
    },
    ["date", "slot", "reason"],
  ),
  RescheduleRespond: loose({ accept: bool, note: { ...string, maxLength: 500 } }, ["accept"]),
  ProviderCalendar: object({
    from: { ...string, format: "date" },
    to: { ...string, format: "date" },
    units: list(anyObject),
    assignments: list(
      object({
        id: uuid,
        unitId: uuid,
        startsAt: dateTime,
        endsAt: dateTime,
        selfOperated: bool,
        operator: { ...anyObject, nullable: true },
        booking: anyObject,
      }),
    ),
    blocks: list(
      object({ id: uuid, unitId: uuid, startsAt: dateTime, endsAt: dateTime, reason: string }),
    ),
  }),
  Booking: object({
    id: uuid,
    bookingNo: { ...string, description: "MY-<district LGD>-<YYMMDD>-<seq>" },
    version: integer,
    status: enumOf(
      "REQUESTED",
      "AWAITING_ADVANCE",
      "CONFIRMED",
      "SCHEDULED",
      "IN_PROGRESS",
      "WORK_SUBMITTED",
      "COMPLETED",
      "CLOSED",
      "REJECTED",
      "EXPIRED",
      "CANCELLED",
      "DISPUTED",
    ),
    paymentStatus: string,
    paymentMode: enumOf("ONLINE_ADVANCE", "CASH_ON_COMPLETION"),
    request: anyObject,
    schedule: list(object({ date: string, startsAt: dateTime, endsAt: dateTime })),
    price: anyObject,
    money: anyObject,
    deadlines: object({
      acceptBy: dateTime,
      payBy: { ...dateTime, nullable: true },
    }),
    timeline: list(anyObject),
    allowedActions: {
      ...list(string),
      description: "What the caller may do now; screens show only these actions",
    },
  }),
  PaymentOrderCreate: loose(
    {
      bookingId: uuid,
      purpose: {
        ...enumOf("ADVANCE", "BALANCE"),
        description: "ADVANCE while AWAITING_ADVANCE; BALANCE once COMPLETED with a balance due",
      },
    },
    ["bookingId", "purpose"],
  ),
  PaymentOrder: object({
    orderId: uuid,
    gateway: enumOf("razorpay", "fake"),
    gatewayOrderId: { ...string, description: "Pass to Razorpay Checkout as order_id" },
    keyId: { ...string, description: "Public key id for Checkout (never the secret)" },
    amountPaise: integer,
    currency: enumOf("INR"),
    purpose: enumOf("ADVANCE", "BALANCE"),
    status: enumOf("CREATED", "PAID", "ABANDONED"),
    bookingId: uuid,
    bookingNo: string,
    payBy: { ...dateTime, nullable: true },
  }),
  PaymentVerify: loose(
    {
      razorpayPaymentId: { ...string, description: "razorpay_payment_id from Checkout" },
      razorpaySignature: { ...string, description: "razorpay_signature from Checkout (hex)" },
    },
    ["razorpayPaymentId", "razorpaySignature"],
  ),
  PaymentStatus: object({
    orderId: uuid,
    status: enumOf("CREATED", "PAID", "ABANDONED"),
    outcome: {
      ...enumOf("applied", "duplicate", "late", "exception"),
      nullable: true,
      description: "What this call did with a capture, if it found one",
    },
    booking: object({ id: uuid, status: string, paymentStatus: string, paidOnlinePaise: integer }),
  }),
  StartJob: loose(
    { otp: { ...string, pattern: "^\\d{6}$", description: "The start code the farmer read out" } },
    ["otp"],
  ),
  SubmitWork: loose(
    {
      actualAreaAcres: { ...hundredths(0.01, 1000), description: "For ACRE bookings" },
      actualHours: { ...hundredths(0.25, 240), description: "For HOUR bookings" },
      actualDays: { ...int(1, 30), description: "For DAY bookings" },
      remarks: { ...string, maxLength: 1000 },
      beforePhotoIds: {
        type: "array",
        minItems: 1,
        maxItems: 5,
        items: uuid,
        description: "JOB_PHOTO files showing the plot before the work (upload with POST /files)",
      },
      afterPhotoIds: {
        type: "array",
        minItems: 1,
        maxItems: 5,
        items: uuid,
        description: "JOB_PHOTO files showing the plot after the work; geo-tagged photos only",
      },
      completionOtp: {
        ...string,
        pattern: "^\\d{6}$",
        description: "The completion code the farmer read out",
      },
    },
    ["beforePhotoIds", "afterPhotoIds", "completionOtp"],
  ),
  JobOtpRequest: loose({ purpose: enumOf("START", "COMPLETE") }, ["purpose"]),
  JobOtp: object({
    purpose: enumOf("START", "COMPLETE"),
    code: { ...string, description: "Six digits. Shown only in this response; it is not stored" },
    expiresAt: dateTime,
  }),
  Dispute: loose({ reason: { ...string, minLength: 10, maxLength: 1000 } }, ["reason"]),
  CashReceived: loose(
    { amountPaise: { ...int(1, 100_000_000), description: "Must equal the balance due" } },
    ["amountPaise"],
  ),
  PaymentHistory: object({
    items: list(
      object({
        kind: enumOf("PAYMENT", "REFUND", "CASH"),
        id: uuid,
        amountPaise: integer,
        at: dateTime,
        detail: { ...string, nullable: true, description: "Order purpose or refund reason" },
        method: { ...string, nullable: true },
        state: { ...string, nullable: true },
        booking: object({ id: uuid, bookingNo: string }),
        operation: anyObject,
      }),
    ),
    totals: object({
      paidOnlinePaise: integer,
      refundedPaise: integer,
      refundPendingPaise: integer,
      cashPaise: integer,
    }),
    page: integer,
    pageSize: integer,
    total: integer,
  }),
  ProviderEarnings: object({
    from: string,
    to: string,
    totals: object({
      jobs: integer,
      billedPaise: integer,
      platformFeePaise: integer,
      netPaise: integer,
      onlinePaise: integer,
      cashPaise: integer,
      refundedPaise: integer,
      outstandingPaise: integer,
    }),
    items: list(anyObject),
    page: integer,
    pageSize: integer,
    total: integer,
    truncated: { ...bool, description: "More than 2,000 jobs in the range; narrow it" },
  }),
  Notification: object({
    id: uuid,
    eventCode: { ...string, description: "Rendered on the client from the i18n catalogue" },
    params: anyObject,
    entityType: { ...string, nullable: true },
    entityId: { ...uuid, nullable: true },
    readAt: { ...dateTime, nullable: true },
    createdAt: dateTime,
  }),
};

export const milestone4Tags = [
  { name: "Notifications", description: "In-app notifications for the bell in the top bar" },
  { name: "Search", description: "Farmers find services for one of their plots (FR-SRC)" },
  {
    name: "Bookings",
    description:
      "Farmer requests and provider responses (FR-BKG, FR-ACC). Contacts and the plot pin appear from CONFIRMED.",
  },
  {
    name: "Payments",
    description:
      "Razorpay advance payment (FR-ACC-05): order, Checkout, server-side verify, polling and refunds",
  },
  {
    name: "Scheduling",
    description:
      "Operator assignment, unit swap, reschedule requests, the provider calendar and the operator's jobs (FR-SCH)",
  },
  {
    name: "Completion",
    description:
      "Start, work submitted, farmer confirmation or auto-complete, disputes, balance and cash (FR-EXE, P5)",
  },
  {
    name: "Money",
    description: "The farmer's payment history and the provider's earnings (read-only)",
  },
  {
    name: "Admin bookings",
    description: "Read-only booking monitor for officers, within their jurisdiction (booking.view)",
  },
  { name: "Booking settings", description: "Operational booking rules, for settings.manage" },
  {
    name: "Cancellation rules",
    description: "Versioned refund tiers by scope, for settings.manage",
  },
];

type Method = "get" | "post" | "put" | "patch" | "delete";
interface Row extends Partial<Omit<Operation, "tag" | "summary">> {
  tag: string;
  summary: string;
  open?: boolean;
}
const common = {
  422: "Validation failed",
  403: "Not allowed (role, permission, origin or CSRF header)",
};
const notFound = { 404: "Not found, or not yours" };
const paramsOf = (path: string) => [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
const settings = "settings.manage";
const bookingSettingsView = object({
  settings: { $ref: "#/components/schemas/BookingSettings" },
  defaults: { $ref: "#/components/schemas/BookingSettings" },
  updatedAt: { ...dateTime, nullable: true },
});

const table: [Method, string, Row][] = [
  [
    "get",
    "/masters/rejection-reasons",
    { tag: "Masters", summary: "Reasons a provider can give when declining a request", open: true },
  ],
  // search and pricing
  [
    "get",
    "/search/services",
    {
      tag: "Search",
      summary: "Services that can do the job on your plot, date and slot, ranked",
      description:
        "Eligibility: approved provider, active equipment and service, coverage of the plot, working hours, a free unit in the slot window, minimum lead time and booking horizon. Up to 200 candidates are priced with the booking engine and ranked by the admin's weights; 20 per page, at most 10 pages.",
      query: [
        "plotId",
        "operationId",
        "categoryId",
        "date",
        "slot",
        "areaAcres",
        "maxDistanceKm",
        "minPricePaise",
        "maxPricePaise",
        "providerTypes",
        "sort",
        "page",
      ],
      data: object({
        items: list({ $ref: "#/components/schemas/SearchResult" }),
        page: integer,
        pageSize: integer,
        total: integer,
        truncated: bool,
        query: anyObject,
      }),
      errors: { 409: "PROFILE_REQUIRED", 429: "RATE_LIMITED" },
    },
  ],
  [
    "get",
    "/search/services/map",
    {
      tag: "Search",
      summary: "The same results as GeoJSON, one point per provider at about 1 km precision",
      query: [
        "plotId",
        "operationId",
        "categoryId",
        "date",
        "slot",
        "areaAcres",
        "maxDistanceKm",
        "minPricePaise",
        "maxPricePaise",
        "providerTypes",
        "bbox",
      ],
      data: object({
        type: enumOf("FeatureCollection"),
        features: list(anyObject),
        tooMany: { ...bool, description: "More than 500 providers: zoom in or filter" },
        count: integer,
      }),
      errors: { 409: "PROFILE_REQUIRED", 429: "RATE_LIMITED" },
    },
  ],
  [
    "get",
    "/search/services/{id}",
    {
      tag: "Search",
      summary: "A listed service: provider, equipment, photos, rate card and coverage",
      description: "No mobile number, contact person, address or exact base location.",
      query: ["plotId"],
      errors: { ...notFound, 429: "RATE_LIMITED" },
    },
  ],
  [
    "post",
    "/pricing/estimate",
    {
      tag: "Search",
      summary: "Price breakdown for one service on your plot (the booking charges the same)",
      body: "EstimateRequest",
      data: object({
        equipmentServiceId: uuid,
        plotId: uuid,
        distanceKm: number,
        paymentMode: enumOf("ONLINE_ADVANCE", "CASH_ON_COMPLETION"),
        rateCard: anyObject,
        quantity: anyObject,
        price: { $ref: "#/components/schemas/Price" },
        availability: { ...anyObject, nullable: true },
        cancellation: { ...anyObject, nullable: true },
      }),
      errors: { ...notFound, 409: "PROFILE_REQUIRED", 429: "RATE_LIMITED" },
    },
  ],
  // bookings
  [
    "post",
    "/bookings",
    {
      tag: "Bookings",
      summary: "Request a booking (priced on the server, same as the estimate)",
      description:
        "Send an Idempotency-Key header. No unit is reserved until the provider accepts; the provider has until acceptBy to answer.",
      body: "BookingCreate",
      created: true,
      data: { $ref: "#/components/schemas/Booking" },
      errors: {
        409: "PROFILE_REQUIRED, SLOT_UNAVAILABLE, DUPLICATE_REQUEST, TOO_LATE_TO_REQUEST or IDEMPOTENCY_IN_PROGRESS",
        429: "RATE_LIMITED",
      },
    },
  ],
  [
    "get",
    "/bookings",
    {
      tag: "Bookings",
      summary: "Your bookings",
      query: ["bucket", "page", "pageSize"],
    },
  ],
  [
    "get",
    "/bookings/{id}",
    {
      tag: "Bookings",
      summary: "One of your bookings, with its timeline",
      data: { $ref: "#/components/schemas/Booking" },
    },
  ],
  [
    "get",
    "/bookings/{id}/alternatives",
    {
      tag: "Bookings",
      summary: "Other services for the same job after a rejection or expiry",
      errors: { 409: "INVALID_STATE" },
    },
  ],
  [
    "post",
    "/bookings/{id}/cancel",
    {
      tag: "Bookings",
      summary: "Cancel your booking (refund by the snapshotted cancellation terms)",
      description: "Send an Idempotency-Key header.",
      body: "BookingCancel",
      data: { $ref: "#/components/schemas/Booking" },
      errors: { 409: "INVALID_STATE or CONFLICT_RETRY", 429: "RATE_LIMITED" },
    },
  ],
  [
    "get",
    "/provider/bookings",
    {
      tag: "Bookings",
      summary: "Requests and bookings for your machines",
      query: ["bucket", "page", "pageSize"],
    },
  ],
  [
    "get",
    "/provider/bookings/{id}",
    {
      tag: "Bookings",
      summary: "One booking for your machines",
      data: { $ref: "#/components/schemas/Booking" },
    },
  ],
  [
    "post",
    "/provider/bookings/{id}/accept",
    {
      tag: "Bookings",
      summary: "Accept a request and reserve a unit",
      description:
        "Send an Idempotency-Key header. Online-advance bookings wait for the advance; cash bookings are confirmed at once.",
      body: "BookingAccept",
      data: { $ref: "#/components/schemas/Booking" },
      errors: {
        409: "INVALID_STATE, REQUEST_EXPIRED, UNIT_NOT_AVAILABLE, EQUIPMENT_INACTIVE, PROVIDER_NOT_ACTIVE or CONFLICT_RETRY",
        429: "RATE_LIMITED",
      },
    },
  ],
  [
    "post",
    "/provider/bookings/{id}/reject",
    {
      tag: "Bookings",
      summary: "Decline a request with a reason",
      body: "BookingReject",
      data: { $ref: "#/components/schemas/Booking" },
      errors: { 409: "INVALID_STATE", 429: "RATE_LIMITED" },
    },
  ],
  [
    "post",
    "/provider/bookings/{id}/cancel",
    {
      tag: "Bookings",
      summary: "Cancel an accepted booking (the farmer is refunded in full)",
      description: "Send an Idempotency-Key header.",
      body: "BookingCancel",
      data: { $ref: "#/components/schemas/Booking" },
      errors: { 409: "INVALID_STATE or CONFLICT_RETRY", 429: "RATE_LIMITED" },
    },
  ],
  // scheduling
  [
    "get",
    "/provider/bookings/{id}/assign-options",
    {
      tag: "Scheduling",
      summary: "Units and operators for the assign dialog, marked free or busy",
      data: { $ref: "#/components/schemas/AssignOptions" },
    },
  ],
  [
    "post",
    "/provider/bookings/{id}/assign",
    {
      tag: "Scheduling",
      summary: "Assign an operator (or yourself), optionally moving to another unit",
      description:
        "Send an Idempotency-Key header. CONFIRMED → SCHEDULED; on a SCHEDULED booking this reassigns.",
      body: "BookingAssign",
      data: { $ref: "#/components/schemas/Booking" },
      errors: {
        409: "INVALID_STATE, OPERATOR_BUSY, UNIT_NOT_AVAILABLE, PROVIDER_NOT_ACTIVE or CONFLICT_RETRY",
        429: "RATE_LIMITED",
      },
    },
  ],
  ...(["bookings", "provider/bookings"] as const).flatMap((base): [Method, string, Row][] => [
    [
      "post",
      `/${base}/{id}/reschedule-requests`,
      {
        tag: "Scheduling",
        summary: `Ask the ${base === "bookings" ? "provider" : "farmer"} to move the booking`,
        description:
          "Send an Idempotency-Key header. One pending request at a time; at most maxReschedules accepted.",
        body: "RescheduleRequest",
        created: true,
        data: { $ref: "#/components/schemas/Booking" },
        errors: {
          409: "INVALID_STATE, RESCHEDULE_PENDING, RESCHEDULE_LIMIT, SLOT_UNAVAILABLE or TOO_LATE_TO_RESCHEDULE",
          429: "RATE_LIMITED",
        },
      },
    ],
    [
      "post",
      `/${base}/{id}/reschedule-requests/{rid}/respond`,
      {
        tag: "Scheduling",
        summary: "Accept or decline the other party's request to move the booking",
        description:
          "Send an Idempotency-Key header. If the new time is no longer free the request stays pending (409).",
        body: "RescheduleRespond",
        data: { $ref: "#/components/schemas/Booking" },
        errors: {
          409: "RESCHEDULE_EXPIRED, RESCHEDULE_NOT_PENDING, RESCHEDULE_OWN_REQUEST, SLOT_UNAVAILABLE or CONFLICT_RETRY",
          429: "RATE_LIMITED",
        },
      },
    ],
  ]),
  [
    "get",
    "/provider/calendar",
    {
      tag: "Scheduling",
      summary: "Your units, reserved work and blocked periods (at most 31 days)",
      query: ["from", "to", "unitId"],
      data: { $ref: "#/components/schemas/ProviderCalendar" },
    },
  ],
  [
    "get",
    "/operator/jobs",
    {
      tag: "Scheduling",
      summary: "The operator's upcoming or past jobs",
      query: ["bucket", "page", "pageSize"],
    },
  ],
  [
    "get",
    "/operator/jobs/{id}",
    {
      tag: "Scheduling",
      summary: "One job: place, directions, farmer contact while it is yours",
      data: anyObject,
    },
  ],
  // completion
  ...(
    [
      ["provider/bookings", "Booking"],
      ["operator/jobs", "operator job"],
    ] as const
  ).flatMap(([base, view]): [Method, string, Row][] => [
    [
      "post",
      `/${base}/{id}/start`,
      {
        tag: "Completion",
        summary: "Start the job (SCHEDULED → IN_PROGRESS), from the booked day",
        description: `Send an Idempotency-Key header and the start code the farmer issued (POST /bookings/{id}/job-otp). Returns the ${view} view.`,
        body: "StartJob",
        data: view === "Booking" ? { $ref: "#/components/schemas/Booking" } : anyObject,
        errors: {
          409: "INVALID_STATE, TOO_EARLY_TO_START or CONFLICT_RETRY",
          422: "OTP_INVALID (wrong code) or OTP_NOT_ACTIVE (expired, used or too many tries)",
          429: "RATE_LIMITED",
        },
      },
    ],
    [
      "post",
      `/${base}/{id}/submit-work`,
      {
        tag: "Completion",
        summary: "Record the work done and bill it (IN_PROGRESS → WORK_SUBMITTED)",
        description: `Send an Idempotency-Key header. Give the actual in the booking's pricing unit, at most actualAreaMaxOverPct above what was booked, with 1 to 5 before and 1 to 5 after photos (JOB_PHOTO files uploaded by the caller; geo-tagged only) and the completion code the farmer issued. Returns the ${view} view.`,
        body: "SubmitWork",
        data: view === "Booking" ? { $ref: "#/components/schemas/Booking" } : anyObject,
        errors: {
          409: "INVALID_STATE or CONFLICT_RETRY",
          422: "OTP_INVALID, OTP_NOT_ACTIVE or FILE_NOT_AVAILABLE",
          429: "RATE_LIMITED",
        },
      },
    ],
  ]),
  [
    "post",
    "/bookings/{id}/job-otp",
    {
      tag: "Completion",
      summary: "Get the code to read out to the crew (start or completion)",
      description:
        "Once a crew (an operator or the provider) is assigned: a START code when it is SCHEDULED (from the booked day), a COMPLETE code when it is IN_PROGRESS. The code is in this response only (never stored or replayed, so no Idempotency-Key); it works once for 15 minutes and 5 tries, and asking again replaces it.",
      body: "JobOtpRequest",
      data: { $ref: "#/components/schemas/JobOtp" },
      errors: {
        409: "INVALID_STATE (no code is needed now) or TOO_EARLY_TO_START",
        429: "RATE_LIMITED",
      },
    },
  ],
  [
    "post",
    "/bookings/{id}/confirm-completion",
    {
      tag: "Completion",
      summary: "Accept the work and the final bill (WORK_SUBMITTED → COMPLETED)",
      description:
        "Send an Idempotency-Key header. A balance becomes due, an over-paid advance is refunded, or the booking closes.",
      data: { $ref: "#/components/schemas/Booking" },
      errors: { 409: "INVALID_STATE or CONFLICT_RETRY", 429: "RATE_LIMITED" },
    },
  ],
  [
    "post",
    "/bookings/{id}/dispute",
    {
      tag: "Completion",
      summary: "Dispute the work or the bill (WORK_SUBMITTED → DISPUTED, read-only)",
      description: "Send an Idempotency-Key header.",
      body: "Dispute",
      data: { $ref: "#/components/schemas/Booking" },
      errors: { 409: "INVALID_STATE", 429: "RATE_LIMITED" },
    },
  ],
  [
    "post",
    "/provider/bookings/{id}/cash-received",
    {
      tag: "Completion",
      summary: "Record the balance received in cash (payment status CASH_RECORDED)",
      description:
        "Send an Idempotency-Key header. The full balance only; an open online balance order is abandoned.",
      body: "CashReceived",
      data: { $ref: "#/components/schemas/Booking" },
      errors: { 409: "INVALID_STATE or CASH_NOT_ALLOWED", 429: "RATE_LIMITED" },
    },
  ],
  [
    "post",
    "/bookings/{id}/confirm-cash",
    {
      tag: "Completion",
      summary: "Confirm paying the recorded cash; the booking closes",
      description: "Send an Idempotency-Key header.",
      data: { $ref: "#/components/schemas/Booking" },
      errors: { 409: "INVALID_STATE", 429: "RATE_LIMITED" },
    },
  ],
  [
    "post",
    "/bookings/{id}/dispute-cash",
    {
      tag: "Completion",
      summary: "Say the recorded cash was not paid (COMPLETED → DISPUTED, read-only)",
      description: "Send an Idempotency-Key header.",
      body: "Dispute",
      data: { $ref: "#/components/schemas/Booking" },
      errors: { 409: "INVALID_STATE", 429: "RATE_LIMITED" },
    },
  ],
  // money pages
  [
    "get",
    "/payments/history",
    {
      tag: "Money",
      summary: "Your online payments, refunds and cash payments, newest first",
      query: ["page", "pageSize"],
      data: { $ref: "#/components/schemas/PaymentHistory" },
    },
  ],
  [
    "get",
    "/provider/earnings",
    {
      tag: "Money",
      summary: "Completed jobs in a date range (at most 366 days): billed, fee, net, how paid",
      query: ["from", "to", "page", "pageSize"],
      data: { $ref: "#/components/schemas/ProviderEarnings" },
    },
  ],
  // admin booking monitor
  [
    "get",
    "/admin/bookings",
    {
      tag: "Admin bookings",
      summary: "Bookings in your jurisdiction",
      permission: "booking.view",
      query: ["status", "districtId", "from", "to", "bookingNo", "page", "pageSize"],
    },
  ],
  [
    "get",
    "/admin/bookings/{id}",
    {
      tag: "Admin bookings",
      summary: "One booking with payments, crew and completion (no actions)",
      permission: "booking.view",
      data: anyObject,
    },
  ],
  // payments
  [
    "post",
    "/payments/orders",
    {
      tag: "Payments",
      summary: "Get the Razorpay order to pay a booking's advance or balance (reuses an open one)",
      description:
        "Send an Idempotency-Key header. The amount comes from the booking. Open Razorpay Checkout with keyId and gatewayOrderId.",
      body: "PaymentOrderCreate",
      created: true,
      data: { $ref: "#/components/schemas/PaymentOrder" },
      errors: {
        409: "INVALID_STATE or PAYMENT_WINDOW_CLOSED",
        429: "RATE_LIMITED",
        502: "PAYMENT_GATEWAY_UNAVAILABLE",
      },
    },
  ],
  [
    "post",
    "/payments/orders/{id}/verify",
    {
      tag: "Payments",
      summary: "Report Checkout success; the server checks the signature and the payment itself",
      description:
        "Idempotent: the same payment is applied once. A payment for a booking that is no longer payable is refunded in full (outcome late).",
      body: "PaymentVerify",
      data: { $ref: "#/components/schemas/PaymentStatus" },
      errors: { 422: "PAYMENT_SIGNATURE_INVALID or validation", 429: "RATE_LIMITED" },
    },
  ],
  [
    "get",
    "/payments/orders/{id}/status",
    {
      tag: "Payments",
      summary: "Order and booking payment status (checks an open order with the gateway)",
      data: { $ref: "#/components/schemas/PaymentStatus" },
      errors: { 429: "RATE_LIMITED" },
    },
  ],
  // notifications
  [
    "get",
    "/notifications",
    {
      tag: "Notifications",
      summary: "Your notifications, newest first",
      query: ["cursor", "limit", "unread"],
      data: object({
        items: list({ $ref: "#/components/schemas/Notification" }),
        nextCursor: { ...string, nullable: true },
      }),
    },
  ],
  [
    "get",
    "/notifications/unread-count",
    {
      tag: "Notifications",
      summary: "Number of unread notifications",
      data: object({ count: integer }),
    },
  ],
  [
    "post",
    "/notifications/read-all",
    {
      tag: "Notifications",
      summary: "Mark every notification read",
      data: object({ updated: integer }),
    },
  ],
  [
    "post",
    "/notifications/{id}/read",
    { tag: "Notifications", summary: "Mark one notification read" },
  ],
  // booking settings
  [
    "get",
    "/admin/settings/booking",
    {
      tag: "Booking settings",
      summary: "Current booking settings",
      permission: settings,
      data: bookingSettingsView,
    },
  ],
  [
    "put",
    "/admin/settings/booking",
    {
      tag: "Booking settings",
      summary: "Replace the booking settings",
      description:
        "Applies to new bookings only; existing bookings keep the values they were made with.",
      permission: settings,
      body: "BookingSettings",
      data: bookingSettingsView,
    },
  ],
  // cancellation rules
  [
    "get",
    "/admin/cancellation-rules",
    {
      tag: "Cancellation rules",
      summary: "List cancellation rule versions",
      permission: settings,
      query: ["categoryId", "districtId", "scope", "status", "page", "pageSize"],
    },
  ],
  [
    "get",
    "/admin/cancellation-rules/preview",
    {
      tag: "Cancellation rules",
      summary: "Refund % that applies for a cancellation h hours before the slot",
      permission: settings,
      query: ["hoursBefore", "categoryId", "districtId"],
    },
  ],
  [
    "post",
    "/admin/cancellation-rules",
    {
      tag: "Cancellation rules",
      summary: "Publish a cancellation rule version",
      permission: settings,
      body: "CancellationRuleCreate",
      created: true,
      data: { $ref: "#/components/schemas/CancellationRule" },
      errors: { 409: "RULE_CONFLICT" },
    },
  ],
  [
    "post",
    "/admin/cancellation-rules/{id}/deactivate",
    {
      tag: "Cancellation rules",
      summary: "Switch off a current or scheduled rule version",
      permission: settings,
      errors: { 409: "INVALID_STATE or LAST_STATEWIDE_RULE" },
    },
  ],
];

const paths: Record<string, Record<string, unknown>> = {};
for (const [method, path, { open, ...row }] of table) {
  paths[path] ??= {};
  paths[path][method] = operation({
    ...row,
    authenticated: !open,
    csrf: method !== "get",
    params: paramsOf(path),
    errors: {
      ...(open ? {} : method === "get" ? { 403: "Role or permission missing" } : common),
      ...(paramsOf(path).length ? notFound : {}),
      ...row.errors,
    } as Record<number, string>,
  });
}
export const milestone4Paths = paths;
