import { readFile } from "node:fs/promises";
import { database } from "../../config/database.js";
import { parseCsv } from "../../utils/csv.js";

const columns = [
  "district_lgd",
  "district_en",
  "district_te",
  "mandal_lgd",
  "mandal_en",
  "mandal_te",
  "village_lgd",
  "village_en",
  "village_te",
] as const;
export interface GeoImportCounts {
  districts: number;
  mandals: number;
  villages: number;
}
/** Thrown for a problem in the file itself (the API answers 422 with the message). */
export class GeoImportError extends Error {}

const BATCH = 500;
export const MAX_IMPORT_ROWS = 60_000;
export const geoLgdPattern = /^[A-Za-z0-9]{1,10}$/;
export const geoNameLimits: Record<string, number> = {
  district_en: 100,
  district_te: 100,
  mandal_en: 100,
  mandal_te: 100,
  village_en: 120,
  village_te: 120,
};

/** Checks the whole file before anything is written, so a bad row never leaves a half import. */
function validate(rows: Record<string, string>[]) {
  if (!rows.length) throw new GeoImportError("The CSV file has no data rows.");
  if (rows.length > MAX_IMPORT_ROWS)
    throw new GeoImportError(`The CSV file has more than ${MAX_IMPORT_ROWS} rows. Split it.`);
  for (const column of columns)
    if (!(column in rows[0])) throw new GeoImportError("Missing CSV column: " + column);
  const mandalDistrict = new Map<string, string>();
  const villageMandal = new Map<string, string>();
  rows.forEach((row, index) => {
    const line = "Row " + (index + 2) + ": ";
    for (const column of columns)
      if (!row[column]) throw new GeoImportError(line + column + " is empty.");
    for (const column of ["district_lgd", "mandal_lgd", "village_lgd"])
      if (!geoLgdPattern.test(row[column]))
        throw new GeoImportError(line + column + " must be 1 to 10 letters or digits.");
    for (const [column, max] of Object.entries(geoNameLimits))
      if (row[column].length > max)
        throw new GeoImportError(line + column + " is longer than " + max + " characters.");
    const mandalOwner = mandalDistrict.get(row.mandal_lgd);
    if (mandalOwner && mandalOwner !== row.district_lgd)
      throw new GeoImportError(
        line + "mandal " + row.mandal_lgd + " is listed under two different districts.",
      );
    mandalDistrict.set(row.mandal_lgd, row.district_lgd);
    const villageOwner = villageMandal.get(row.village_lgd);
    if (villageOwner && villageOwner !== row.mandal_lgd)
      throw new GeoImportError(
        line + "village " + row.village_lgd + " is listed under two different mandals.",
      );
    villageMandal.set(row.village_lgd, row.mandal_lgd);
  });
}

/** Upsert by lgd_code, one transaction per district. Never deletes. Idempotent. */
export async function importGeoText(text: string): Promise<GeoImportCounts> {
  const rows = parseCsv(text);
  validate(rows);
  const byDistrict = new Map<string, Record<string, string>[]>();
  for (const row of rows) {
    const group = byDistrict.get(row.district_lgd) ?? [];
    group.push(row);
    byDistrict.set(row.district_lgd, group);
  }
  const counts: GeoImportCounts = { districts: 0, mandals: 0, villages: 0 };
  for (const [lgd, districtRows] of byDistrict) {
    await database.$transaction(
      async (tx) => {
        const first = districtRows[0];
        const district = await tx.district.upsert({
          where: { lgdCode: lgd },
          create: { lgdCode: lgd, nameEn: first.district_en, nameTe: first.district_te },
          update: { nameEn: first.district_en, nameTe: first.district_te },
        });
        counts.districts++;
        const mandalIds = new Map<string, string>();
        for (const row of districtRows) {
          if (mandalIds.has(row.mandal_lgd)) continue;
          const mandal = await tx.mandal.upsert({
            where: { lgdCode: row.mandal_lgd },
            create: {
              lgdCode: row.mandal_lgd,
              districtId: district.id,
              nameEn: row.mandal_en,
              nameTe: row.mandal_te,
            },
            update: { districtId: district.id, nameEn: row.mandal_en, nameTe: row.mandal_te },
          });
          mandalIds.set(row.mandal_lgd, mandal.id);
          counts.mandals++;
        }
        const villages = new Map(
          districtRows.map((row) => [
            row.village_lgd,
            {
              lgdCode: row.village_lgd,
              mandalId: mandalIds.get(row.mandal_lgd)!,
              nameEn: row.village_en,
              nameTe: row.village_te,
            },
          ]),
        );
        for (let i = 0; i < villages.size; i += BATCH) {
          for (const village of [...villages.values()].slice(i, i + BATCH)) {
            await tx.village.upsert({
              where: { lgdCode: village.lgdCode },
              create: village,
              update: village,
            });
            counts.villages++;
          }
        }
      },
      { timeout: 120_000 },
    );
  }
  return counts;
}

export async function importGeoCsv(path: string): Promise<GeoImportCounts> {
  return importGeoText(await readFile(path, "utf8"));
}
