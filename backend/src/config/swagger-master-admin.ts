import { object, operation, string, uuid, type Operation } from "./swagger-helpers.js";

/** Master data administration under /admin/masters (settings.manage). */
const bool = { type: "boolean" };
const int = (minimum: number, maximum: number) => ({ type: "integer", minimum, maximum });
const text = (max: number) => ({ ...string, minLength: 2, maxLength: max });
const lgd = {
  ...string,
  pattern: "^[A-Za-z0-9]{1,10}$",
  description: "Local Government Directory code. Cannot be changed later.",
};
const code = {
  ...string,
  pattern: "^[A-Z][A-Z0-9_]{1,39}$",
  description: "Capital letters, digits and underscores. Cannot be changed later.",
};
const basis = { ...string, enum: ["ACRE", "HOUR", "DAY"] };
const names = (max: number) => ({ nameEn: text(max), nameTe: text(max) });
const partial = (properties: Record<string, unknown>) => object(properties, []);

export const masterAdminSchemas = {
  GeoCreate: object({ lgdCode: lgd, ...names(120) }),
  GeoUpdate: partial({ ...names(120), isActive: bool }),
  MasterCropCreate: object({ code, ...names(100) }),
  MasterCropUpdate: partial({ ...names(100), isActive: bool }),
  MasterOperationCreate: object({ code, ...names(100), defaultPricingBasis: basis }),
  MasterOperationUpdate: partial({ ...names(100), defaultPricingBasis: basis, isActive: bool }),
  MasterDocumentTypeCreate: object(
    {
      code,
      ...names(100),
      scope: { ...string, enum: ["PROVIDER", "EQUIPMENT"] },
      sortOrder: int(0, 9999),
    },
    ["code", "nameEn", "nameTe", "scope"],
  ),
  MasterDocumentTypeUpdate: partial({ ...names(100), sortOrder: int(0, 9999), isActive: bool }),
  MasterRejectionReasonCreate: object({ code, ...names(120), sortOrder: int(0, 9999) }, [
    "code",
    "nameEn",
    "nameTe",
  ]),
  MasterRejectionReasonUpdate: partial({ ...names(120), sortOrder: int(0, 9999), isActive: bool }),
  MasterCategoryCreate: object(
    {
      code,
      ...names(100),
      requiresPilotLicence: bool,
      sortOrder: int(0, 9999),
      operationIds: { type: "array", items: uuid, minItems: 1, maxItems: 50 },
      documentTypeCodes: { type: "array", items: code, maxItems: 50 },
    },
    ["code", "nameEn", "nameTe", "operationIds"],
  ),
  MasterCategoryUpdate: partial({
    ...names(100),
    requiresPilotLicence: bool,
    sortOrder: int(0, 9999),
    isActive: bool,
    operationIds: {
      type: "array",
      items: uuid,
      minItems: 1,
      maxItems: 50,
      description:
        "The full list: operations not listed are removed (409 OPERATION_IN_USE if in use)",
    },
    documentTypeCodes: {
      type: "array",
      items: code,
      maxItems: 50,
      description: "The full list of documents required of providers with this category",
    },
  }),
};

export const masterAdminTags = [
  {
    name: "Master data",
    description:
      "Geography, crops, service categories, operations, document types and rejection reasons (settings.manage). Rows are never deleted: deactivate to hide them from new choices.",
  },
];

type Method = "get" | "post" | "patch";
type Row = Partial<Omit<Operation, "tag" | "summary">> & { summary: string };
const settings = "settings.manage";
const taken = { 409: "LGD_CODE_TAKEN or CODE_TAKEN: the code already exists" };
const protectedRow = {
  409: "PROTECTED_MASTER: the row is needed by other code and cannot be switched off",
};
const table: [Method, string, Row][] = [
  [
    "get",
    "/admin/masters/geography/districts",
    { summary: "All districts with mandal and village counts" },
  ],
  [
    "post",
    "/admin/masters/geography/districts",
    { summary: "Add a district", body: "GeoCreate", created: true, errors: taken },
  ],
  [
    "patch",
    "/admin/masters/geography/districts/{id}",
    { summary: "Rename, deactivate or reactivate a district", body: "GeoUpdate" },
  ],
  [
    "get",
    "/admin/masters/geography/districts/{id}/mandals",
    { summary: "A district's mandals, with village counts" },
  ],
  [
    "post",
    "/admin/masters/geography/districts/{id}/mandals",
    { summary: "Add a mandal", body: "GeoCreate", created: true, errors: taken },
  ],
  [
    "patch",
    "/admin/masters/geography/mandals/{id}",
    {
      summary: "Rename, deactivate or reactivate a mandal",
      body: "GeoUpdate",
      errors: { 409: "PARENT_INACTIVE: reactivate the district first" },
    },
  ],
  ["get", "/admin/masters/geography/mandals/{id}/villages", { summary: "A mandal's villages" }],
  [
    "post",
    "/admin/masters/geography/mandals/{id}/villages",
    { summary: "Add a village", body: "GeoCreate", created: true, errors: taken },
  ],
  [
    "patch",
    "/admin/masters/geography/villages/{id}",
    {
      summary: "Rename, deactivate or reactivate a village",
      body: "GeoUpdate",
      errors: { 409: "PARENT_INACTIVE: reactivate the mandal first" },
    },
  ],
  [
    "post",
    "/admin/masters/geography/import",
    {
      summary: "Bulk load districts, mandals and villages from a CSV (text/csv body)",
      description:
        "Columns: district_lgd, district_en, district_te, mandal_lgd, mandal_en, mandal_te, village_lgd, village_en, village_te. The whole file is checked first; rows are added or renamed by LGD code and nothing is deleted. Up to 60,000 rows and 8 MB.",
      errors: { 429: "RATE_LIMITED" },
    },
  ],
  ["get", "/admin/masters/crops", { summary: "All crops, including inactive ones" }],
  [
    "post",
    "/admin/masters/crops",
    { summary: "Add a crop", body: "MasterCropCreate", created: true, errors: taken },
  ],
  [
    "patch",
    "/admin/masters/crops/{id}",
    { summary: "Rename, deactivate or reactivate a crop", body: "MasterCropUpdate" },
  ],
  ["get", "/admin/masters/operations", { summary: "All operations, including inactive ones" }],
  [
    "post",
    "/admin/masters/operations",
    { summary: "Add an operation", body: "MasterOperationCreate", created: true, errors: taken },
  ],
  [
    "patch",
    "/admin/masters/operations/{id}",
    {
      summary: "Rename, change the default pricing basis, deactivate or reactivate an operation",
      body: "MasterOperationUpdate",
    },
  ],
  [
    "get",
    "/admin/masters/document-types",
    { summary: "All document types, including inactive ones" },
  ],
  [
    "post",
    "/admin/masters/document-types",
    {
      summary: "Add a document type",
      body: "MasterDocumentTypeCreate",
      created: true,
      errors: taken,
    },
  ],
  [
    "patch",
    "/admin/masters/document-types/{code}",
    {
      summary: "Rename, reorder, deactivate or reactivate a document type",
      body: "MasterDocumentTypeUpdate",
      errors: protectedRow,
    },
  ],
  [
    "get",
    "/admin/masters/rejection-reasons",
    { summary: "All rejection reasons, including inactive ones" },
  ],
  [
    "post",
    "/admin/masters/rejection-reasons",
    {
      summary: "Add a rejection reason",
      body: "MasterRejectionReasonCreate",
      created: true,
      errors: taken,
    },
  ],
  [
    "patch",
    "/admin/masters/rejection-reasons/{code}",
    {
      summary: "Rename, reorder, deactivate or reactivate a rejection reason",
      body: "MasterRejectionReasonUpdate",
      errors: protectedRow,
    },
  ],
  [
    "get",
    "/admin/masters/categories",
    { summary: "All service categories with their operations and documents" },
  ],
  [
    "post",
    "/admin/masters/categories",
    {
      summary: "Add a service category",
      body: "MasterCategoryCreate",
      created: true,
      errors: taken,
    },
  ],
  [
    "patch",
    "/admin/masters/categories/{id}",
    {
      summary: "Change a service category, its operations and its required documents",
      body: "MasterCategoryUpdate",
      errors: {
        409: "OPERATION_IN_USE: providers have rate-card lines for an operation you removed",
      },
    },
  ],
];

const common = {
  422: "Validation failed",
  403: "Not allowed (role, permission, origin or CSRF header)",
};
const paramsOf = (path: string) => [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
const paths: Record<string, Record<string, unknown>> = {};
for (const [method, path, row] of table) {
  const params = paramsOf(path);
  const built = operation({
    tag: "Master data",
    ...row,
    authenticated: true,
    csrf: method !== "get",
    permission: settings,
    params,
    errors: {
      ...(method === "get" ? { 403: "Role or permission missing" } : common),
      ...(params.length ? { 404: "Not found" } : {}),
      ...row.errors,
    } as Record<number, string>,
  }) as Record<string, unknown>;
  // Document types and rejection reasons are addressed by code, not by id.
  if (params.includes("code"))
    built.parameters = (built.parameters as { name: string; schema?: unknown }[]).map((p) =>
      p.name === "code" ? { ...p, schema: { ...string, pattern: "^[A-Z][A-Z0-9_]{1,39}$" } } : p,
    );
  if (path.endsWith("/geography/import"))
    built.requestBody = {
      required: true,
      content: { "text/csv": { schema: { ...string, description: "The CSV file's text" } } },
    };
  paths[path] ??= {};
  paths[path][method] = built;
}
export const masterAdminPaths = paths;
