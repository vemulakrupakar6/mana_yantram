import { Router, type Request } from "express";
import { z } from "zod";
import { AppError } from "../../common/errors/app-error.js";
import { success } from "../../common/responses/success.js";
import { env } from "../../config/env.js";
import { authenticate } from "../../middleware/authenticate.js";
import { authorize } from "../../middleware/authorize.js";
import { protectCookieOperation } from "../../middleware/csrf.js";
import { idempotent } from "../../middleware/idempotency.js";
import { rateLimitUser } from "../../middleware/rate-limit.js";
import { validate } from "../../middleware/validate.js";
import * as service from "./payments.service.js";

const details = (req: Request) => ({ requestId: String(req.id), ipAddress: req.ip });
const id = (req: Request) => {
  const parsed = z.uuid().safeParse(req.params.id);
  if (!parsed.success) throw new AppError(404, "NOT_FOUND", "Resource not found.");
  return parsed.data;
};
const writes = rateLimitUser("payment", 30);
/** The pay screen polls status every few seconds for about a minute. */
const statusReads = rateLimitUser("payment-status", 120);

/** /payments: the farmer pays the advance (FR-ACC-05). */
export const paymentsRoutes = Router();
paymentsRoutes.use(authenticate, authorize("FARMER"));
paymentsRoutes.post(
  "/orders",
  protectCookieOperation,
  writes,
  validate(service.createOrderSchema),
  idempotent,
  async (req, res) => {
    success(
      res,
      "Payment order.",
      await service.createOrder(req.auth!, req.body, details(req)),
      201,
    );
  },
);
paymentsRoutes.post(
  "/orders/:id/verify",
  protectCookieOperation,
  writes,
  validate(service.verifySchema),
  async (req, res) => {
    success(
      res,
      "Payment checked.",
      await service.verifyPayment(req.auth!, id(req), req.body, details(req)),
    );
  },
);
paymentsRoutes.get("/orders/:id/status", statusReads, async (req, res) => {
  success(res, "Payment status.", await service.orderStatus(req.auth!, id(req)));
});
// Stand-in for Razorpay Checkout when the fake gateway is configured (development, browser tests).
if (env.PAYMENT_GATEWAY === "fake" && env.NODE_ENV !== "production")
  paymentsRoutes.post(
    "/orders/:id/fake-checkout",
    protectCookieOperation,
    validate(z.strictObject({})),
    async (req, res) => {
      success(res, "Fake checkout.", await service.fakeCheckout(req.auth!, id(req)));
    },
  );
