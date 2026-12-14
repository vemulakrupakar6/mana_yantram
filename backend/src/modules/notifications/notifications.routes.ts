import { Router, type Request } from "express";
import { z, type ZodType } from "zod";
import { AppError } from "../../common/errors/app-error.js";
import { success } from "../../common/responses/success.js";
import { authenticate } from "../../middleware/authenticate.js";
import { protectCookieOperation } from "../../middleware/csrf.js";
import * as service from "./notifications.service.js";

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

/** /notifications: the signed-in user's own in-app notifications (any role). */
export const notificationsRoutes = Router();
notificationsRoutes.use(authenticate);
notificationsRoutes.get("/", async (req, res) => {
  success(
    res,
    "Notifications.",
    await service.list(req.auth!, query(service.listQuerySchema, req)),
  );
});
notificationsRoutes.get("/unread-count", async (req, res) => {
  success(res, "Unread notifications.", await service.unreadCount(req.auth!));
});
notificationsRoutes.post("/read-all", protectCookieOperation, async (req, res) => {
  success(res, "Notifications marked as read.", await service.markAllRead(req.auth!));
});
notificationsRoutes.post("/:id/read", protectCookieOperation, async (req, res) => {
  const id = z.uuid().safeParse(req.params.id);
  if (!id.success) throw new AppError(404, "NOT_FOUND", "Resource not found.");
  success(res, "Notification marked as read.", await service.markRead(req.auth!, id.data));
});
