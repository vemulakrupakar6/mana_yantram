import { Prisma } from "@prisma/client";
import { z } from "zod";
import { database } from "../../config/database.js";
import { AppError } from "../../common/errors/app-error.js";
import type { UserSummary } from "../auth/auth.types.js";

/**
 * Event catalogue. The client renders each code through i18next (`notifications.<CODE>.title`
 * and `.body`) with `params`, so text follows the reader's language. SMS and push channels will
 * hang off `notify()` later without changing any caller.
 */
export const notificationEvents = [
  "BOOKING_REQUESTED",
  "BOOKING_ACCEPTED_PAY_ADVANCE",
  "BOOKING_CONFIRMED",
  "BOOKING_REJECTED",
  "BOOKING_EXPIRED",
  "BOOKING_CANCELLED",
  "PAYMENT_RECEIVED",
  "PAYMENT_TIMEOUT_CANCELLED",
  "REFUND_INITIATED",
  "REFUND_PROCESSED",
  "REFUND_FAILED",
  "LATE_PAYMENT_REFUNDED",
  "OPERATOR_ASSIGNED",
  "RESCHEDULE_REQUESTED",
  "RESCHEDULE_ACCEPTED",
  "RESCHEDULE_DECLINED",
  "RESCHEDULE_EXPIRED",
  "REMINDER_DAY_BEFORE",
  "REMINDER_DAY_OF",
  "JOB_STARTED",
  "WORK_SUBMITTED",
  "BOOKING_COMPLETED",
  "BALANCE_DUE",
  "CASH_RECORDED",
  "CASH_CONFIRMED",
  "DISPUTE_RAISED",
] as const;
export type NotificationEvent = (typeof notificationEvents)[number];
type ParamValue = string | number | boolean | null;

export interface NotifyInput {
  userId: string;
  event: NotificationEvent;
  /** Values shown in the text, e.g. { bookingNo }. Never put secrets or other people's PII here. */
  params?: Record<string, ParamValue>;
  entityType?: string;
  entityId?: string;
  /** Rows with the same key are written once (reminders, retries). */
  dedupeKey?: string;
}

/** Writes notifications in the caller's transaction, so they exist only if the change commits. */
export async function notify(
  client: Prisma.TransactionClient | typeof database,
  input: NotifyInput | NotifyInput[],
) {
  const rows = (Array.isArray(input) ? input : [input]).map((n) => ({
    userId: n.userId,
    eventCode: n.event,
    params: (n.params ?? {}) as Prisma.InputJsonObject,
    entityType: n.entityType,
    entityId: n.entityId,
    dedupeKey: n.dedupeKey,
  }));
  if (rows.length === 0) return 0;
  const result = await client.notification.createMany({ data: rows, skipDuplicates: true });
  return result.count;
}

export const listQuerySchema = z.object({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  unread: z.enum(["true", "false"]).optional(),
});

const select = {
  id: true,
  eventCode: true,
  params: true,
  entityType: true,
  entityId: true,
  readAt: true,
  createdAt: true,
} satisfies Prisma.NotificationSelect;

const encodeCursor = (row: { createdAt: Date; id: string }) =>
  Buffer.from(row.createdAt.toISOString() + "|" + row.id).toString("base64url");
function decodeCursor(cursor: string) {
  const [at, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  const createdAt = new Date(at);
  if (Number.isNaN(createdAt.getTime()) || !z.uuid().safeParse(id).success)
    throw new AppError(422, "VALIDATION_ERROR", "Validation failed.", [
      { field: "cursor", message: "Invalid cursor." },
    ]);
  return { createdAt, id };
}

/** Newest first, keyset-paginated. */
export async function list(user: UserSummary, query: z.infer<typeof listQuerySchema>) {
  const after = query.cursor ? decodeCursor(query.cursor) : null;
  const rows = await database.notification.findMany({
    where: {
      userId: user.id,
      ...(query.unread === "true" ? { readAt: null } : {}),
      ...(after
        ? {
            OR: [
              { createdAt: { lt: after.createdAt } },
              { createdAt: after.createdAt, id: { lt: after.id } },
            ],
          }
        : {}),
    },
    select,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: query.limit + 1,
  });
  const items = rows.slice(0, query.limit);
  return {
    items,
    nextCursor: rows.length > query.limit ? encodeCursor(items[items.length - 1]) : null,
  };
}
export async function unreadCount(user: UserSummary) {
  return { count: await database.notification.count({ where: { userId: user.id, readAt: null } }) };
}
export async function markRead(user: UserSummary, id: string) {
  const own = await database.notification.findFirst({
    where: { id, userId: user.id },
    select: { id: true },
  });
  if (!own) throw new AppError(404, "NOT_FOUND", "Resource not found.");
  await database.notification.updateMany({
    where: { id, userId: user.id, readAt: null },
    data: { readAt: new Date() },
  });
  return database.notification.findUniqueOrThrow({ where: { id }, select });
}
export async function markAllRead(user: UserSummary) {
  const result = await database.notification.updateMany({
    where: { userId: user.id, readAt: null },
    data: { readAt: new Date() },
  });
  return { updated: result.count };
}

/** Removes read notifications older than 90 days, in batches. Returns the number removed. */
export async function purgeReadNotifications() {
  return database.$executeRaw`
    DELETE FROM notifications
    WHERE id IN (SELECT id FROM notifications
                 WHERE read_at IS NOT NULL AND created_at < now() - interval '90 days' LIMIT 5000)`;
}
