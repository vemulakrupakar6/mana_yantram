import ExcelJS from "exceljs";
import { Prisma } from "@prisma/client";
import { GeoImportError, geoLgdPattern, geoNameLimits, MAX_IMPORT_ROWS } from "./geo-import.js";

export const geoWorkbookLevels = ["districts", "mandals", "villages"] as const;
export type GeoWorkbookLevel = (typeof geoWorkbookLevels)[number];
export const xlsxMediaType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const entities = {
  districts: { name: "district", table: Prisma.sql`districts`, parent: Prisma.sql`NULL::uuid` },
  mandals: { name: "mandal", table: Prisma.sql`mandals`, parent: Prisma.sql`district_id` },
  villages: { name: "village", table: Prisma.sql`villages`, parent: Prisma.sql`mandal_id` },
} as const;
const batchSize = 500;

type GeoValues = { lgdCode: string; nameEn: string; nameTe: string };
type WorkbookRow = { values: GeoValues; source: string };
type WorkbookSheet = { name: string; rows: WorkbookRow[] };
type ImportRow = WorkbookRow & { parentId?: string };
type StoredRow = GeoValues & { parentId: string | null };

function headers(level: GeoWorkbookLevel) {
  const { name } = entities[level];
  return [name + "_lgd", name + "_en", name + "_te"] as const;
}

export async function geoWorkbookTemplate(level: GeoWorkbookLevel) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(level);
  const [lgd, en, te] = headers(level);
  sheet.columns = [
    { header: lgd, width: 18, style: { numFmt: "@" } },
    { header: en, width: 30 },
    { header: te, width: 30 },
  ];
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

const cellText = (value: ExcelJS.CellValue) => (typeof value === "string" ? value.trim() : "");

function codeText(cell: ExcelJS.Cell) {
  const value = cell.value;
  if (typeof value !== "number" || !Number.isSafeInteger(value)) return cellText(value);
  const digits = /^0{1,10}$/.test(cell.numFmt) ? cell.numFmt.length : 0;
  return String(value).padStart(digits, "0");
}

export async function readGeoWorkbook(
  file: Buffer,
  level: GeoWorkbookLevel,
  parentId: string | undefined,
): Promise<WorkbookSheet[]> {
  if (level === "districts" && parentId) {
    throw new GeoImportError("District workbooks do not take a parent location.");
  }
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(Uint8Array.from(file).buffer);
  } catch {
    throw new GeoImportError("Choose a readable Excel (.xlsx) workbook.");
  }

  const sheets = workbook.worksheets.filter((sheet) => sheet.actualRowCount > 0);
  if (!sheets.length) throw new GeoImportError("The workbook has no data rows.");
  if ((level === "districts" || parentId) && sheets.length !== 1) {
    throw new GeoImportError("This upload requires one worksheet.");
  }

  const columns = headers(level);
  const seen = new Map<string, string>();
  return sheets.map((sheet) => {
    const label = `Sheet "${sheet.name}"`;
    const header = sheet.getRow(1);
    if (
      header.actualCellCount !== columns.length ||
      columns.some((column, index) => cellText(header.getCell(index + 1).value) !== column)
    ) {
      throw new GeoImportError(`${label}, row 1: Expected columns ${columns.join(", ")}.`);
    }
    const rows: WorkbookRow[] = [];
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      const source = `${label}, row ${rowNumber}`;
      let hasData = false;
      row.eachCell((cell, column) => {
        if (typeof cell.value === "string" && !cell.value.trim()) return;
        if (column > columns.length) {
          throw new GeoImportError(`${source}: Use only the three columns in the template.`);
        }
        hasData = true;
      });
      if (!hasData) return;
      if (seen.size >= MAX_IMPORT_ROWS) {
        throw new GeoImportError(
          `The workbook has more than ${MAX_IMPORT_ROWS} data rows. Split it.`,
        );
      }

      const lgdCode = codeText(row.getCell(1));
      if (!geoLgdPattern.test(lgdCode)) {
        throw new GeoImportError(`${source}: ${columns[0]} must be 1 to 10 letters or digits.`);
      }
      const first = seen.get(lgdCode);
      if (first)
        throw new GeoImportError(`${source}: LGD code ${lgdCode} also appears in ${first}.`);

      const nameEn = cellText(row.getCell(2).value);
      const nameTe = cellText(row.getCell(3).value);
      for (const [column, name] of [
        [columns[1], nameEn],
        [columns[2], nameTe],
      ] as const) {
        const max = geoNameLimits[column];
        if (!name || name.length > max || name.includes("\0")) {
          throw new GeoImportError(
            `${source}: ${column} must contain 1 to ${max} text characters.`,
          );
        }
      }
      seen.set(lgdCode, source);
      rows.push({ values: { lgdCode, nameEn, nameTe }, source });
    });
    if (!rows.length) throw new GeoImportError(`${label}: The worksheet has no data rows.`);
    return { name: sheet.name, rows };
  });
}

async function resolveRows(
  tx: Prisma.TransactionClient,
  level: GeoWorkbookLevel,
  sheets: WorkbookSheet[],
  selectedParentId: string | undefined,
): Promise<ImportRow[]> {
  if (level === "districts") return sheets.flatMap(({ rows }) => rows);

  const where = selectedParentId
    ? { id: selectedParentId }
    : { lgdCode: { in: sheets.map(({ name }) => name) } };
  const select = { id: true, lgdCode: true } as const;
  const parents =
    level === "mandals"
      ? await tx.district.findMany({ where, select })
      : await tx.mandal.findMany({ where, select });
  const ids = new Map(parents.map(({ id, lgdCode }) => [selectedParentId ?? lgdCode, id]));
  const parent = level === "mandals" ? "district" : "mandal";
  return sheets.flatMap(({ name, rows }) => {
    const parentId = ids.get(selectedParentId ?? name);
    if (!parentId) {
      const message = selectedParentId
        ? `The selected ${parent} could not be found.`
        : `Sheet "${name}": No ${parent} has that LGD code.`;
      throw new GeoImportError(message);
    }
    return rows.map((row) => ({ ...row, parentId }));
  });
}

async function createBatch(
  tx: Prisma.TransactionClient,
  level: GeoWorkbookLevel,
  rows: ImportRow[],
) {
  if (level === "districts") {
    await tx.district.createMany({ data: rows.map(({ values }) => values) });
  } else if (level === "mandals") {
    await tx.mandal.createMany({
      data: rows.map(({ values, parentId }) => ({ ...values, districtId: parentId! })),
    });
  } else {
    await tx.village.createMany({
      data: rows.map(({ values, parentId }) => ({ ...values, mandalId: parentId! })),
    });
  }
}

export async function saveGeoWorkbook(
  tx: Prisma.TransactionClient,
  level: GeoWorkbookLevel,
  sheets: WorkbookSheet[],
  selectedParentId: string | undefined,
) {
  const rows = await resolveRows(tx, level, sheets, selectedParentId);
  rows.sort((a, b) => (a.values.lgdCode < b.values.lgdCode ? -1 : 1));
  const { table, parent } = entities[level];
  const created: ImportRow[] = [];
  const updated: GeoValues[] = [];
  for (let index = 0; index < rows.length; index += batchSize) {
    const batch = rows.slice(index, index + batchSize);
    // Lock existing rows so the parent and name checks stay valid until the workbook commits.
    const existing = await tx.$queryRaw<StoredRow[]>`
      SELECT lgd_code AS "lgdCode", name_en AS "nameEn", name_te AS "nameTe", ${parent} AS "parentId"
      FROM ${table}
      WHERE lgd_code IN (${Prisma.join(batch.map(({ values }) => values.lgdCode))})
      ORDER BY lgd_code COLLATE "C"
      FOR UPDATE
    `;
    const byCode = new Map(existing.map((row) => [row.lgdCode, row]));
    for (const row of batch) {
      const { lgdCode, nameEn, nameTe } = row.values;
      const current = byCode.get(lgdCode);
      if (!current) {
        created.push(row);
      } else if (current.parentId !== (row.parentId ?? null)) {
        throw new GeoImportError(
          `${row.source}: LGD code ${lgdCode} already belongs to a different ${level === "mandals" ? "district" : "mandal"}.`,
        );
      } else if (current.nameEn !== nameEn || current.nameTe !== nameTe) {
        updated.push(row.values);
      }
    }
  }

  for (let index = 0; index < created.length; index += batchSize) {
    await createBatch(tx, level, created.slice(index, index + batchSize));
  }
  for (let index = 0; index < updated.length; index += batchSize) {
    const values = updated
      .slice(index, index + batchSize)
      .map(({ lgdCode, nameEn, nameTe }) => Prisma.sql`(${lgdCode}, ${nameEn}, ${nameTe})`);
    await tx.$executeRaw`
      UPDATE ${table} AS target
      SET name_en = incoming.name_en, name_te = incoming.name_te
      FROM (VALUES ${Prisma.join(values)}) AS incoming(lgd_code, name_en, name_te)
      WHERE target.lgd_code = incoming.lgd_code
    `;
  }
  return {
    created: created.length,
    updated: updated.length,
    unchanged: rows.length - created.length - updated.length,
  };
}
