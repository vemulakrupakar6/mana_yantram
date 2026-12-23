import { randomInt } from "node:crypto";
import ExcelJS from "exceljs";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../app.js";
import { database } from "../../config/database.js";
import {
  as,
  cleanupFactories,
  clearLoginLimits,
  provisionFarmer,
  provisionOfficer,
  sampleGeo,
  signIn,
} from "../../../tests/factories.js";
import { providerSession } from "../../../tests/provider-setup.js";
import { xlsxMediaType, type GeoWorkbookLevel } from "../masters/geo-workbook.js";

/** Rows these tests create all carry a Z prefix (LGD codes) or ZT_ (master codes) for cleanup. */
const lgd = () => "Z" + String(randomInt(0, 1e8)).padStart(8, "0");
const code = () => "ZT_" + randomInt(0, 1e9);

let token: string;
let adminId: string;
beforeAll(async () => {
  const admin = await provisionOfficer("STATE");
  adminId = admin.id;
  token = (await signIn(admin.username)).token;
});
beforeEach(clearLoginLimits);
afterAll(async () => {
  const where = { lgdCode: { startsWith: "Z" } };
  await database.equipmentService.deleteMany({
    where: { equipment: { category: { code: { startsWith: "ZT_" } } } },
  });
  await database.equipment.deleteMany({ where: { category: { code: { startsWith: "ZT_" } } } });
  await database.village.deleteMany({ where });
  await database.mandal.deleteMany({ where });
  await database.district.deleteMany({ where });
  await database.serviceCategory.deleteMany({ where: { code: { startsWith: "ZT_" } } });
  await database.crop.deleteMany({ where: { code: { startsWith: "ZT_" } } });
  await database.operation.deleteMany({ where: { code: { startsWith: "ZT_" } } });
  await database.documentType.deleteMany({ where: { code: { startsWith: "ZT_" } } });
  await database.rejectionReason.deleteMany({ where: { code: { startsWith: "ZT_" } } });
  await cleanupFactories();
});

const publicGet = (path: string) => request(app).get("/api/v1/masters" + path);
const names = { nameEn: "Test Name", nameTe: "పరీక్ష పేరు" };

describe("access", () => {
  it("is for settings.manage holders only", async () => {
    const district = await provisionOfficer("DISTRICT", (await sampleGeo()).district.id);
    const officer = (await signIn(district.username)).token;
    const farmer = (await signIn((await provisionFarmer()).username)).token;
    for (const other of [officer, farmer]) {
      await as(other).get("/admin/masters/geography/districts").expect(403);
      await as(other)
        .post("/admin/masters/crops")
        .send({ code: code(), ...names })
        .expect(403);
    }
    await request(app).get("/api/v1/admin/masters/crops").expect(401);
  });
  it("needs the CSRF header on writes", async () => {
    await request(app)
      .post("/api/v1/admin/masters/crops")
      .set("Authorization", "Bearer " + token)
      .send({ code: code(), ...names })
      .expect(403);
  });
});

describe("geography", () => {
  it("adds, renames and deactivates districts, mandals and villages, and audits each change", async () => {
    const dCode = lgd();
    const district = (
      await as(token)
        .post("/admin/masters/geography/districts")
        .send({ lgdCode: dCode, ...names })
        .expect(201)
    ).body.data;
    expect(district).toMatchObject({ lgdCode: dCode, isActive: true, mandalCount: 0 });
    await as(token)
      .post("/admin/masters/geography/districts")
      .send({ lgdCode: dCode, ...names })
      .expect(409)
      .expect((r) => expect(r.body.code).toBe("LGD_CODE_TAKEN"));

    const mandal = (
      await as(token)
        .post(`/admin/masters/geography/districts/${district.id}/mandals`)
        .send({ lgdCode: lgd(), ...names })
        .expect(201)
    ).body.data;
    const village = (
      await as(token)
        .post(`/admin/masters/geography/mandals/${mandal.id}/villages`)
        .send({ lgdCode: lgd(), ...names })
        .expect(201)
    ).body.data;

    const districts = (await as(token).get("/admin/masters/geography/districts").expect(200)).body
      .data;
    expect(districts.find((d: { id: string }) => d.id === district.id)).toMatchObject({
      mandalCount: 1,
      villageCount: 1,
    });
    const mandals = (
      await as(token).get(`/admin/masters/geography/districts/${district.id}/mandals`).expect(200)
    ).body.data;
    expect(mandals.district.id).toBe(district.id);
    expect(mandals.items[0]).toMatchObject({ id: mandal.id, villageCount: 1 });
    const villages = (
      await as(token).get(`/admin/masters/geography/mandals/${mandal.id}/villages`).expect(200)
    ).body.data;
    expect(villages.mandal.district.id).toBe(district.id);
    expect(villages.items.map((v: { id: string }) => v.id)).toEqual([village.id]);

    // Visible to everyone while active, hidden once deactivated; the admin list still shows it.
    expect((await publicGet("/districts")).body.data.map((d: { id: string }) => d.id)).toContain(
      district.id,
    );
    await as(token)
      .patch(`/admin/masters/geography/villages/${village.id}`)
      .send({ nameEn: "Renamed Village", isActive: false })
      .expect(200)
      .expect((r) =>
        expect(r.body.data).toMatchObject({ nameEn: "Renamed Village", isActive: false }),
      );
    expect((await publicGet(`/mandals/${mandal.id}/villages`)).body.data).toEqual([]);
    expect(
      (await as(token).get(`/admin/masters/geography/mandals/${mandal.id}/villages`)).body.data
        .items,
    ).toHaveLength(1);

    // A child cannot be switched on under a switched-off parent.
    await as(token)
      .patch(`/admin/masters/geography/districts/${district.id}`)
      .send({ isActive: false })
      .expect(200);
    await as(token)
      .patch(`/admin/masters/geography/mandals/${mandal.id}`)
      .send({ isActive: false })
      .expect(200);
    const blocked = await as(token)
      .patch(`/admin/masters/geography/mandals/${mandal.id}`)
      .send({ isActive: true })
      .expect(409);
    expect(blocked.body.code).toBe("PARENT_INACTIVE");
    expect(
      (await publicGet("/districts")).body.data.map((d: { id: string }) => d.id),
    ).not.toContain(district.id);
    await as(token)
      .patch(`/admin/masters/geography/districts/${district.id}`)
      .send({ isActive: true })
      .expect(200);
    await as(token)
      .patch(`/admin/masters/geography/mandals/${mandal.id}`)
      .send({ isActive: true })
      .expect(200);

    const actions = await database.auditLog.findMany({
      where: { actorUserId: adminId, entityId: { in: [district.id, mandal.id, village.id] } },
      select: { action: true, entityType: true },
    });
    expect(
      actions
        .filter((a) => a.action === "MASTER_CREATED")
        .map((a) => a.entityType)
        .sort(),
    ).toEqual(["district", "mandal", "village"]);
    expect(actions.some((a) => a.action === "MASTER_UPDATED")).toBe(true);
  });

  it("validates input and answers 404 for unknown rows", async () => {
    const bad = await as(token)
      .post("/admin/masters/geography/districts")
      .send({ lgdCode: "not valid!", nameEn: "X", nameTe: "" })
      .expect(422);
    expect(bad.body.errors.map((e: { field: string }) => e.field).sort()).toEqual([
      "lgdCode",
      "nameEn",
      "nameTe",
    ]);
    await as(token)
      .post("/admin/masters/geography/districts")
      .send({ lgdCode: lgd(), ...names, isActive: false })
      .expect(422);
    const unknown = "00000000-0000-4000-8000-000000000000";
    await as(token)
      .patch(`/admin/masters/geography/districts/${unknown}`)
      .send({ isActive: false })
      .expect(404);
    await as(token).get(`/admin/masters/geography/districts/${unknown}/mandals`).expect(404);
    await as(token).get("/admin/masters/geography/mandals/not-a-uuid/villages").expect(404);
    const district = (await sampleGeo()).district;
    await as(token).patch(`/admin/masters/geography/districts/${district.id}`).send({}).expect(422);
  });
});

describe("geography import", () => {
  const header =
    "district_lgd,district_en,district_te,mandal_lgd,mandal_en,mandal_te,village_lgd,village_en,village_te";
  const send = (body: string, type = "text/csv") =>
    as(token).post("/admin/masters/geography/import").set("Content-Type", type).send(body);

  it("loads a file, creating new rows once and only renaming on a repeat", async () => {
    const [d, m, v1, v2] = [lgd(), lgd(), lgd(), lgd()];
    const csv = `\uFEFF${header}\n${d},Import District,ఇంపోర్ట్ జిల్లా,${m},Import Mandal,ఇంపోర్ట్ మండలం,${v1},Village One,గ్రామం ఒకటి\n${d},Import District,ఇంపోర్ట్ జిల్లా,${m},Import Mandal,ఇంపోర్ట్ మండలం,${v2},"Village, Two",గ్రామం రెండు\n`;
    const first = (await send(csv).expect(200)).body.data;
    expect(first).toMatchObject({
      districts: 1,
      mandals: 1,
      villages: 2,
      created: { districts: 1, mandals: 1, villages: 2 },
    });
    const second = (await send(csv.replace("Village One", "Village 1")).expect(200)).body.data;
    expect(second.created).toEqual({ districts: 0, mandals: 0, villages: 0 });
    const village = await database.village.findUniqueOrThrow({ where: { lgdCode: v1 } });
    expect(village.nameEn).toBe("Village 1");
    expect((await database.village.findUniqueOrThrow({ where: { lgdCode: v2 } })).nameEn).toBe(
      "Village, Two",
    );
    expect(
      await database.auditLog.count({
        where: { actorUserId: adminId, action: "MASTER_IMPORTED" },
      }),
    ).toBeGreaterThanOrEqual(2);
  });

  it("refuses a bad file without importing any of it", async () => {
    const [d, m, v] = [lgd(), lgd(), lgd()];
    const good = `${d},Good District,జిల్లా,${m},Good Mandal,మండలం,${v},Good Village,గ్రామం`;
    const missingTelugu = `${lgd()},Another,,${lgd()},M,మ,${lgd()},V,గ్రా`;
    const empty = await send(`${header}\n${good}\n${missingTelugu}\n`).expect(422);
    expect(empty.body.errors[0].message).toMatch(/Row 3: district_te is empty/);
    expect(await database.district.count({ where: { lgdCode: d } })).toBe(0);

    const twoDistricts = `${good}\n${lgd()},Other District,జిల్లా,${m},Good Mandal,మండలం,${lgd()},V,గ్రా`;
    expect((await send(`${header}\n${twoDistricts}\n`).expect(422)).body.errors[0].message).toMatch(
      /two different districts/,
    );
    const longCode = `${good}\n${lgd()}1234,D,జ,${lgd()},M,మ,${lgd()},V,గ్రా`;
    expect((await send(`${header}\n${longCode}\n`).expect(422)).body.errors[0].message).toMatch(
      /1 to 10 letters or digits/,
    );
    expect((await send(`${header}\n`).expect(422)).body.errors[0].message).toMatch(/no data rows/);
    expect((await send("a,b\n1,2\n").expect(422)).body.errors[0].message).toMatch(
      /Missing CSV column/,
    );
    // Not text/csv: the body is not read as a file.
    await as(token).post("/admin/masters/geography/import").send({ csv: header }).expect(422);
  });
});

describe("geography Excel import", () => {
  const path = "/admin/masters/geography/excel/";
  const send = (level: GeoWorkbookLevel, body: Buffer, parentId?: string) =>
    as(token)
      .post(path + level)
      .query({ parentId })
      .set("Content-Type", xlsxMediaType)
      .send(body);
  const columns = (entity: string) => [entity + "_lgd", entity + "_en", entity + "_te"];
  const makeWorkbook = async (entity: string, sheets: { name: string; rows: string[][] }[]) => {
    const workbook = new ExcelJS.Workbook();
    for (const { name, rows } of sheets) {
      workbook.addWorksheet(name).addRows([columns(entity), ...rows]);
    }
    return Buffer.from(await workbook.xlsx.writeBuffer());
  };
  const entry = (lgdCode: string) => [lgdCode, names.nameEn, names.nameTe];

  it("provides an Excel template for each level", async () => {
    for (const [level, entity] of [
      ["districts", "district"],
      ["mandals", "mandal"],
      ["villages", "village"],
    ]) {
      const response = await as(token)
        .get(path + level + "/template")
        .buffer(true)
        .parse((res, callback) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => callback(null, Buffer.concat(chunks)));
        })
        .expect("Content-Type", xlsxMediaType)
        .expect("Content-Disposition", new RegExp(level + "-template.xlsx"))
        .expect(200);
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(Uint8Array.from(response.body as Buffer).buffer);
      const [sheet] = workbook.worksheets;
      expect([1, 2, 3].map((column) => sheet.getCell(1, column).text)).toEqual(columns(entity));
      expect(sheet.getColumn(1).numFmt).toBe("@");
    }
  });

  it("imports each level, resolves both parent modes, and updates names by LGD code", async () => {
    const [d1, d2, m1, m2, v1, v2] = Array.from({ length: 6 }, lgd);
    const districts = await makeWorkbook("district", [
      { name: "Districts", rows: [entry(d1), entry(d2)] },
    ]);
    await send("districts", districts)
      .expect(200)
      .expect((res) => expect(res.body.data).toEqual({ created: 2, updated: 0, unchanged: 0 }));
    const mandals = await makeWorkbook("mandal", [
      { name: d1, rows: [entry(m1)] },
      { name: d2, rows: [entry(m2)] },
    ]);
    await send("mandals", mandals)
      .expect(200)
      .expect((res) => expect(res.body.data).toEqual({ created: 2, updated: 0, unchanged: 0 }));
    const firstMandal = await database.mandal.findUniqueOrThrow({
      where: { lgdCode: m1 },
      include: { district: true },
    });
    expect(firstMandal.district.lgdCode).toBe(d1);

    const firstVillages = await makeWorkbook("village", [{ name: "Villages", rows: [entry(v1)] }]);
    await send("villages", firstVillages, firstMandal.id).expect(200);
    await send("villages", firstVillages, firstMandal.id)
      .expect(200)
      .expect((res) => expect(res.body.data).toEqual({ created: 0, updated: 0, unchanged: 1 }));
    const extraVillages = await makeWorkbook("village", [
      { name: m1, rows: [[v1, "Renamed Village", names.nameTe]] },
      { name: m2, rows: [entry(v2)] },
    ]);
    await send("villages", extraVillages)
      .expect(200)
      .expect((res) => expect(res.body.data).toEqual({ created: 1, updated: 1, unchanged: 0 }));
    const villages = await database.village.findMany({
      where: { lgdCode: { in: [v1, v2] } },
      include: { mandal: { include: { district: true } } },
    });
    expect(villages.find((row) => row.lgdCode === v1)).toMatchObject({
      nameEn: "Renamed Village",
      nameTe: names.nameTe,
      mandal: { lgdCode: m1 },
    });
    expect(villages.find((row) => row.lgdCode === v2)?.mandal.district.lgdCode).toBe(d2);
  });

  it("refuses a body that is not a workbook before anything is parsed or saved", async () => {
    const before = await database.district.count();
    const field = (res: { body: { errors: { field: string; message: string }[] } }) =>
      expect(res.body.errors).toEqual([
        { field: "file", message: "Choose an Excel (.xlsx) workbook." },
      ]);
    // Nothing, plain text, a PDF's first bytes, and a ZIP signature cut short.
    for (const bytes of [
      Buffer.alloc(0),
      Buffer.from("district_lgd,district_en,district_te"),
      Buffer.from("%PDF-1.7 not a workbook"),
      Buffer.from([0x50, 0x4b, 0x03]),
    ])
      await send("districts", bytes).expect(422).expect(field);
    // Another content type is never read as a file, so there is no body to accept.
    await as(token)
      .post(path + "districts")
      .send({ file: "x" })
      .expect(422)
      .expect(field);
    await as(token)
      .post(path + "districts")
      .set("Content-Type", "text/csv")
      .send("district_lgd,district_en,district_te")
      .expect(422)
      .expect(field);
    // A ZIP that is not a workbook passes the gate and is refused by the parser, with a reason.
    await send("districts", Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]))
      .expect(422)
      .expect((res) =>
        expect(res.body.errors[0]).toMatchObject({
          field: "file",
          message: expect.stringMatching(/readable Excel/),
        }),
      );
    // A good workbook sent to an unknown level is still a 404.
    const valid = await makeWorkbook("district", [{ name: "Districts", rows: [entry(lgd())] }]);
    await send("nonsense" as GeoWorkbookLevel, valid).expect(404);
    expect(await database.district.count()).toBe(before);
  });

  it("reports bad rows, unknown parents and conflicting assignments without saving the workbook", async () => {
    const [added, existing, unknown] = Array.from({ length: 3 }, lgd);
    const parent = await database.district.create({ data: { lgdCode: lgd(), ...names } });
    const otherParent = await database.district.create({ data: { lgdCode: lgd(), ...names } });
    await database.mandal.create({
      data: { lgdCode: existing, districtId: otherParent.id, ...names },
    });

    const conflict = await makeWorkbook("mandal", [
      { name: "Mandals", rows: [entry(added), entry(existing)] },
    ]);
    await send("mandals", conflict, parent.id)
      .expect(422)
      .expect((res) =>
        expect(res.body.errors[0].message).toMatch(/Sheet "Mandals", row 3.*different district/),
      );
    const missingParent = await makeWorkbook("mandal", [{ name: unknown, rows: [entry(added)] }]);
    await send("mandals", missingParent)
      .expect(422)
      .expect((res) =>
        expect(res.body.errors[0].message).toContain(`Sheet "${unknown}": No district`),
      );
    const duplicate = await makeWorkbook("mandal", [
      { name: parent.lgdCode, rows: [entry(added), entry(added)] },
    ]);
    await send("mandals", duplicate)
      .expect(422)
      .expect((res) => expect(res.body.errors[0].message).toMatch(/row 3.*also appears.*row 2/));
    const wrongHeaders = await makeWorkbook("village", [{ name: "Mandals", rows: [entry(added)] }]);
    await send("mandals", wrongHeaders, parent.id)
      .expect(422)
      .expect((res) =>
        expect(res.body.errors[0].message).toMatch(/row 1.*mandal_lgd, mandal_en, mandal_te/),
      );
    expect(await database.mandal.findUnique({ where: { lgdCode: added } })).toBeNull();
    expect(await database.mandal.findUnique({ where: { lgdCode: existing } })).toMatchObject({
      districtId: otherParent.id,
    });
  });
});

describe("crops, operations, document types and rejection reasons", () => {
  it("adds and edits crops, uppercasing the code, and hides inactive ones from everyone else", async () => {
    const c = code();
    const created = (
      await as(token)
        .post("/admin/masters/crops")
        .send({ code: c.toLowerCase(), ...names })
        .expect(201)
    ).body.data;
    expect(created.code).toBe(c);
    await as(token)
      .post("/admin/masters/crops")
      .send({ code: c, ...names })
      .expect(409)
      .expect((r) => expect(r.body.code).toBe("CODE_TAKEN"));
    expect((await publicGet("/crops")).body.data.map((x: { id: string }) => x.id)).toContain(
      created.id,
    );
    await as(token)
      .patch(`/admin/masters/crops/${created.id}`)
      .send({ isActive: false })
      .expect(200);
    expect((await publicGet("/crops")).body.data.map((x: { id: string }) => x.id)).not.toContain(
      created.id,
    );
    expect(
      (await as(token).get("/admin/masters/crops").expect(200)).body.data.find(
        (x: { id: string }) => x.id === created.id,
      ),
    ).toMatchObject({ isActive: false });
    await as(token)
      .post("/admin/masters/crops")
      .send({ code: "1 bad", ...names })
      .expect(422);
  });

  it("adds operations with a default pricing basis", async () => {
    const created = (
      await as(token)
        .post("/admin/masters/operations")
        .send({ code: code(), ...names, defaultPricingBasis: "HOUR" })
        .expect(201)
    ).body.data;
    expect(created.defaultPricingBasis).toBe("HOUR");
    await as(token)
      .patch(`/admin/masters/operations/${created.id}`)
      .send({ defaultPricingBasis: "DAY" })
      .expect(200)
      .expect((r) => expect(r.body.data.defaultPricingBasis).toBe("DAY"));
    await as(token)
      .post("/admin/masters/operations")
      .send({ code: code(), ...names, defaultPricingBasis: "WEEK" })
      .expect(422);
  });

  it("keeps the documents and the 'Other' reason that other code depends on switched on", async () => {
    for (const protectedCode of ["ID_PROOF", "BANK_PROOF", "REGISTRATION_CERTIFICATE"])
      await as(token)
        .patch(`/admin/masters/document-types/${protectedCode}`)
        .send({ isActive: false })
        .expect(409)
        .expect((r) => expect(r.body.code).toBe("PROTECTED_MASTER"));
    await as(token)
      .patch("/admin/masters/rejection-reasons/OTHER")
      .send({ isActive: false })
      .expect(409);
    // Renaming them is fine.
    const original = await database.rejectionReason.findUniqueOrThrow({ where: { code: "OTHER" } });
    await as(token)
      .patch("/admin/masters/rejection-reasons/OTHER")
      .send({ nameEn: original.nameEn })
      .expect(200);
    await as(token)
      .patch("/admin/masters/document-types/lower_case")
      .send({ isActive: true })
      .expect(404);
    await as(token)
      .patch("/admin/masters/document-types/NO_SUCH_DOC")
      .send({ isActive: true })
      .expect(404);
  });

  it("adds a document type and a rejection reason at the end of the list", async () => {
    const doc = (
      await as(token)
        .post("/admin/masters/document-types")
        .send({ code: code(), ...names, scope: "EQUIPMENT" })
        .expect(201)
    ).body.data;
    const others = (await as(token).get("/admin/masters/document-types")).body.data;
    expect(doc.sortOrder).toBe(Math.max(...others.map((d: { sortOrder: number }) => d.sortOrder)));
    await as(token)
      .patch(`/admin/masters/document-types/${doc.code}`)
      .send({ isActive: false, sortOrder: 50 })
      .expect(200);
    const reason = (
      await as(token)
        .post("/admin/masters/rejection-reasons")
        .send({ code: code(), ...names })
        .expect(201)
    ).body.data;
    expect(
      (await publicGet("/rejection-reasons")).body.data.map((r: { code: string }) => r.code),
    ).toContain(reason.code);
    expect(
      await database.auditLog.count({
        where: { actorUserId: adminId, entityType: { in: ["document_type", "rejection_reason"] } },
      }),
    ).toBeGreaterThanOrEqual(3);
  });
});

describe("service categories", () => {
  it("creates a category with its operations and documents, which the public list then shows", async () => {
    const ploughing = await database.operation.findUniqueOrThrow({ where: { code: "PLOUGHING" } });
    const sowing = await database.operation.findUniqueOrThrow({ where: { code: "SOWING" } });
    const c = code();
    const created = (
      await as(token)
        .post("/admin/masters/categories")
        .send({
          code: c,
          ...names,
          requiresPilotLicence: false,
          operationIds: [ploughing.id, sowing.id],
          documentTypeCodes: ["MACHINE_RC"],
        })
        .expect(201)
    ).body.data;
    expect(created.operationIds.sort()).toEqual([ploughing.id, sowing.id].sort());
    expect(created.documentTypeCodes).toEqual(["MACHINE_RC"]);
    const listed = (await publicGet("/categories")).body.data.find(
      (x: { code: string }) => x.code === c,
    );
    expect(listed.operations.map((o: { code: string }) => o.code).sort()).toEqual([
      "PLOUGHING",
      "SOWING",
    ]);
    expect(listed.requiredDocumentTypes).toEqual([{ code: "MACHINE_RC", scope: "EQUIPMENT" }]);

    const updated = (
      await as(token)
        .patch(`/admin/masters/categories/${created.id}`)
        .send({ operationIds: [sowing.id], documentTypeCodes: [], requiresPilotLicence: true })
        .expect(200)
    ).body.data;
    expect(updated).toMatchObject({
      operationIds: [sowing.id],
      documentTypeCodes: [],
      requiresPilotLicence: true,
    });
    await as(token)
      .post("/admin/masters/categories")
      .send({ code: code(), ...names, operationIds: [] })
      .expect(422);
    await as(token)
      .post("/admin/masters/categories")
      .send({ code: code(), ...names, operationIds: ["00000000-0000-4000-8000-000000000000"] })
      .expect(422);
    await as(token)
      .post("/admin/masters/categories")
      .send({ code: code(), ...names, operationIds: [sowing.id], documentTypeCodes: ["NO_SUCH"] })
      .expect(422);
  });

  it("refuses to remove an operation providers already have rate-card lines for", async () => {
    const ploughing = await database.operation.findUniqueOrThrow({ where: { code: "PLOUGHING" } });
    const sowing = await database.operation.findUniqueOrThrow({ where: { code: "SOWING" } });
    const category = (
      await as(token)
        .post("/admin/masters/categories")
        .send({ code: code(), ...names, operationIds: [ploughing.id, sowing.id] })
        .expect(201)
    ).body.data;
    const provider = await providerSession();
    const equipment = await database.equipment.create({
      data: {
        providerId: provider.id,
        categoryId: category.id,
        make: "Make",
        model: "M",
        year: 2020,
      },
    });
    await database.equipmentService.create({
      data: {
        equipmentId: equipment.id,
        operationId: ploughing.id,
        pricingBasis: "ACRE",
        ratePaise: 100_000,
        workRateAcresPerHour: 1,
      },
    });
    const refused = await as(token)
      .patch(`/admin/masters/categories/${category.id}`)
      .send({ operationIds: [sowing.id] })
      .expect(409);
    expect(refused.body.code).toBe("OPERATION_IN_USE");
    // Removing the unused one, or adding, is fine.
    await as(token)
      .patch(`/admin/masters/categories/${category.id}`)
      .send({ operationIds: [ploughing.id] })
      .expect(200);
    const after = await database.categoryOperation.findMany({ where: { categoryId: category.id } });
    expect(after.map((o) => o.operationId)).toEqual([ploughing.id]);
    // Switching it off keeps provider data and hides it from new choices.
    await as(token)
      .patch(`/admin/masters/categories/${category.id}`)
      .send({ isActive: false })
      .expect(200);
    expect(
      (await publicGet("/categories")).body.data.some((x: { id: string }) => x.id === category.id),
    ).toBe(false);
  });
});
