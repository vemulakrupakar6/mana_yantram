import { access, constants } from "node:fs/promises";
import { resolve } from "node:path";
import { Router } from "express";
import { env } from "../../config/env.js";
import { database } from "../../config/database.js";
import { success } from "../../common/responses/success.js";
import { AppError } from "../../common/errors/app-error.js";
import { schedulerStatus } from "../../jobs/scheduler.js";
import { tasks } from "../../jobs/tasks.js";

export const healthRoutes = Router();
healthRoutes.get("/", (_req, res) => {
  success(res, "API is running.", { status: "ok" });
});
healthRoutes.get("/ready", async (_req, res) => {
  try {
    await database.$queryRaw`SELECT 1`;
  } catch {
    throw new AppError(503, "DATABASE_UNAVAILABLE", "PostgreSQL is unavailable.");
  }
  try {
    await access(resolve(env.STORAGE_ROOT), constants.R_OK | constants.W_OK);
  } catch {
    throw new AppError(503, "STORAGE_UNAVAILABLE", "File storage is unavailable.");
  }
  // Informational only: a stale background task should alert, not take the API out of rotation.
  const scheduler = env.SCHEDULER_ENABLED
    ? await schedulerStatus(tasks).then(
        (rows) => ({
          enabled: true,
          stale: rows.filter((row) => row.stale).map((row) => row.task),
        }),
        () => ({ enabled: true, stale: null }),
      )
    : { enabled: false, stale: [] };
  success(res, "Database is ready.", { status: "ready", scheduler });
});
