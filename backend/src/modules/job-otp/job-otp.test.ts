import { randomInt } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { database } from "../../config/database.js";
import { istDateKey } from "../../common/time/ist.js";
import {
  as,
  cleanupFactories,
  clearLoginLimits,
  provisionUser,
  signIn,
} from "../../../tests/factories.js";
import {
  accept,
  book,
  bookingContext,
  closeBody,
  farmerWithPlot,
  jobCode,
  key,
  listed,
  mobile,
  uploadJobPhoto,
  type Listed,
} from "../../../tests/booking-setup.js";
import { digest } from "../../utils/crypto.js";
import { MAX_ATTEMPTS } from "./job-otp.service.js";

const today = istDateKey(new Date());
beforeAll(async () => {
  await bookingContext();
});
beforeEach(async () => {
  await clearLoginLimits();
});
afterAll(async () => {
  await cleanupFactories();
});

const post = (token: string, path: string, body: Record<string, unknown> = {}, k = key()) =>
  as(token).post(path).set("Idempotency-Key", k).send(body);
async function operatorFor(p: Listed) {
  const user = await provisionUser("OPERATOR", { mobile: mobile() });
  const { token } = await signIn(user.username);
  const operator = await database.operator.create({
    data: {
      userId: user.id,
      providerId: p.provider.id,
      fullName: "Venkat " + randomInt(0, 1e6),
      equipment: { create: [{ equipmentId: p.equipment.id }] },
    },
  });
  return { user, token, operator };
}
/** A job assigned to an operator and due today. */
async function job(crew: "operator" | "self" = "operator") {
  const farmer = await farmerWithPlot();
  const p = await listed();
  const op = await operatorFor(p);
  const id = (await book(farmer, p.service).expect(201)).body.data.id as string;
  await accept(p, id).expect(200);
  await post(
    p.token,
    `/provider/bookings/${id}/assign`,
    crew === "operator" ? { operatorId: op.operator.id } : { selfOperated: true },
  ).expect(200);
  await database.booking.update({
    where: { id },
    data: { preferredDate: new Date(today + "T00:00:00Z") },
  });
  return { farmer, p, op, id };
}
const wrongCode = (code: string) => (code === "000000" ? "000001" : "000000");
const start = (ctx: Awaited<ReturnType<typeof job>>, otp: string, k = key()) =>
  post(ctx.op.token, `/operator/jobs/${ctx.id}/start`, { otp }, k);
const attempts = async (id: string, purpose: "START" | "COMPLETE") =>
  (
    await database.jobOtp.findUniqueOrThrow({
      where: { bookingId_purpose: { bookingId: id, purpose } },
    })
  ).attempts;

describe("asking for a code (the farmer)", () => {
  it("gives a six-digit code for an assigned job, and only the farmer can ask", async () => {
    const ctx = await job();
    const issued = (
      await as(ctx.farmer.token)
        .post(`/bookings/${ctx.id}/job-otp`)
        .send({ purpose: "START" })
        .expect(200)
    ).body.data;
    expect(issued).toMatchObject({ purpose: "START", code: expect.stringMatching(/^\d{6}$/) });
    expect(new Date(issued.expiresAt).getTime()).toBeGreaterThan(Date.now());
    await as(ctx.p.token)
      .post(`/bookings/${ctx.id}/job-otp`)
      .send({ purpose: "START" })
      .expect(403);
    await as(ctx.op.token)
      .post(`/bookings/${ctx.id}/job-otp`)
      .send({ purpose: "START" })
      .expect(403);
    const stranger = await farmerWithPlot();
    await as(stranger.token)
      .post(`/bookings/${ctx.id}/job-otp`)
      .send({ purpose: "START" })
      .expect(404);
    await as(ctx.farmer.token)
      .post(`/bookings/${ctx.id}/job-otp`)
      .send({ purpose: "NOPE" })
      .expect(422);
  });

  it("is refused when no code is needed: wrong status or too early", async () => {
    const ctx = await job();
    // The completion code only exists while the job is in progress.
    await as(ctx.farmer.token)
      .post(`/bookings/${ctx.id}/job-otp`)
      .send({ purpose: "COMPLETE" })
      .expect(409);
    const early = await job();
    await database.booking.update({
      where: { id: early.id },
      data: { preferredDate: new Date("2099-01-01T00:00:00Z") },
    });
    const refused = await as(early.farmer.token)
      .post(`/bookings/${early.id}/job-otp`)
      .send({ purpose: "START" })
      .expect(409);
    expect(refused.body.code).toBe("TOO_EARLY_TO_START");
  });

  it("shows the farmer whether a code can be asked for, never the code itself", async () => {
    const ctx = await job();
    const before = (await as(ctx.farmer.token).get(`/bookings/${ctx.id}`).expect(200)).body.data;
    expect(before.jobOtp).toEqual({ purpose: "START", canIssue: true, activeUntil: null });
    const code = await jobCode(ctx.farmer, ctx.id, "START");
    const after = (await as(ctx.farmer.token).get(`/bookings/${ctx.id}`).expect(200)).body.data;
    expect(after.jobOtp.activeUntil).toEqual(expect.any(String));
    expect(JSON.stringify(after)).not.toContain(code);
    // A job the provider works themselves needs the codes too.
    const own = await job("self");
    expect(
      (await as(own.farmer.token).get(`/bookings/${own.id}`).expect(200)).body.data.jobOtp,
    ).toEqual({ purpose: "START", canIssue: true, activeUntil: null });
  });
});

describe("starting with the code (the operator)", () => {
  it("needs the right code, uses it up, and a code from one job is useless on another", async () => {
    const ctx = await job();
    const other = await job();
    await start(ctx, "123456").expect(422); // nothing issued yet
    const code = await jobCode(ctx.farmer, ctx.id, "START");
    const otherCode = await jobCode(other.farmer, other.id, "START");
    await start(ctx, "12345").expect(422); // not six digits
    const wrong = await start(ctx, wrongCode(code)).expect(422);
    expect(wrong.body.code).toBe("OTP_INVALID");
    expect(await attempts(ctx.id, "START")).toBe(1);
    expect((await database.booking.findUniqueOrThrow({ where: { id: ctx.id } })).status).toBe(
      "SCHEDULED",
    );
    if (otherCode !== code) await start(ctx, otherCode).expect(422);
    await start(ctx, code).expect(200);
    expect((await database.booking.findUniqueOrThrow({ where: { id: ctx.id } })).status).toBe(
      "IN_PROGRESS",
    );
    // Used once: starting again is refused by the state machine, not by a replayed code.
    await start(ctx, code).expect(409);
  });

  it("locks the code after too many wrong tries; a new one replaces it", async () => {
    const ctx = await job();
    const code = await jobCode(ctx.farmer, ctx.id, "START");
    for (let i = 0; i < MAX_ATTEMPTS; i++)
      expect((await start(ctx, wrongCode(code)).expect(422)).body.code).toBe("OTP_INVALID");
    // Even the right code no longer works.
    const locked = await start(ctx, code).expect(422);
    expect(locked.body.code).toBe("OTP_NOT_ACTIVE");
    const fresh = await jobCode(ctx.farmer, ctx.id, "START");
    expect(await attempts(ctx.id, "START")).toBe(0);
    await start(ctx, fresh).expect(200);
  });

  it("refuses an expired code and an old one after a new one was issued", async () => {
    const ctx = await job();
    const first = await jobCode(ctx.farmer, ctx.id, "START");
    const second = await jobCode(ctx.farmer, ctx.id, "START");
    if (first !== second) await start(ctx, first).expect(422);
    await database.jobOtp.update({
      where: { bookingId_purpose: { bookingId: ctx.id, purpose: "START" } },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect((await start(ctx, second).expect(422)).body.code).toBe("OTP_NOT_ACTIVE");
    await start(ctx, await jobCode(ctx.farmer, ctx.id, "START")).expect(200);
  });

  it("asks the provider working their own job for the code too", async () => {
    const ctx = await job("self");
    const path = `/provider/bookings/${ctx.id}/start`;
    await post(ctx.p.token, path).expect(422);
    expect((await post(ctx.p.token, path, { otp: "123456" }).expect(422)).body.code).toBe(
      "OTP_NOT_ACTIVE",
    );
    const code = await jobCode(ctx.farmer, ctx.id, "START");
    expect((await post(ctx.p.token, path, { otp: wrongCode(code) }).expect(422)).body.code).toBe(
      "OTP_INVALID",
    );
    expect(await attempts(ctx.id, "START")).toBe(1);
    const started = await post(ctx.p.token, path, { otp: code }).expect(200);
    expect(started.body.data.status).toBe("IN_PROGRESS");
    // Used up, and never echoed back.
    const row = await database.jobOtp.findUniqueOrThrow({
      where: { bookingId_purpose: { bookingId: ctx.id, purpose: "START" } },
    });
    expect(row.consumedAt).not.toBeNull();
    expect(JSON.stringify(started.body)).not.toContain(code);
  });
});

describe("closing with photos and the completion code (the operator)", () => {
  async function started() {
    const ctx = await job();
    await start(ctx, await jobCode(ctx.farmer, ctx.id, "START")).expect(200);
    return ctx;
  }
  const submit = (ctx: Awaited<ReturnType<typeof job>>, body: Record<string, unknown>, k = key()) =>
    post(ctx.op.token, `/operator/jobs/${ctx.id}/submit-work`, body, k);

  it("needs photos of both kinds, the code, and keeps the photos with the booking", async () => {
    const ctx = await started();
    const code = await jobCode(ctx.farmer, ctx.id, "COMPLETE");
    const before = await uploadJobPhoto(ctx.op.token);
    const after = await uploadJobPhoto(ctx.op.token);
    await submit(ctx, { actualAreaAcres: 2.5, completionOtp: code }).expect(422);
    await submit(ctx, {
      actualAreaAcres: 2.5,
      completionOtp: code,
      beforePhotoIds: [before],
      afterPhotoIds: [],
    }).expect(422);
    await submit(ctx, {
      actualAreaAcres: 2.5,
      beforePhotoIds: [before],
      afterPhotoIds: [after],
    }).expect(422);
    await submit(ctx, {
      actualAreaAcres: 2.5,
      completionOtp: code,
      beforePhotoIds: [before],
      afterPhotoIds: [before],
    }).expect(422);
    const done = await submit(ctx, {
      actualAreaAcres: 2.5,
      completionOtp: code,
      beforePhotoIds: [before],
      afterPhotoIds: [after],
    }).expect(200);
    expect(done.body.data.status).toBe("WORK_SUBMITTED");
    expect(done.body.data.completion.photos.before.map((f: { id: string }) => f.id)).toEqual([
      before,
    ]);
    expect(done.body.data.completion.photos.after.map((f: { id: string }) => f.id)).toEqual([
      after,
    ]);
    const rows = await database.jobPhoto.findMany({ where: { bookingId: ctx.id } });
    expect(rows.map((r) => [r.fileId, r.kind]).sort()).toEqual(
      [
        [before, "BEFORE"],
        [after, "AFTER"],
      ].sort(),
    );
    // The farmer and the provider can see the photos; strangers cannot.
    await as(ctx.farmer.token).get(`/files/${before}`).expect(200);
    await as(ctx.p.token).get(`/files/${after}`).expect(200);
    const stranger = await farmerWithPlot();
    await as(stranger.token).get(`/files/${before}`).expect(404);
  });

  it("does not use up the code when the rest of the request is wrong", async () => {
    const ctx = await started();
    const code = await jobCode(ctx.farmer, ctx.id, "COMPLETE");
    await submit(ctx, await closeBody(ctx.op.token, code, { actualAreaAcres: 99 })).expect(422);
    const notMine = await uploadJobPhoto((await farmerWithPlot()).token);
    const refused = await submit(
      ctx,
      await closeBody(ctx.op.token, code, { beforePhotoIds: [notMine] }),
    ).expect(422);
    expect(refused.body.code).toBe("FILE_NOT_AVAILABLE");
    expect(await attempts(ctx.id, "COMPLETE")).toBe(0);
    expect(await database.jobPhoto.count({ where: { bookingId: ctx.id } })).toBe(0);
    await submit(ctx, await closeBody(ctx.op.token, code)).expect(200);
  });

  it("refuses a wrong completion code and a start code", async () => {
    const ctx = await started();
    const code = await jobCode(ctx.farmer, ctx.id, "COMPLETE");
    const bad = await submit(ctx, await closeBody(ctx.op.token, wrongCode(code))).expect(422);
    expect(bad.body.code).toBe("OTP_INVALID");
    expect(await attempts(ctx.id, "COMPLETE")).toBe(1);
    expect(await database.jobPhoto.count({ where: { bookingId: ctx.id } })).toBe(0);
    expect((await database.booking.findUniqueOrThrow({ where: { id: ctx.id } })).status).toBe(
      "IN_PROGRESS",
    );
  });

  it("asks the provider working their own job for the photos and the code too", async () => {
    const ctx = await job("self");
    await post(ctx.p.token, `/provider/bookings/${ctx.id}/start`, {
      otp: await jobCode(ctx.farmer, ctx.id, "START"),
    }).expect(200);
    const path = `/provider/bookings/${ctx.id}/submit-work`;
    await post(ctx.p.token, path, { actualAreaAcres: 2.5 }).expect(422);
    const code = await jobCode(ctx.farmer, ctx.id, "COMPLETE");
    await post(ctx.p.token, path, await closeBody(ctx.p.token, wrongCode(code))).expect(422);
    // An operator's photo cannot be used by the provider.
    const foreign = await post(
      ctx.p.token,
      path,
      await closeBody(ctx.p.token, code, { afterPhotoIds: [await uploadJobPhoto(ctx.op.token)] }),
    ).expect(422);
    expect(foreign.body.code).toBe("FILE_NOT_AVAILABLE");
    const done = await post(ctx.p.token, path, await closeBody(ctx.p.token, code)).expect(200);
    expect(done.body.data).toMatchObject({ status: "WORK_SUBMITTED" });
    expect(done.body.data.completion.photos.before).toHaveLength(1);
    expect(await database.jobPhoto.count({ where: { bookingId: ctx.id } })).toBe(2);
  });
});

describe("the code is never kept", () => {
  it("is not in the database, the timeline, the audit log, notifications or stored responses", async () => {
    const ctx = await job();
    const startCode = await jobCode(ctx.farmer, ctx.id, "START");
    const k = key();
    await start(ctx, startCode, k).expect(200);
    const completeCode = await jobCode(ctx.farmer, ctx.id, "COMPLETE");
    await post(
      ctx.op.token,
      `/operator/jobs/${ctx.id}/submit-work`,
      await closeBody(ctx.op.token, completeCode),
    ).expect(200);

    const users = [ctx.farmer.user.id, ctx.op.user.id, ctx.p.user.id];
    const dump = JSON.stringify({
      otps: await database.jobOtp.findMany({ where: { bookingId: ctx.id } }),
      events: await database.bookingEvent.findMany({ where: { bookingId: ctx.id } }),
      audit: await database.auditLog.findMany({ where: { actorUserId: { in: users } } }),
      notices: await database.notification.findMany({ where: { userId: { in: users } } }),
      keys: await database.idempotencyKey.findMany({ where: { userId: { in: users } } }),
    });
    // Quoted, so a code is not confused with a longer run of digits elsewhere.
    for (const code of [startCode, completeCode]) expect(dump).not.toContain(`"${code}"`);
    const stored = await database.jobOtp.findUniqueOrThrow({
      where: { bookingId_purpose: { bookingId: ctx.id, purpose: "START" } },
    });
    expect(stored.codeMac).toMatch(/^[0-9a-f]{64}$/);
    expect(stored.codeMac).not.toBe(digest(startCode));
    expect(stored.consumedAt).not.toBeNull();
    const audits = await database.auditLog.findMany({
      where: { action: { in: ["JOB_OTP_ISSUED", "JOB_STARTED"] }, entityId: ctx.id },
    });
    expect(audits.map((a) => a.action).sort()).toEqual([
      "JOB_OTP_ISSUED",
      "JOB_OTP_ISSUED",
      "JOB_STARTED",
    ]);
  });

  it("fingerprints the operator's request with a keyed HMAC, and still guards retries", async () => {
    const ctx = await job();
    const code = await jobCode(ctx.farmer, ctx.id, "START");
    const k = key();
    const first = await start(ctx, code, k).expect(200);
    const row = await database.idempotencyKey.findUniqueOrThrow({
      where: { userId_key: { userId: ctx.op.user.id, key: k } },
    });
    expect(row.fingerprintKeyId).not.toBeNull();
    expect(row.requestHash).toMatch(/^[0-9a-f]{64}$/);
    // A plain SHA-256 of the same request (what a stolen table could be brute-forced against) differs.
    const plain = digest(
      `POST /api/v1/operator/jobs/${ctx.id}/start\n${JSON.stringify({ otp: code })}`,
    );
    expect(row.requestHash).not.toBe(plain);
    // The same request again replays the stored answer without running again or counting an attempt.
    const replay = await start(ctx, code, k).expect(200);
    expect(replay.headers["idempotent-replayed"]).toBe("true");
    expect(replay.body).toEqual(first.body);
    // The same key for a different code is a different request.
    expect((await start(ctx, wrongCode(code), k).expect(422)).body.code).toBe(
      "IDEMPOTENCY_KEY_REUSED",
    );
  });
});
