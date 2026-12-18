import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { database } from "../config/database.js";
import { runIfDue, Scheduler, schedulerStatus, type Task } from "./scheduler.js";

const names: string[] = [];
function task(overrides: Partial<Task> = {}): Task & { runs: number } {
  const name = "test-" + randomUUID().slice(0, 8);
  names.push(name);
  const t = {
    name,
    intervalMs: 60_000,
    runs: 0,
    run: async () => {
      t.runs++;
      return 3;
    },
    ...overrides,
  };
  return t;
}
afterAll(async () => {
  await database.schedulerLease.deleteMany({ where: { task: { in: names } } });
});

describe("scheduler", () => {
  it("runs a task at most once per interval", async () => {
    const t = task();
    expect(await runIfDue(t)).toBe(true);
    expect(await runIfDue(t)).toBe(false);
    expect(t.runs).toBe(1);
    const row = await database.schedulerLease.findUniqueOrThrow({ where: { task: t.name } });
    expect(row.lastFinishedAt).not.toBeNull();
    expect(row.lastError).toBeNull();
    // Once the interval has passed it is due again.
    await database.schedulerLease.update({
      where: { task: t.name },
      data: { lastStartedAt: new Date(Date.now() - 61_000) },
    });
    expect(await runIfDue(t)).toBe(true);
    expect(t.runs).toBe(2);
  });

  it("lets only one of two concurrent claims run, and respects an unexpired lease", async () => {
    let release!: () => void;
    const blocked = new Promise<void>((r) => (release = r));
    const t = task({ intervalMs: 0 });
    t.run = async () => {
      t.runs++;
      await blocked;
    };
    const first = runIfDue(t);
    for (
      let i = 0;
      i < 50 && !(await database.schedulerLease.count({ where: { task: t.name } }));
      i++
    )
      await new Promise((r) => setTimeout(r, 20));
    expect(await runIfDue(t)).toBe(false); // lease held by the running claim
    release();
    expect(await first).toBe(true);
    expect(t.runs).toBe(1);
    expect(await runIfDue(t)).toBe(true); // interval 0: due again once released
  });

  it("records a failure and reports stale tasks", async () => {
    const t = task({
      run: async () => {
        throw new Error("boom");
      },
    });
    expect(await runIfDue(t)).toBe(true);
    const row = await database.schedulerLease.findUniqueOrThrow({ where: { task: t.name } });
    expect(row.lastError).toBe("Error: boom");
    expect(row.lockedUntil.getTime()).toBeLessThanOrEqual(row.lastFinishedAt!.getTime());
    const never = task();
    const status = await schedulerStatus([t, never]);
    expect(status.find((s) => s.task === never.name)?.stale).toBe(true);
    expect(status.find((s) => s.task === t.name)?.stale).toBe(false);
  });

  it("starts, ticks and stops cleanly", async () => {
    const t = task();
    const scheduler = new Scheduler([t]);
    scheduler.start();
    for (let i = 0; i < 100 && t.runs === 0; i++) await new Promise((r) => setTimeout(r, 30));
    await scheduler.stop(2_000);
    expect(t.runs).toBe(1);
  });
});
