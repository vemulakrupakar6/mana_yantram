import { Router } from "express";
import { success } from "../../common/responses/success.js";
import { authenticate } from "../../middleware/authenticate.js";
import { authorize } from "../../middleware/authorize.js";
import { protectCookieOperation } from "../../middleware/csrf.js";
import { idempotentSensitive } from "../../middleware/idempotency.js";
import { rateLimitUser } from "../../middleware/rate-limit.js";
import { validate } from "../../middleware/validate.js";
import { details, param, query } from "../bookings/bookings.routes.js";
import { startJob, submitWork } from "../completion/completion.service.js";
import { splitProof, startJobSchema, submitWorkSchema } from "../completion/completion.schema.js";
import { providerCalendar } from "./calendar.service.js";
import { getJob, listJobs } from "./operator-jobs.service.js";
import { calendarSchema, operatorJobsSchema } from "./scheduling.schema.js";

/** /provider/calendar: units, reserved work and blocks for up to 31 days (FR-SCH-02). */
export const providerCalendarRoutes = Router();
providerCalendarRoutes.use(authenticate, authorize("PROVIDER"));
providerCalendarRoutes.get("/", async (req, res) => {
  success(res, "Calendar.", await providerCalendar(req.auth!, query(calendarSchema, req)));
});

/** /operator/jobs: the operator portal (FR-SCH-03). */
export const operatorJobsRoutes = Router();
operatorJobsRoutes.use(authenticate, authorize("OPERATOR"));
operatorJobsRoutes.get("/", async (req, res) => {
  success(res, "Jobs.", await listJobs(req.auth!, query(operatorJobsSchema, req)));
});
operatorJobsRoutes.get("/:id", async (req, res) => {
  success(res, "Job.", await getJob(req.auth!, param(req)));
});
const write = [protectCookieOperation, rateLimitUser("booking", 30)] as const;
// Both writes carry a job code, so the request fingerprint is a keyed HMAC (idempotentSensitive).
operatorJobsRoutes.post(
  "/:id/start",
  ...write,
  validate(startJobSchema),
  idempotentSensitive,
  async (req, res) => {
    await startJob(req.auth!, param(req), "OPERATOR", details(req), req.body.otp);
    success(res, "Job started.", await getJob(req.auth!, param(req)));
  },
);
operatorJobsRoutes.post(
  "/:id/submit-work",
  ...write,
  validate(submitWorkSchema),
  idempotentSensitive,
  async (req, res) => {
    const { work, proof } = splitProof(req.body);
    await submitWork(req.auth!, param(req), "OPERATOR", work, details(req), proof);
    success(res, "Work submitted.", await getJob(req.auth!, param(req)));
  },
);
