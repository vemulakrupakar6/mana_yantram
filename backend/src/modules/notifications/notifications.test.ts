import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { database } from "../../config/database.js";
import {
  as,
  cleanupFactories,
  clearLoginLimits,
  provisionFarmer,
  provisionProvider,
  signIn,
} from "../../../tests/factories.js";
import { notify, purgeReadNotifications } from "./notifications.service.js";

beforeEach(clearLoginLimits);
afterAll(cleanupFactories);

async function session(provision = provisionFarmer) {
  const user = await provision();
  return { user, token: (await signIn(user.username)).token };
}

describe("notifications", () => {
  it("lists newest first with a keyset cursor, counts unread and marks read", async () => {
    const { user, token } = await session();
    const base = Date.now() - 60_000;
    // Five rows; two share a timestamp so the id tie-break is exercised.
    await database.notification.createMany({
      data: [0, 1, 2, 2, 4].map((offset, i) => ({
        userId: user.id,
        eventCode: "BOOKING_CONFIRMED",
        params: { bookingNo: "MY-" + i },
        createdAt: new Date(base + offset * 1000),
      })),
    });
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: {
        items: { id: string; params: { bookingNo: string } }[];
        nextCursor: string | null;
      } = (
        await as(token)
          .get("/notifications?limit=2" + (cursor ? "&cursor=" + cursor : ""))
          .expect(200)
      ).body.data;
      expect(page.items.length).toBeLessThanOrEqual(2);
      seen.push(...page.items.map((n) => n.params.bookingNo));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
    expect(seen[0]).toBe("MY-4");
    expect(seen[4]).toBe("MY-0");

    expect((await as(token).get("/notifications/unread-count").expect(200)).body.data.count).toBe(
      5,
    );
    const first = (await as(token).get("/notifications?limit=1").expect(200)).body.data.items[0];
    const read = (
      await as(token)
        .post("/notifications/" + first.id + "/read")
        .expect(200)
    ).body.data;
    expect(read.readAt).not.toBeNull();
    // Marking again is harmless and keeps the first read time.
    expect(
      (
        await as(token)
          .post("/notifications/" + first.id + "/read")
          .expect(200)
      ).body.data.readAt,
    ).toBe(read.readAt);
    expect(
      (await as(token).get("/notifications?unread=true").expect(200)).body.data.items,
    ).toHaveLength(4);
    expect((await as(token).post("/notifications/read-all").expect(200)).body.data.updated).toBe(4);
    expect((await as(token).get("/notifications/unread-count")).body.data.count).toBe(0);

    await as(token).get("/notifications?cursor=bad").expect(422);
    await as(token).get("/notifications?limit=51").expect(422);
  });

  it("never shows or changes another user's notifications", async () => {
    const owner = await session();
    const other = await session(provisionProvider);
    await notify(database, { userId: owner.user.id, event: "BOOKING_REQUESTED" });
    const id = (await database.notification.findFirstOrThrow({ where: { userId: owner.user.id } }))
      .id;
    expect((await as(other.token).get("/notifications")).body.data.items).toEqual([]);
    expect(
      (
        await as(other.token)
          .post("/notifications/" + id + "/read")
          .expect(404)
      ).body.code,
    ).toBe("NOT_FOUND");
    await as(other.token).post("/notifications/not-a-uuid/read").expect(404);
    await as(other.token).post("/notifications/read-all").expect(200);
    expect((await database.notification.findUniqueOrThrow({ where: { id } })).readAt).toBeNull();
    await as("bad").get("/notifications").expect(401);
  });

  it("writes each dedupe key once, rejects unknown events, and purges only old read rows", async () => {
    const { user } = await session();
    const input = {
      userId: user.id,
      event: "REMINDER_DAY_BEFORE" as const,
      dedupeKey: "reminder:" + user.id,
    };
    expect(await notify(database, [input, input])).toBe(1);
    expect(await notify(database, input)).toBe(0);
    await expect(
      database.notification.create({ data: { userId: user.id, eventCode: "bad code" } }),
    ).rejects.toThrow();

    const old = new Date(Date.now() - 91 * 86_400_000);
    await database.notification.createMany({
      data: [
        { userId: user.id, eventCode: "BOOKING_EXPIRED", readAt: old, createdAt: old },
        { userId: user.id, eventCode: "BOOKING_EXPIRED", readAt: null, createdAt: old },
      ],
    });
    expect(await purgeReadNotifications()).toBeGreaterThanOrEqual(1);
    expect(
      await database.notification.count({
        where: { userId: user.id, eventCode: "BOOKING_EXPIRED" },
      }),
    ).toBe(1);
  });
});
