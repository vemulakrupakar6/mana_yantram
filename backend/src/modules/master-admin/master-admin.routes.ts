import { raw, Router, type Request } from "express";
import { z } from "zod";
import { AppError } from "../../common/errors/app-error.js";
import { success } from "../../common/responses/success.js";
import { authenticate } from "../../middleware/authenticate.js";
import { requirePermission } from "../../middleware/authorize.js";
import { protectCookieOperation } from "../../middleware/csrf.js";
import { rateLimitUser } from "../../middleware/rate-limit.js";
import { validate } from "../../middleware/validate.js";
import { geoWorkbookLevels, geoWorkbookTemplate, xlsxMediaType } from "../masters/geo-workbook.js";
import { permissions } from "../rbac/roles.js";
import * as service from "./master-admin.service.js";

const details = (req: Request) => ({ requestId: String(req.id), ipAddress: req.ip });
const uuid = (value: unknown) => {
  const parsed = z.uuid().safeParse(value);
  if (!parsed.success) throw new AppError(404, "NOT_FOUND", "Resource not found.");
  return parsed.data;
};
const code = (value: unknown) => {
  const parsed = z
    .string()
    .regex(/^[A-Z][A-Z0-9_]{1,39}$/)
    .safeParse(value);
  if (!parsed.success) throw new AppError(404, "NOT_FOUND", "Resource not found.");
  return parsed.data;
};

/**
 * /admin/masters: geography and the other master lists, for holders of settings.manage (state and
 * super administrators). Guards are per route because this router shares the /admin prefix.
 */
export const masterAdminRoutes = Router();
const guard = [authenticate, requirePermission(permissions.settingsManage)];
const write = [...guard, protectCookieOperation];
/** An .xlsx file is a ZIP archive; its first bytes are always "PK\x03\x04". */
const zipSignature = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
/**
 * The body of a workbook upload: bytes read by `raw()` (only for the xlsx media type, so any other
 * content type arrives as no Buffer at all), not empty and starting like a ZIP archive. The parser
 * still decides whether the workbook itself is readable and well formed.
 */
const workbookBody = z.custom<Buffer>(
  (value) =>
    Buffer.isBuffer(value) &&
    value.length >= zipSignature.length &&
    value.subarray(0, zipSignature.length).equals(zipSignature),
  { message: "Choose an Excel (.xlsx) workbook.", path: ["file"] },
);
const workbookLevel = (value: unknown) => {
  const parsed = z.enum(geoWorkbookLevels).safeParse(value);
  if (!parsed.success) throw new AppError(404, "NOT_FOUND", "Resource not found.");
  return parsed.data;
};

/* geography */
masterAdminRoutes.get("/geography/districts", ...guard, async (_req, res) => {
  success(res, "Districts.", await service.listDistricts());
});
masterAdminRoutes.post(
  "/geography/districts",
  ...write,
  validate(service.districtCreateSchema),
  async (req, res) => {
    success(
      res,
      "District created.",
      await service.createDistrict(req.auth!, req.body, details(req)),
      201,
    );
  },
);
masterAdminRoutes.patch(
  "/geography/districts/:id",
  ...write,
  validate(service.districtUpdateSchema),
  async (req, res) => {
    success(
      res,
      "District updated.",
      await service.updateDistrict(req.auth!, uuid(req.params.id), req.body, details(req)),
    );
  },
);
masterAdminRoutes.get("/geography/districts/:id/mandals", ...guard, async (req, res) => {
  success(res, "Mandals.", await service.listMandals(uuid(req.params.id)));
});
masterAdminRoutes.post(
  "/geography/districts/:id/mandals",
  ...write,
  validate(service.mandalCreateSchema),
  async (req, res) => {
    success(
      res,
      "Mandal created.",
      await service.createMandal(req.auth!, uuid(req.params.id), req.body, details(req)),
      201,
    );
  },
);
masterAdminRoutes.patch(
  "/geography/mandals/:id",
  ...write,
  validate(service.mandalUpdateSchema),
  async (req, res) => {
    success(
      res,
      "Mandal updated.",
      await service.updateMandal(req.auth!, uuid(req.params.id), req.body, details(req)),
    );
  },
);
masterAdminRoutes.get("/geography/mandals/:id/villages", ...guard, async (req, res) => {
  success(res, "Villages.", await service.listVillages(uuid(req.params.id)));
});
masterAdminRoutes.post(
  "/geography/mandals/:id/villages",
  ...write,
  validate(service.villageCreateSchema),
  async (req, res) => {
    success(
      res,
      "Village created.",
      await service.createVillage(req.auth!, uuid(req.params.id), req.body, details(req)),
      201,
    );
  },
);
masterAdminRoutes.patch(
  "/geography/villages/:id",
  ...write,
  validate(service.villageUpdateSchema),
  async (req, res) => {
    success(
      res,
      "Village updated.",
      await service.updateVillage(req.auth!, uuid(req.params.id), req.body, details(req)),
    );
  },
);
// The CSV travels as the request body (text/csv); app.ts gives this one path a larger limit.
masterAdminRoutes.post(
  "/geography/import",
  ...write,
  rateLimitUser("geo-import", 10),
  validate(z.string().min(1, "The file is empty.")),
  async (req, res) => {
    success(
      res,
      "Geography imported.",
      await service.importGeography(req.auth!, req.body, details(req)),
    );
  },
);

masterAdminRoutes.get("/geography/excel/:level/template", ...guard, async (req, res) => {
  const level = workbookLevel(req.params.level);
  res
    .attachment(level + "-template.xlsx")
    .type(xlsxMediaType)
    .send(await geoWorkbookTemplate(level));
});
masterAdminRoutes.post(
  "/geography/excel/:level",
  ...write,
  rateLimitUser("geo-excel-import", 10),
  raw({ type: xlsxMediaType, limit: "8mb", inflate: false }),
  validate(workbookBody),
  async (req, res) => {
    const level = workbookLevel(req.params.level);
    const parentId = req.query.parentId === undefined ? undefined : uuid(req.query.parentId);
    success(
      res,
      "Geography imported.",
      await service.importGeographyWorkbook(req.auth!, level, req.body, parentId, details(req)),
    );
  },
);

/* crops */
masterAdminRoutes.get("/crops", ...guard, async (_req, res) => {
  success(res, "Crops.", await service.listCrops());
});
masterAdminRoutes.post("/crops", ...write, validate(service.cropCreateSchema), async (req, res) => {
  success(res, "Crop created.", await service.createCrop(req.auth!, req.body, details(req)), 201);
});
masterAdminRoutes.patch(
  "/crops/:id",
  ...write,
  validate(service.cropUpdateSchema),
  async (req, res) => {
    success(
      res,
      "Crop updated.",
      await service.updateCrop(req.auth!, uuid(req.params.id), req.body, details(req)),
    );
  },
);

/* operations */
masterAdminRoutes.get("/operations", ...guard, async (_req, res) => {
  success(res, "Operations.", await service.listOperations());
});
masterAdminRoutes.post(
  "/operations",
  ...write,
  validate(service.operationCreateSchema),
  async (req, res) => {
    success(
      res,
      "Operation created.",
      await service.createOperation(req.auth!, req.body, details(req)),
      201,
    );
  },
);
masterAdminRoutes.patch(
  "/operations/:id",
  ...write,
  validate(service.operationUpdateSchema),
  async (req, res) => {
    success(
      res,
      "Operation updated.",
      await service.updateOperation(req.auth!, uuid(req.params.id), req.body, details(req)),
    );
  },
);

/* document types */
masterAdminRoutes.get("/document-types", ...guard, async (_req, res) => {
  success(res, "Document types.", await service.listDocumentTypes());
});
masterAdminRoutes.post(
  "/document-types",
  ...write,
  validate(service.documentTypeCreateSchema),
  async (req, res) => {
    success(
      res,
      "Document type created.",
      await service.createDocumentType(req.auth!, req.body, details(req)),
      201,
    );
  },
);
masterAdminRoutes.patch(
  "/document-types/:code",
  ...write,
  validate(service.documentTypeUpdateSchema),
  async (req, res) => {
    success(
      res,
      "Document type updated.",
      await service.updateDocumentType(req.auth!, code(req.params.code), req.body, details(req)),
    );
  },
);

/* rejection reasons */
masterAdminRoutes.get("/rejection-reasons", ...guard, async (_req, res) => {
  success(res, "Rejection reasons.", await service.listRejectionReasons());
});
masterAdminRoutes.post(
  "/rejection-reasons",
  ...write,
  validate(service.rejectionReasonCreateSchema),
  async (req, res) => {
    success(
      res,
      "Rejection reason created.",
      await service.createRejectionReason(req.auth!, req.body, details(req)),
      201,
    );
  },
);
masterAdminRoutes.patch(
  "/rejection-reasons/:code",
  ...write,
  validate(service.rejectionReasonUpdateSchema),
  async (req, res) => {
    success(
      res,
      "Rejection reason updated.",
      await service.updateRejectionReason(req.auth!, code(req.params.code), req.body, details(req)),
    );
  },
);

/* service categories */
masterAdminRoutes.get("/categories", ...guard, async (_req, res) => {
  success(res, "Service categories.", await service.listCategories());
});
masterAdminRoutes.post(
  "/categories",
  ...write,
  validate(service.categoryCreateSchema),
  async (req, res) => {
    success(
      res,
      "Service category created.",
      await service.createCategory(req.auth!, req.body, details(req)),
      201,
    );
  },
);
masterAdminRoutes.patch(
  "/categories/:id",
  ...write,
  validate(service.categoryUpdateSchema),
  async (req, res) => {
    success(
      res,
      "Service category updated.",
      await service.updateCategory(req.auth!, uuid(req.params.id), req.body, details(req)),
    );
  },
);
