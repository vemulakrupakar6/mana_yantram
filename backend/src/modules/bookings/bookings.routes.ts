import { Router, type Request } from "express";
import { z, type ZodType } from "zod";
import { AppError } from "../../common/errors/app-error.js";
import { success } from "../../common/responses/success.js";
import { authenticate } from "../../middleware/authenticate.js";
import { authorize } from "../../middleware/authorize.js";
import { protectCookieOperation } from "../../middleware/csrf.js";
import { idempotent, idempotentSensitive } from "../../middleware/idempotency.js";
import { rateLimitUser } from "../../middleware/rate-limit.js";
import { validate } from "../../middleware/validate.js";
import {
  acceptSchema,
  cancelSchema,
  createBookingSchema,
  listSchema,
  providerCancelSchema,
  rejectSchema,
} from "./bookings.schema.js";
import * as service from "./bookings.service.js";
import { assignBooking, assignOptions } from "../scheduling/assignments.service.js";
import { requestReschedule, respondReschedule } from "../scheduling/reschedule.service.js";
import { assignSchema, rescheduleSchema, respondSchema } from "../scheduling/scheduling.schema.js";
import * as completion from "../completion/completion.service.js";
import {
  cashSchema,
  disputeSchema,
  splitProof,
  startJobSchema,
  submitWorkSchema,
} from "../completion/completion.schema.js";
import { issueJobOtpSchema } from "../job-otp/job-otp.schema.js";
import { issueJobOtp } from "../job-otp/job-otp.service.js";

export const details = (req: Request) => ({ requestId: String(req.id), ipAddress: req.ip });
/** A UUID route parameter; anything else is a 404 like a missing row. */
export const param = (req: Request, name = "id") => {
  const parsed = z.uuid().safeParse(req.params[name]);
  if (!parsed.success) throw new AppError(404, "NOT_FOUND", "Resource not found.");
  return parsed.data;
};
const id = (req: Request) => param(req);
export function query<T>(schema: ZodType<T>, req: Request): T {
  const parsed = schema.safeParse(req.query);
  if (!parsed.success)
    throw new AppError(
      422,
      "VALIDATION_ERROR",
      "Validation failed.",
      parsed.error.issues.map((i) => ({ field: i.path.join(".") || "query", message: i.message })),
    );
  return parsed.data;
}
/** Writes per account; reads are not limited beyond the global limiter. */
const writes = rateLimitUser("booking", 30);

/** /bookings: the farmer's side (FR-BKG-01..07, FR-ACC-02/03 alternatives). */
export const farmerBookingRoutes = Router();
farmerBookingRoutes.use(authenticate, authorize("FARMER"));
farmerBookingRoutes.post(
  "/",
  protectCookieOperation,
  writes,
  validate(createBookingSchema),
  idempotent,
  async (req, res) => {
    success(
      res,
      "Booking requested.",
      await service.createBooking(req.auth!, req.body, details(req)),
      201,
    );
  },
);
farmerBookingRoutes.get("/", async (req, res) => {
  success(res, "Bookings.", await service.listForFarmer(req.auth!, query(listSchema, req)));
});
farmerBookingRoutes.get("/:id", async (req, res) => {
  success(res, "Booking.", await service.getForFarmer(req.auth!, id(req)));
});
farmerBookingRoutes.get("/:id/alternatives", async (req, res) => {
  success(res, "Alternatives.", await service.alternatives(req.auth!, id(req)));
});
farmerBookingRoutes.post(
  "/:id/cancel",
  protectCookieOperation,
  writes,
  validate(cancelSchema),
  idempotent,
  async (req, res) => {
    success(
      res,
      "Booking cancelled.",
      await service.cancelBooking(req.auth!, id(req), "FARMER", req.body, details(req)),
    );
  },
);

/** /provider/bookings: the provider's side (FR-ACC-01..04). */
export const providerBookingRoutes = Router();
providerBookingRoutes.use(authenticate, authorize("PROVIDER"));
providerBookingRoutes.get("/", async (req, res) => {
  success(res, "Bookings.", await service.listForProvider(req.auth!, query(listSchema, req)));
});
providerBookingRoutes.get("/:id", async (req, res) => {
  success(res, "Booking.", await service.getForProvider(req.auth!, id(req)));
});
providerBookingRoutes.post(
  "/:id/accept",
  protectCookieOperation,
  writes,
  validate(acceptSchema),
  idempotent,
  async (req, res) => {
    success(
      res,
      "Booking accepted.",
      await service.acceptBooking(req.auth!, id(req), req.body, details(req)),
    );
  },
);
providerBookingRoutes.post(
  "/:id/reject",
  protectCookieOperation,
  writes,
  validate(rejectSchema),
  async (req, res) => {
    success(
      res,
      "Booking rejected.",
      await service.rejectBooking(req.auth!, id(req), req.body, details(req)),
    );
  },
);
providerBookingRoutes.post(
  "/:id/cancel",
  protectCookieOperation,
  writes,
  validate(providerCancelSchema),
  idempotent,
  async (req, res) => {
    success(
      res,
      "Booking cancelled.",
      await service.cancelBooking(req.auth!, id(req), "PROVIDER", req.body, details(req)),
    );
  },
);

/* ------------------------------ scheduling (P4) ------------------------------ */

providerBookingRoutes.get("/:id/assign-options", async (req, res) => {
  success(res, "Assignment options.", await assignOptions(req.auth!, id(req)));
});
providerBookingRoutes.post(
  "/:id/assign",
  protectCookieOperation,
  writes,
  validate(assignSchema),
  idempotent,
  async (req, res) => {
    await assignBooking(req.auth!, id(req), req.body, details(req));
    success(res, "Booking assigned.", await service.providerView(req.auth!, id(req)));
  },
);

for (const [router, role] of [
  [farmerBookingRoutes, "FARMER"],
  [providerBookingRoutes, "PROVIDER"],
] as const) {
  const view = (req: Request) =>
    role === "FARMER"
      ? service.farmerView(req.auth!, id(req))
      : service.providerView(req.auth!, id(req));
  router.post(
    "/:id/reschedule-requests",
    protectCookieOperation,
    writes,
    validate(rescheduleSchema),
    idempotent,
    async (req, res) => {
      await requestReschedule(req.auth!, id(req), role, req.body, details(req));
      success(res, "Reschedule requested.", await view(req), 201);
    },
  );
  router.post(
    "/:id/reschedule-requests/:rid/respond",
    protectCookieOperation,
    writes,
    validate(respondSchema),
    idempotent,
    async (req, res) => {
      await respondReschedule(req.auth!, id(req), param(req, "rid"), role, req.body, details(req));
      success(res, req.body.accept ? "Booking moved." : "Request declined.", await view(req));
    },
  );
}

/* ------------------------------ completion (P5) ------------------------------ */

const write = [protectCookieOperation, writes] as const;
/**
 * The farmer asks for the code to read out to the operator. The code is in this response only, so it
 * is not made idempotent (a stored response would keep it); asking again simply replaces the code.
 */
farmerBookingRoutes.post(
  "/:id/job-otp",
  protectCookieOperation,
  rateLimitUser("job-otp", 20),
  validate(issueJobOtpSchema),
  async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    success(
      res,
      "Code issued.",
      await issueJobOtp(req.auth!, id(req), req.body.purpose, details(req)),
    );
  },
);
farmerBookingRoutes.post("/:id/confirm-completion", ...write, idempotent, async (req, res) => {
  await completion.confirmCompletion(req.auth!, id(req), details(req));
  success(res, "Work confirmed.", await service.farmerView(req.auth!, id(req)));
});
farmerBookingRoutes.post(
  "/:id/dispute",
  ...write,
  validate(disputeSchema),
  idempotent,
  async (req, res) => {
    await completion.disputeWork(req.auth!, id(req), req.body, details(req));
    success(res, "Dispute raised.", await service.farmerView(req.auth!, id(req)));
  },
);
farmerBookingRoutes.post("/:id/confirm-cash", ...write, idempotent, async (req, res) => {
  await completion.confirmCash(req.auth!, id(req), details(req));
  success(res, "Cash payment confirmed.", await service.farmerView(req.auth!, id(req)));
});
farmerBookingRoutes.post(
  "/:id/dispute-cash",
  ...write,
  validate(disputeSchema),
  idempotent,
  async (req, res) => {
    await completion.disputeCash(req.auth!, id(req), req.body, details(req));
    success(res, "Dispute raised.", await service.farmerView(req.auth!, id(req)));
  },
);
// Both writes carry the farmer's job code, so the request fingerprint is a keyed HMAC.
providerBookingRoutes.post(
  "/:id/start",
  ...write,
  validate(startJobSchema),
  idempotentSensitive,
  async (req, res) => {
    await completion.startJob(req.auth!, id(req), "PROVIDER", details(req), req.body.otp);
    success(res, "Job started.", await service.providerView(req.auth!, id(req)));
  },
);
providerBookingRoutes.post(
  "/:id/submit-work",
  ...write,
  validate(submitWorkSchema),
  idempotentSensitive,
  async (req, res) => {
    const { work, proof } = splitProof(req.body);
    await completion.submitWork(req.auth!, id(req), "PROVIDER", work, details(req), proof);
    success(res, "Work submitted.", await service.providerView(req.auth!, id(req)));
  },
);
providerBookingRoutes.post(
  "/:id/cash-received",
  ...write,
  validate(cashSchema),
  idempotent,
  async (req, res) => {
    await completion.recordCash(req.auth!, id(req), req.body, details(req));
    success(res, "Cash recorded.", await service.providerView(req.auth!, id(req)));
  },
);
