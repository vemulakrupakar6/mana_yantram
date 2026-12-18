import { Router, type Request } from "express";
import { z, type ZodType } from "zod";
import { AppError } from "../../common/errors/app-error.js";
import { success } from "../../common/responses/success.js";
import { authenticate } from "../../middleware/authenticate.js";
import { authorize } from "../../middleware/authorize.js";
import { protectCookieOperation } from "../../middleware/csrf.js";
import { rateLimitUser } from "../../middleware/rate-limit.js";
import { validate } from "../../middleware/validate.js";
import * as pricing from "../pricing/pricing.service.js";
import * as service from "./search.service.js";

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
/** Map panning issues a request per move, so the limit is generous but per account. */
const limited = rateLimitUser("search", 600);

/** /search: farmers find services for one of their plots (FR-SRC-01..07). */
export const searchRoutes = Router();
searchRoutes.use(authenticate, authorize("FARMER"));
searchRoutes.get("/services", limited, async (req, res) => {
  success(
    res,
    "Search results.",
    await service.search(req.auth!, query(service.searchQuerySchema, req)),
  );
});
searchRoutes.get("/services/map", limited, async (req, res) => {
  success(
    res,
    "Map results.",
    await service.searchMap(req.auth!, query(service.mapQuerySchema, req)),
  );
});
searchRoutes.get("/services/:id", limited, async (req, res) => {
  const id = z.uuid().safeParse(req.params.id);
  if (!id.success) throw new AppError(404, "NOT_FOUND", "Resource not found.");
  const { plotId } = query(service.detailQuerySchema, req);
  success(res, "Service details.", await service.serviceDetail(req.auth!, id.data, plotId));
});

/** /pricing: the estimate calculator. POST because it carries a body; it changes nothing. */
export const pricingRoutes = Router();
pricingRoutes.use(authenticate, authorize("FARMER"));
pricingRoutes.post(
  "/estimate",
  protectCookieOperation,
  limited,
  validate(pricing.estimateSchema),
  async (req, res) => {
    success(res, "Estimate.", await pricing.estimate(req.auth!, req.body));
  },
);
