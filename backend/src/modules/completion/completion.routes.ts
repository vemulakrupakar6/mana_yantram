import { Router } from "express";
import { success } from "../../common/responses/success.js";
import { authenticate } from "../../middleware/authenticate.js";
import { authorize, requirePermission } from "../../middleware/authorize.js";
import { adminListSchema } from "../bookings/bookings.schema.js";
import { param, query } from "../bookings/bookings.routes.js";
import { adminList, adminView } from "../bookings/bookings.service.js";
import { permissions } from "../rbac/roles.js";
import {
  earningsSchema,
  historySchema,
  paymentHistory,
  providerEarnings,
} from "./money-views.service.js";

/** /payments/history: the farmer's payments, refunds and cash (mounted before /payments). */
export const paymentHistoryRoutes = Router();
paymentHistoryRoutes.use(authenticate, authorize("FARMER"));
paymentHistoryRoutes.get("/", async (req, res) => {
  success(res, "Payment history.", await paymentHistory(req.auth!, query(historySchema, req)));
});

/** /provider/earnings: per completed job, gross, fee, net, online and cash. */
export const providerEarningsRoutes = Router();
providerEarningsRoutes.use(authenticate, authorize("PROVIDER"));
providerEarningsRoutes.get("/", async (req, res) => {
  success(res, "Earnings.", await providerEarnings(req.auth!, query(earningsSchema, req)));
});

/** /admin/bookings: the read-only booking monitor, scoped to the officer's jurisdiction. */
export const adminBookingsRoutes = Router();
adminBookingsRoutes.use(authenticate, requirePermission(permissions.bookingView));
adminBookingsRoutes.get("/", async (req, res) => {
  success(res, "Bookings.", await adminList(req.auth!, query(adminListSchema, req)));
});
adminBookingsRoutes.get("/:id", async (req, res) => {
  success(res, "Booking.", await adminView(req.auth!, param(req)));
});
