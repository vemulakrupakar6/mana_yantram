import { Router } from "express";
import { success } from "../../common/responses/success.js";
import { authenticate } from "../../middleware/authenticate.js";
import { authorize } from "../../middleware/authorize.js";
import { protectCookieOperation } from "../../middleware/csrf.js";
import { idempotent } from "../../middleware/idempotency.js";
import { rateLimitUser } from "../../middleware/rate-limit.js";
import { validate } from "../../middleware/validate.js";
import { details, param, query } from "../bookings/bookings.routes.js";
import { startJob, submitWork } from "../completion/completion.service.js";
import { submitWorkSchema } from "../completion/completion.schema.js";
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
operatorJobsRoutes.post("/:id/start", ...write, idempotent, async (req, res) => {
  await startJob(req.auth!, param(req), "OPERATOR", details(req));
  success(res, "Job started.", await getJob(req.auth!, param(req)));
});
operatorJobsRoutes.post(
  "/:id/submit-work",
  ...write,
  validate(submitWorkSchema),
  idempotent,
  async (req, res) => {
    await submitWork(req.auth!, param(req), "OPERATOR", req.body, details(req));
    success(res, "Work submitted.", await getJob(req.auth!, param(req)));
  },
);
