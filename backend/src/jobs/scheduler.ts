import { database } from "../config/database.js";
import { logger } from "../config/logger.js";

/**
 * A small, pool-safe background scheduler (no Redis, no pg-boss).
 *
 * Each task has a row in `scheduler_leases`. A tick claims a task with one conditional upsert that
 * succeeds only when the previous lease has expired and the task's interval has passed, so across
 * any number of API instances each task runs at most once per interval. Tasks themselves must be
 * idempotent (guarded updates, `FOR UPDATE SKIP LOCKED`), because a lease can expire mid-run.
 */
export interface Task {
  name: string;
  intervalMs: number;
  /** How long a claim is held; defaults to 5 minutes. Should exceed the task's worst run time. */
  leaseMs?: number;
  /** Returns the number of rows/items handled, for the logs. */
  run: () => Promise<number | void>;
}

const DEFAULT_LEASE_MS = 5 * 60_000;
const TICK_MS = 10_000;

async function claim(task: Task): Promise<boolean> {
  const leaseMs = task.leaseMs ?? DEFAULT_LEASE_MS;
  const rows = await database.$queryRaw<{ task: string }[]>`
    INSERT INTO scheduler_leases AS lease (task, locked_until, last_started_at)
    VALUES (${task.name}, clock_timestamp() + ${leaseMs} * interval '1 millisecond', clock_timestamp())
    ON CONFLICT (task) DO UPDATE
      SET locked_until = EXCLUDED.locked_until, last_started_at = EXCLUDED.last_started_at
      WHERE lease.locked_until <= clock_timestamp()
        AND (lease.last_started_at IS NULL
             OR lease.last_started_at <= clock_timestamp() - ${task.intervalMs} * interval '1 millisecond')
    RETURNING task`;
  return rows.length === 1;
}
async function release(task: Task, error?: unknown) {
  const message = error === undefined ? null : describe(error).slice(0, 500);
  await database.$executeRaw`
    UPDATE scheduler_leases
    SET locked_until = clock_timestamp(), last_finished_at = clock_timestamp(), last_error = ${message}
    WHERE task = ${task.name}`;
}
const describe = (error: unknown) =>
  error instanceof Error ? error.name + ": " + error.message : String(error);

/** Runs one task now if its lease and interval allow it. Returns false when it was not due. */
export async function runIfDue(task: Task): Promise<boolean> {
  if (!(await claim(task))) return false;
  const started = Date.now();
  try {
    const handled = await task.run();
    await release(task);
    logger.info(
      { task: task.name, handled: handled ?? null, durationMs: Date.now() - started },
      "Scheduled task finished",
    );
  } catch (error) {
    logger.error(
      { task: task.name, errorType: error instanceof Error ? error.name : typeof error },
      "Scheduled task failed",
    );
    await release(task, error).catch(() => undefined);
  }
  return true;
}

export class Scheduler {
  private timer?: NodeJS.Timeout;
  private running = new Map<string, Promise<boolean>>();
  private stopped = true;

  constructor(private readonly tasks: Task[]) {}

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    logger.info({ tasks: this.tasks.map((t) => t.name) }, "Scheduler started");
    this.schedule(1_000);
  }
  private schedule(delay: number) {
    if (this.stopped) return;
    this.timer = setTimeout(() => void this.tick(), delay);
    this.timer.unref();
  }
  private async tick() {
    for (const task of this.tasks) {
      if (this.stopped) break;
      if (this.running.has(task.name)) continue;
      const run = runIfDue(task)
        .catch((error: unknown) => {
          // Claiming failed (e.g. database briefly unavailable): try again on the next tick.
          logger.warn({ task: task.name, errorType: describe(error) }, "Scheduler claim failed");
          return false;
        })
        .finally(() => this.running.delete(task.name));
      this.running.set(task.name, run);
    }
    this.schedule(TICK_MS);
  }
  /** Stops ticking and waits (up to `timeoutMs`) for tasks already running. */
  async stop(timeoutMs = 8_000) {
    this.stopped = true;
    clearTimeout(this.timer);
    await Promise.race([
      Promise.allSettled([...this.running.values()]),
      new Promise((resolve) => setTimeout(resolve, timeoutMs).unref()),
    ]);
  }
}

/** Lease rows for the readiness check: a task is stale when it has not finished for 5 intervals. */
export async function schedulerStatus(tasks: Task[]) {
  const rows = await database.schedulerLease.findMany({
    where: { task: { in: tasks.map((t) => t.name) } },
  });
  const now = Date.now();
  return tasks.map((task) => {
    const row = rows.find((r) => r.task === task.name);
    const finished = row?.lastFinishedAt?.getTime();
    return {
      task: task.name,
      lastFinishedAt: row?.lastFinishedAt ?? null,
      lastError: row?.lastError ?? null,
      stale: finished === undefined || now - finished > 5 * task.intervalMs,
    };
  });
}
