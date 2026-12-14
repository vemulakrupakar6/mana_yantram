import { Router, type Request } from "express";
import { z, type ZodType } from "zod";
import { AppError } from "../../common/errors/app-error.js";
import { success } from "../../common/responses/success.js";
import { authenticate } from "../../middleware/authenticate.js";
import { requirePermission } from "../../middleware/authorize.js";
import { protectCookieOperation } from "../../middleware/csrf.js";
import { validate } from "../../middleware/validate.js";
import { permissions } from "../rbac/roles.js";
import * as rules from "../cancellation-rules/cancellation-rules.service.js";
import * as booking from "./booking-settings.js";

const details = (req: Request) => ({ requestId: String(req.id), ipAddress: req.ip });
function query<T>(schema: ZodType<T>, req: Request): T {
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

/**
 * /admin/settings/booking and /admin/cancellation-rules, for holders of settings.manage.
 * Guards are per route because this router is mounted at /admin beside other routers.
 */
export const settingsAdminRoutes = Router();
const guard = [authenticate, requirePermission(permissions.settingsManage)];

settingsAdminRoutes.get("/settings/booking", ...guard, async (_req, res) => {
  success(res, "Booking settings.", await booking.readForAdmin());
});
settingsAdminRoutes.put(
  "/settings/booking",
  ...guard,
  protectCookieOperation,
  validate(booking.bookingSettingsSchema),
  async (req, res) => {
    success(
      res,
      "Booking settings updated.",
      await booking.update(req.auth!, req.body, details(req)),
    );
  },
);

settingsAdminRoutes.get("/cancellation-rules", ...guard, async (req, res) => {
  success(res, "Cancellation rules.", await rules.listRules(query(rules.listRulesSchema, req)));
});
settingsAdminRoutes.get("/cancellation-rules/preview", ...guard, async (req, res) => {
  success(res, "Cancellation preview.", await rules.preview(query(rules.previewSchema, req)));
});
settingsAdminRoutes.post(
  "/cancellation-rules",
  ...guard,
  protectCookieOperation,
  validate(rules.createRuleSchema),
  async (req, res) => {
    success(
      res,
      "Cancellation rule published.",
      await rules.createRule(req.auth!, req.body, details(req)),
      201,
    );
  },
);
settingsAdminRoutes.post(
  "/cancellation-rules/:id/deactivate",
  ...guard,
  protectCookieOperation,
  async (req, res) => {
    const id = z.uuid().safeParse(req.params.id);
    if (!id.success) throw new AppError(404, "NOT_FOUND", "Resource not found.");
    success(
      res,
      "Cancellation rule switched off.",
      await rules.deactivateRule(req.auth!, id.data, details(req)),
    );
  },
);
