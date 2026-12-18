import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { database } from "../../config/database.js";
import { AppError } from "../../common/errors/app-error.js";
import { uniqueConstraint } from "../../utils/prisma-errors.js";
import { audit } from "../auth/auth.repository.js";
import type { RequestDetails, UserSummary } from "../auth/auth.types.js";
import { GeoImportError, importGeoText } from "../masters/geo-import.js";
import {
  readGeoWorkbook,
  saveGeoWorkbook,
  type GeoWorkbookLevel,
} from "../masters/geo-workbook.js";

/**
 * Administration of the master data every other module reads: geography, crops, service
 * categories, operations, document types and rejection reasons. Rows are never deleted (other
 * records point at them): "deactivate" hides a row from new choices and keeps the old records.
 */
const invalid = (field: string, message: string) =>
  new AppError(422, "VALIDATION_ERROR", message, [{ field, message }]);
const notFound = () => new AppError(404, "NOT_FOUND", "Resource not found.");
const conflict = (code: string, message: string, field?: string) =>
  new AppError(409, code, message, field ? [{ field, message }] : []);

/** Rows other code relies on by code: they may be renamed but not switched off. */
const protectedDocumentTypes = new Set(["ID_PROOF", "BANK_PROOF", "REGISTRATION_CERTIFICATE"]);
const protectedRejectionReasons = new Set(["OTHER"]);

/* --------------------------------- schemas --------------------------------- */

const text = (max: number) => z.string().trim().min(2).max(max);
const lgdCode = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9]{1,10}$/, "Use 1 to 10 letters or digits.");
const masterCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z][A-Z0-9_]{1,39}$/, "Use 2 to 40 capital letters, digits or underscores.");
const sortOrder = z.number().int().min(0).max(9999);
const atLeastOne = (input: object) => Object.keys(input).length > 0;
const atLeastOneMessage = { message: "Provide at least one field." };

export const geoCreateSchema = (nameMax: number) =>
  z.strictObject({ lgdCode, nameEn: text(nameMax), nameTe: text(nameMax) });
export const districtCreateSchema = geoCreateSchema(100);
export const mandalCreateSchema = geoCreateSchema(100);
export const villageCreateSchema = geoCreateSchema(120);
const geoUpdate = (nameMax: number) =>
  z
    .strictObject({ nameEn: text(nameMax), nameTe: text(nameMax), isActive: z.boolean() })
    .partial()
    .refine(atLeastOne, atLeastOneMessage);
export const districtUpdateSchema = geoUpdate(100);
export const mandalUpdateSchema = geoUpdate(100);
export const villageUpdateSchema = geoUpdate(120);

export const cropCreateSchema = z.strictObject({
  code: masterCode,
  nameEn: text(100),
  nameTe: text(100),
});
export const cropUpdateSchema = z
  .strictObject({ nameEn: text(100), nameTe: text(100), isActive: z.boolean() })
  .partial()
  .refine(atLeastOne, atLeastOneMessage);

const pricingBasis = z.enum(["ACRE", "HOUR", "DAY"]);
export const operationCreateSchema = cropCreateSchema.extend({ defaultPricingBasis: pricingBasis });
export const operationUpdateSchema = z
  .strictObject({
    nameEn: text(100),
    nameTe: text(100),
    defaultPricingBasis: pricingBasis,
    isActive: z.boolean(),
  })
  .partial()
  .refine(atLeastOne, atLeastOneMessage);

export const documentTypeCreateSchema = cropCreateSchema.extend({
  scope: z.enum(["PROVIDER", "EQUIPMENT"]),
  sortOrder: sortOrder.optional(),
});
export const documentTypeUpdateSchema = z
  .strictObject({
    nameEn: text(100),
    nameTe: text(100),
    sortOrder,
    isActive: z.boolean(),
  })
  .partial()
  .refine(atLeastOne, atLeastOneMessage);

export const rejectionReasonCreateSchema = z.strictObject({
  code: masterCode,
  nameEn: text(120),
  nameTe: text(120),
  sortOrder: sortOrder.optional(),
});
export const rejectionReasonUpdateSchema = z
  .strictObject({ nameEn: text(120), nameTe: text(120), sortOrder, isActive: z.boolean() })
  .partial()
  .refine(atLeastOne, atLeastOneMessage);

const idList = z.array(z.uuid()).max(50);
const codeList = z.array(masterCode).max(50);
export const categoryCreateSchema = z.strictObject({
  code: masterCode,
  nameEn: text(100),
  nameTe: text(100),
  requiresPilotLicence: z.boolean().default(false),
  sortOrder: sortOrder.optional(),
  operationIds: idList.min(1, "Choose at least one operation."),
  documentTypeCodes: codeList.default([]),
});
export const categoryUpdateSchema = z
  .strictObject({
    nameEn: text(100),
    nameTe: text(100),
    requiresPilotLicence: z.boolean(),
    sortOrder,
    isActive: z.boolean(),
    operationIds: idList.min(1, "Choose at least one operation."),
    documentTypeCodes: codeList,
  })
  .partial()
  .refine(atLeastOne, atLeastOneMessage);

/* --------------------------------- helpers --------------------------------- */

// `audit_logs.entity_id` holds a UUID, so rows keyed by a code (document types, rejection reasons)
// and bulk imports carry the code in the metadata instead (the entity id then defaults to the actor).
type Tx = Prisma.TransactionClient;
async function record(
  tx: Tx,
  details: RequestDetails,
  actor: UserSummary,
  action: "MASTER_CREATED" | "MASTER_UPDATED" | "MASTER_IMPORTED",
  entityType: string,
  entityId: string | undefined,
  metadata: Prisma.InputJsonObject,
) {
  await audit(tx, details, action, actor.id, { entityType, entityId, metadata });
}
const clash = (error: unknown, code: string, message: string, field: string) => {
  if (uniqueConstraint(error)) return conflict(code, message, field);
  return error;
};
const changed = (input: object) => Object.keys(input);

/* -------------------------------- geography -------------------------------- */

const geoSelect = {
  id: true,
  lgdCode: true,
  nameEn: true,
  nameTe: true,
  isActive: true,
} as const;
const counts = (rows: { id: string; n: bigint | number }[]) =>
  new Map(rows.map((r) => [r.id, Number(r.n)]));

export async function listDistricts() {
  const [districts, mandalRows, villageRows] = await Promise.all([
    database.district.findMany({ select: geoSelect, orderBy: { nameEn: "asc" } }),
    database.$queryRaw<{ id: string; n: bigint }[]>`
      SELECT district_id AS id, count(*)::bigint AS n FROM mandals GROUP BY district_id`,
    database.$queryRaw<{ id: string; n: bigint }[]>`
      SELECT m.district_id AS id, count(*)::bigint AS n
      FROM villages v JOIN mandals m ON m.id = v.mandal_id GROUP BY m.district_id`,
  ]);
  const mandals = counts(mandalRows);
  const villages = counts(villageRows);
  return districts.map((d) => ({
    ...d,
    mandalCount: mandals.get(d.id) ?? 0,
    villageCount: villages.get(d.id) ?? 0,
  }));
}
export async function createDistrict(
  actor: UserSummary,
  input: z.infer<typeof districtCreateSchema>,
  details: RequestDetails,
) {
  try {
    return await database.$transaction(async (tx) => {
      const row = await tx.district.create({ data: input, select: geoSelect });
      await record(tx, details, actor, "MASTER_CREATED", "district", row.id, {
        lgdCode: row.lgdCode,
      });
      return { ...row, mandalCount: 0, villageCount: 0 };
    });
  } catch (error) {
    throw clash(error, "LGD_CODE_TAKEN", "A district with this code already exists.", "lgdCode");
  }
}
export async function updateDistrict(
  actor: UserSummary,
  id: string,
  input: z.infer<typeof districtUpdateSchema>,
  details: RequestDetails,
) {
  return database.$transaction(async (tx) => {
    const found = await tx.district.findUnique({ where: { id }, select: { id: true } });
    if (!found) throw notFound();
    const row = await tx.district.update({ where: { id }, data: input, select: geoSelect });
    await record(tx, details, actor, "MASTER_UPDATED", "district", id, {
      changed: changed(input),
      isActive: row.isActive,
    });
    return row;
  });
}

export async function listMandals(districtId: string) {
  const district = await database.district.findUnique({
    where: { id: districtId },
    select: geoSelect,
  });
  if (!district) throw notFound();
  const [mandals, villageRows] = await Promise.all([
    database.mandal.findMany({
      where: { districtId },
      select: geoSelect,
      orderBy: { nameEn: "asc" },
    }),
    database.$queryRaw<{ id: string; n: bigint }[]>`
      SELECT v.mandal_id AS id, count(*)::bigint AS n
      FROM villages v JOIN mandals m ON m.id = v.mandal_id
      WHERE m.district_id = ${districtId}::uuid GROUP BY v.mandal_id`,
  ]);
  const villages = counts(villageRows);
  return {
    district,
    items: mandals.map((m) => ({ ...m, villageCount: villages.get(m.id) ?? 0 })),
  };
}
export async function createMandal(
  actor: UserSummary,
  districtId: string,
  input: z.infer<typeof mandalCreateSchema>,
  details: RequestDetails,
) {
  try {
    return await database.$transaction(async (tx) => {
      const district = await tx.district.findUnique({
        where: { id: districtId },
        select: { id: true },
      });
      if (!district) throw notFound();
      const row = await tx.mandal.create({ data: { ...input, districtId }, select: geoSelect });
      await record(tx, details, actor, "MASTER_CREATED", "mandal", row.id, {
        lgdCode: row.lgdCode,
        districtId,
      });
      return { ...row, villageCount: 0 };
    });
  } catch (error) {
    throw clash(error, "LGD_CODE_TAKEN", "A mandal with this code already exists.", "lgdCode");
  }
}
export async function updateMandal(
  actor: UserSummary,
  id: string,
  input: z.infer<typeof mandalUpdateSchema>,
  details: RequestDetails,
) {
  return database.$transaction(async (tx) => {
    const found = await tx.mandal.findUnique({
      where: { id },
      select: { district: { select: { isActive: true } } },
    });
    if (!found) throw notFound();
    if (input.isActive && !found.district.isActive)
      throw conflict("PARENT_INACTIVE", "Reactivate the district first.", "isActive");
    const row = await tx.mandal.update({ where: { id }, data: input, select: geoSelect });
    await record(tx, details, actor, "MASTER_UPDATED", "mandal", id, {
      changed: changed(input),
      isActive: row.isActive,
    });
    return row;
  });
}

export async function listVillages(mandalId: string) {
  const mandal = await database.mandal.findUnique({
    where: { id: mandalId },
    select: { ...geoSelect, district: { select: geoSelect } },
  });
  if (!mandal) throw notFound();
  const items = await database.village.findMany({
    where: { mandalId },
    select: geoSelect,
    orderBy: { nameEn: "asc" },
    take: 5000,
  });
  return { mandal, items };
}
export async function createVillage(
  actor: UserSummary,
  mandalId: string,
  input: z.infer<typeof villageCreateSchema>,
  details: RequestDetails,
) {
  try {
    return await database.$transaction(async (tx) => {
      const mandal = await tx.mandal.findUnique({ where: { id: mandalId }, select: { id: true } });
      if (!mandal) throw notFound();
      const row = await tx.village.create({ data: { ...input, mandalId }, select: geoSelect });
      await record(tx, details, actor, "MASTER_CREATED", "village", row.id, {
        lgdCode: row.lgdCode,
        mandalId,
      });
      return row;
    });
  } catch (error) {
    throw clash(error, "LGD_CODE_TAKEN", "A village with this code already exists.", "lgdCode");
  }
}
export async function updateVillage(
  actor: UserSummary,
  id: string,
  input: z.infer<typeof villageUpdateSchema>,
  details: RequestDetails,
) {
  return database.$transaction(async (tx) => {
    const found = await tx.village.findUnique({
      where: { id },
      select: { mandal: { select: { isActive: true } } },
    });
    if (!found) throw notFound();
    if (input.isActive && !found.mandal.isActive)
      throw conflict("PARENT_INACTIVE", "Reactivate the mandal first.", "isActive");
    const row = await tx.village.update({ where: { id }, data: input, select: geoSelect });
    await record(tx, details, actor, "MASTER_UPDATED", "village", id, {
      changed: changed(input),
      isActive: row.isActive,
    });
    return row;
  });
}

/** Bulk load from the same CSV the command line uses; validated as a whole, never deletes. */
export async function importGeography(actor: UserSummary, csv: string, details: RequestDetails) {
  const total = () =>
    Promise.all([database.district.count(), database.mandal.count(), database.village.count()]);
  const before = await total();
  let result;
  try {
    result = await importGeoText(csv);
  } catch (error) {
    if (error instanceof GeoImportError) throw invalid("file", error.message);
    throw error;
  }
  const after = await total();
  const created = {
    districts: after[0] - before[0],
    mandals: after[1] - before[1],
    villages: after[2] - before[2],
  };
  await database.$transaction((tx) =>
    record(tx, details, actor, "MASTER_IMPORTED", "geography", undefined, { ...result, created }),
  );
  return { ...result, created };
}

export async function importGeographyWorkbook(
  actor: UserSummary,
  level: GeoWorkbookLevel,
  file: Buffer,
  parentId: string | undefined,
  details: RequestDetails,
) {
  try {
    const sheets = await readGeoWorkbook(file, level, parentId);
    return await database.$transaction(
      async (tx) => {
        const result = await saveGeoWorkbook(tx, level, sheets, parentId);
        await record(tx, details, actor, "MASTER_IMPORTED", "geography", undefined, {
          format: "xlsx",
          level,
          parentId: parentId ?? null,
          ...result,
        });
        return result;
      },
      { timeout: 120_000 },
    );
  } catch (error) {
    if (error instanceof GeoImportError) throw invalid("file", error.message);
    if (uniqueConstraint(error)) {
      throw invalid("file", "A location was added during this import. Upload the workbook again.");
    }
    throw error;
  }
}

/* --------------------------------- crops ---------------------------------- */

const cropSelect = { id: true, code: true, nameEn: true, nameTe: true, isActive: true } as const;
export const listCrops = () =>
  database.crop.findMany({ select: cropSelect, orderBy: { nameEn: "asc" } });
export async function createCrop(
  actor: UserSummary,
  input: z.infer<typeof cropCreateSchema>,
  details: RequestDetails,
) {
  try {
    return await database.$transaction(async (tx) => {
      const row = await tx.crop.create({ data: input, select: cropSelect });
      await record(tx, details, actor, "MASTER_CREATED", "crop", row.id, { code: row.code });
      return row;
    });
  } catch (error) {
    throw clash(error, "CODE_TAKEN", "A crop with this code already exists.", "code");
  }
}
export async function updateCrop(
  actor: UserSummary,
  id: string,
  input: z.infer<typeof cropUpdateSchema>,
  details: RequestDetails,
) {
  return database.$transaction(async (tx) => {
    if (!(await tx.crop.findUnique({ where: { id }, select: { id: true } }))) throw notFound();
    const row = await tx.crop.update({ where: { id }, data: input, select: cropSelect });
    await record(tx, details, actor, "MASTER_UPDATED", "crop", id, { changed: changed(input) });
    return row;
  });
}

/* ------------------------------- operations -------------------------------- */

const operationSelect = {
  id: true,
  code: true,
  nameEn: true,
  nameTe: true,
  defaultPricingBasis: true,
  isActive: true,
} as const;
export const listOperations = () =>
  database.operation.findMany({ select: operationSelect, orderBy: { nameEn: "asc" } });
export async function createOperation(
  actor: UserSummary,
  input: z.infer<typeof operationCreateSchema>,
  details: RequestDetails,
) {
  try {
    return await database.$transaction(async (tx) => {
      const row = await tx.operation.create({ data: input, select: operationSelect });
      await record(tx, details, actor, "MASTER_CREATED", "operation", row.id, { code: row.code });
      return row;
    });
  } catch (error) {
    throw clash(error, "CODE_TAKEN", "An operation with this code already exists.", "code");
  }
}
export async function updateOperation(
  actor: UserSummary,
  id: string,
  input: z.infer<typeof operationUpdateSchema>,
  details: RequestDetails,
) {
  return database.$transaction(async (tx) => {
    if (!(await tx.operation.findUnique({ where: { id }, select: { id: true } }))) throw notFound();
    const row = await tx.operation.update({ where: { id }, data: input, select: operationSelect });
    await record(tx, details, actor, "MASTER_UPDATED", "operation", id, {
      changed: changed(input),
    });
    return row;
  });
}

/* ----------------------------- document types ------------------------------ */

const documentTypeSelect = {
  code: true,
  nameEn: true,
  nameTe: true,
  scope: true,
  sortOrder: true,
  isActive: true,
} as const;
export const listDocumentTypes = () =>
  database.documentType.findMany({
    select: documentTypeSelect,
    orderBy: [{ sortOrder: "asc" }, { code: "asc" }],
  });
export async function createDocumentType(
  actor: UserSummary,
  input: z.infer<typeof documentTypeCreateSchema>,
  details: RequestDetails,
) {
  try {
    return await database.$transaction(async (tx) => {
      const next =
        input.sortOrder ??
        ((await tx.documentType.aggregate({ _max: { sortOrder: true } }))._max.sortOrder ?? -1) + 1;
      const row = await tx.documentType.create({
        data: { ...input, sortOrder: next },
        select: documentTypeSelect,
      });
      await record(tx, details, actor, "MASTER_CREATED", "document_type", undefined, {
        code: row.code,
      });
      return row;
    });
  } catch (error) {
    throw clash(error, "CODE_TAKEN", "A document type with this code already exists.", "code");
  }
}
export async function updateDocumentType(
  actor: UserSummary,
  code: string,
  input: z.infer<typeof documentTypeUpdateSchema>,
  details: RequestDetails,
) {
  if (input.isActive === false && protectedDocumentTypes.has(code))
    throw conflict(
      "PROTECTED_MASTER",
      "Provider applications always need this document, so it cannot be switched off.",
      "isActive",
    );
  return database.$transaction(async (tx) => {
    if (!(await tx.documentType.findUnique({ where: { code }, select: { code: true } })))
      throw notFound();
    const row = await tx.documentType.update({
      where: { code },
      data: input,
      select: documentTypeSelect,
    });
    await record(tx, details, actor, "MASTER_UPDATED", "document_type", undefined, {
      code,
      changed: changed(input),
    });
    return row;
  });
}

/* ---------------------------- rejection reasons ---------------------------- */

const reasonSelect = {
  code: true,
  nameEn: true,
  nameTe: true,
  sortOrder: true,
  isActive: true,
} as const;
export const listRejectionReasons = () =>
  database.rejectionReason.findMany({
    select: reasonSelect,
    orderBy: [{ sortOrder: "asc" }, { code: "asc" }],
  });
export async function createRejectionReason(
  actor: UserSummary,
  input: z.infer<typeof rejectionReasonCreateSchema>,
  details: RequestDetails,
) {
  try {
    return await database.$transaction(async (tx) => {
      const next =
        input.sortOrder ??
        ((await tx.rejectionReason.aggregate({ _max: { sortOrder: true } }))._max.sortOrder ?? -1) +
          1;
      const row = await tx.rejectionReason.create({
        data: { ...input, sortOrder: next },
        select: reasonSelect,
      });
      await record(tx, details, actor, "MASTER_CREATED", "rejection_reason", undefined, {
        code: row.code,
      });
      return row;
    });
  } catch (error) {
    throw clash(error, "CODE_TAKEN", "A reason with this code already exists.", "code");
  }
}
export async function updateRejectionReason(
  actor: UserSummary,
  code: string,
  input: z.infer<typeof rejectionReasonUpdateSchema>,
  details: RequestDetails,
) {
  if (input.isActive === false && protectedRejectionReasons.has(code))
    throw conflict(
      "PROTECTED_MASTER",
      "Providers need an 'Other' reason, so it cannot be switched off.",
      "isActive",
    );
  return database.$transaction(async (tx) => {
    if (!(await tx.rejectionReason.findUnique({ where: { code }, select: { code: true } })))
      throw notFound();
    const row = await tx.rejectionReason.update({
      where: { code },
      data: input,
      select: reasonSelect,
    });
    await record(tx, details, actor, "MASTER_UPDATED", "rejection_reason", undefined, {
      code,
      changed: changed(input),
    });
    return row;
  });
}

/* ------------------------------ service categories ------------------------- */

const categorySelect = {
  id: true,
  code: true,
  nameEn: true,
  nameTe: true,
  requiresPilotLicence: true,
  sortOrder: true,
  isActive: true,
  operations: { select: { operationId: true } },
  documentTypes: { select: { documentTypeCode: true } },
} satisfies Prisma.ServiceCategorySelect;
type CategoryRow = Prisma.ServiceCategoryGetPayload<{ select: typeof categorySelect }>;
const presentCategory = ({ operations, documentTypes, ...row }: CategoryRow) => ({
  ...row,
  operationIds: operations.map((o) => o.operationId).sort(),
  documentTypeCodes: documentTypes.map((d) => d.documentTypeCode).sort(),
});

export async function listCategories() {
  const rows = await database.serviceCategory.findMany({
    select: categorySelect,
    orderBy: [{ sortOrder: "asc" }, { nameEn: "asc" }],
  });
  return rows.map(presentCategory);
}
async function assertExist(tx: Tx, operationIds: string[], documentTypeCodes: string[]) {
  const operations = await tx.operation.count({ where: { id: { in: operationIds } } });
  if (operations !== new Set(operationIds).size)
    throw invalid("operationIds", "One of the operations does not exist.");
  const documents = await tx.documentType.count({ where: { code: { in: documentTypeCodes } } });
  if (documents !== new Set(documentTypeCodes).size)
    throw invalid("documentTypeCodes", "One of the document types does not exist.");
}
export async function createCategory(
  actor: UserSummary,
  input: z.infer<typeof categoryCreateSchema>,
  details: RequestDetails,
) {
  const { operationIds, documentTypeCodes, ...fields } = input;
  try {
    return await database.$transaction(async (tx) => {
      await assertExist(tx, operationIds, documentTypeCodes);
      const next =
        fields.sortOrder ??
        ((await tx.serviceCategory.aggregate({ _max: { sortOrder: true } }))._max.sortOrder ?? -1) +
          1;
      const row = await tx.serviceCategory.create({
        data: {
          ...fields,
          sortOrder: next,
          operations: {
            create: [...new Set(operationIds)].map((operationId) => ({ operationId })),
          },
          documentTypes: {
            create: [...new Set(documentTypeCodes)].map((documentTypeCode) => ({
              documentTypeCode,
            })),
          },
        },
        select: categorySelect,
      });
      await record(tx, details, actor, "MASTER_CREATED", "service_category", row.id, {
        code: row.code,
      });
      return presentCategory(row);
    });
  } catch (error) {
    throw clash(error, "CODE_TAKEN", "A category with this code already exists.", "code");
  }
}
export async function updateCategory(
  actor: UserSummary,
  id: string,
  input: z.infer<typeof categoryUpdateSchema>,
  details: RequestDetails,
) {
  const { operationIds, documentTypeCodes, ...fields } = input;
  return database.$transaction(async (tx) => {
    const current = await tx.serviceCategory.findUnique({
      where: { id },
      select: categorySelect,
    });
    if (!current) throw notFound();
    await assertExist(tx, operationIds ?? [], documentTypeCodes ?? []);
    if (operationIds) {
      const wanted = new Set(operationIds);
      const removed = current.operations
        .map((o) => o.operationId)
        .filter((operationId) => !wanted.has(operationId));
      if (removed.length) {
        // Rate-card lines were created against these operations; taking them away would orphan them.
        const used = await tx.equipmentService.count({
          where: { operationId: { in: removed }, equipment: { categoryId: id } },
        });
        if (used)
          throw conflict(
            "OPERATION_IN_USE",
            `${used} rate-card line(s) of providers use an operation you removed. Ask the providers to remove them first.`,
            "operationIds",
          );
        await tx.categoryOperation.deleteMany({
          where: { categoryId: id, operationId: { in: removed } },
        });
      }
      await tx.categoryOperation.createMany({
        data: operationIds.map((operationId) => ({ categoryId: id, operationId })),
        skipDuplicates: true,
      });
    }
    if (documentTypeCodes) {
      await tx.categoryDocumentType.deleteMany({
        where: { categoryId: id, documentTypeCode: { notIn: documentTypeCodes } },
      });
      await tx.categoryDocumentType.createMany({
        data: documentTypeCodes.map((documentTypeCode) => ({ categoryId: id, documentTypeCode })),
        skipDuplicates: true,
      });
    }
    const row = await tx.serviceCategory.update({
      where: { id },
      data: fields,
      select: categorySelect,
    });
    await record(tx, details, actor, "MASTER_UPDATED", "service_category", id, {
      changed: changed(input),
    });
    return presentCategory(row);
  });
}
