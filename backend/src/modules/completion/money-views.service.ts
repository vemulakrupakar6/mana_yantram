import { Prisma } from "@prisma/client";
import { z } from "zod";
import { database } from "../../config/database.js";
import { AppError } from "../../common/errors/app-error.js";
import { addDays, dateKeySchema, daysBetween, istInstant } from "../../common/time/ist.js";
import type { UserSummary } from "../auth/auth.types.js";
import { dateKeyOf } from "../bookings/bookings.repository.js";
import type { CompletedSnapshot } from "./completion.service.js";

/**
 * Read-only money pages (implementation plan §11): the farmer's payment history and the provider's
 * earnings per completed job. No ledger or settlement state (out of scope); figures come from the
 * bookings, captured payments, refunds and recorded cash.
 */

/* ------------------------------- payment history ------------------------------- */

export const historySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});
type HistoryQuery = z.infer<typeof historySchema>;
interface HistoryRow {
  kind: "PAYMENT" | "REFUND" | "CASH";
  id: string;
  bookingId: string;
  bookingNo: string;
  amountPaise: number;
  at: Date;
  detail: string | null;
  method: string | null;
  state: string | null;
  operationCode: string;
  nameEn: string;
  nameTe: string;
}

/** Everything the farmer paid online, got back, or paid in cash, newest first, with totals. */
export async function paymentHistory(user: UserSummary, q: HistoryQuery) {
  const farmer = await database.farmer.findUnique({
    where: { userId: user.id },
    select: { id: true },
  });
  const empty = {
    items: [],
    page: q.page,
    pageSize: q.pageSize,
    total: 0,
    totals: { paidOnlinePaise: 0, refundedPaise: 0, refundPendingPaise: 0, cashPaise: 0 },
  };
  if (!farmer) return empty;
  const entries = Prisma.sql`
    WITH mine AS (SELECT id FROM bookings WHERE farmer_id = ${farmer.id}::uuid),
    entries AS (
      SELECT 'PAYMENT' AS kind, t.id, t.booking_id, t.amount_paise, t.captured_at AS at,
             o.purpose::text AS detail, t.method, NULL::text AS state
      FROM payment_transactions t JOIN payment_orders o ON o.id = t.payment_order_id
      WHERE t.booking_id IN (SELECT id FROM mine)
      UNION ALL
      SELECT 'REFUND', r.id, r.booking_id, r.amount_paise, r.created_at, r.reason::text, NULL,
             r.status::text
      FROM refunds r WHERE r.booking_id IN (SELECT id FROM mine)
      UNION ALL
      SELECT 'CASH', b.id, b.id, b.cash_collected_paise, b.cash_recorded_at, NULL, NULL,
             CASE WHEN b.cash_confirmed_at IS NOT NULL THEN 'CONFIRMED'
                  WHEN b.status = 'DISPUTED' THEN 'DISPUTED' ELSE 'RECORDED' END
      FROM bookings b WHERE b.farmer_id = ${farmer.id}::uuid AND b.cash_recorded_at IS NOT NULL
    )`;
  const [rows, [totals]] = await Promise.all([
    database.$queryRaw<HistoryRow[]>`
      ${entries}
      SELECT e.kind, e.id, e.booking_id AS "bookingId", b.booking_no AS "bookingNo",
             e.amount_paise AS "amountPaise", e.at, e.detail, e.method, e.state,
             op.code AS "operationCode", op.name_en AS "nameEn", op.name_te AS "nameTe"
      FROM entries e JOIN bookings b ON b.id = e.booking_id
      JOIN operations op ON op.id = b.operation_id
      ORDER BY e.at DESC, e.id DESC
      LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`,
    database.$queryRaw<
      {
        total: number;
        paidOnlinePaise: number;
        refundedPaise: number;
        refundPendingPaise: number;
        cashPaise: number;
      }[]
    >`
      ${entries}
      SELECT count(*)::int AS total,
        COALESCE(sum(amount_paise) FILTER (WHERE kind = 'PAYMENT'), 0)::int AS "paidOnlinePaise",
        COALESCE(sum(amount_paise) FILTER (WHERE kind = 'REFUND' AND state = 'PROCESSED'), 0)::int
          AS "refundedPaise",
        COALESCE(sum(amount_paise) FILTER (WHERE kind = 'REFUND' AND state = 'PENDING'), 0)::int
          AS "refundPendingPaise",
        COALESCE(sum(amount_paise) FILTER (WHERE kind = 'CASH'), 0)::int AS "cashPaise"
      FROM entries`,
  ]);
  const { total, ...sums } = totals;
  return {
    items: rows.map(({ operationCode, nameEn, nameTe, bookingId, bookingNo, ...r }) => ({
      ...r,
      booking: { id: bookingId, bookingNo },
      operation: { code: operationCode, nameEn, nameTe },
    })),
    page: q.page,
    pageSize: q.pageSize,
    total,
    totals: sums,
  };
}

/* ------------------------------- provider earnings ------------------------------ */

export const MAX_EARNINGS_DAYS = 366;
const MAX_EARNINGS_ROWS = 2000;
export const earningsSchema = z
  .object({
    from: dateKeySchema,
    to: dateKeySchema,
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(50),
  })
  .refine((q) => q.to >= q.from, { path: ["to"], message: "The end date is before the start." })
  .refine((q) => daysBetween(q.from, q.to) < MAX_EARNINGS_DAYS, {
    path: ["to"],
    message: `Show at most ${MAX_EARNINGS_DAYS} days at a time.`,
  });
type EarningsQuery = z.infer<typeof earningsSchema>;

/**
 * Per completed job in the IST date range (by completion date): what the farmer was billed, the
 * platform fee, what the provider keeps, and how it was paid. Totals cover the whole range.
 */
export async function providerEarnings(user: UserSummary, q: EarningsQuery) {
  const provider = await database.provider.findUnique({
    where: { userId: user.id },
    select: { id: true },
  });
  if (!provider)
    throw new AppError(409, "PROFILE_REQUIRED", "Complete your provider profile first.");
  const rows = await database.booking.findMany({
    where: {
      providerId: provider.id,
      status: { in: ["COMPLETED", "CLOSED"] },
      completedAt: { gte: istInstant(q.from), lt: istInstant(addDays(q.to, 1)) },
    },
    orderBy: [{ completedAt: "desc" }, { id: "desc" }],
    take: MAX_EARNINGS_ROWS + 1,
    select: {
      id: true,
      bookingNo: true,
      status: true,
      paymentStatus: true,
      paymentMode: true,
      preferredDate: true,
      completedAt: true,
      finalAmountPaise: true,
      paidOnlinePaise: true,
      refundedPaise: true,
      cashCollectedPaise: true,
      priceSnapshot: true,
      operation: { select: { id: true, code: true, nameEn: true, nameTe: true } },
      village: { select: { id: true, nameEn: true, nameTe: true } },
      farmer: { select: { fullName: true } },
    },
  });
  const truncated = rows.length > MAX_EARNINGS_ROWS;
  const jobs = rows.slice(0, MAX_EARNINGS_ROWS).map((r) => {
    const final = (r.priceSnapshot as unknown as CompletedSnapshot).finalPrice;
    const billedPaise = r.finalAmountPaise ?? 0;
    const platformFeePaise = final?.platformFeePaise ?? 0;
    const onlinePaise = r.paidOnlinePaise - r.refundedPaise;
    return {
      id: r.id,
      bookingNo: r.bookingNo,
      status: r.status,
      paymentStatus: r.paymentStatus,
      paymentMode: r.paymentMode,
      date: dateKeyOf(r.preferredDate),
      completedAt: r.completedAt,
      operation: r.operation,
      village: r.village,
      farmer: { name: r.farmer.fullName },
      billedPaise,
      platformFeePaise,
      platformFeeChargedTo: final?.platformFeeChargedTo ?? "PROVIDER",
      taxPaise: final?.taxPaise ?? 0,
      netPaise: billedPaise - platformFeePaise,
      onlinePaise,
      cashPaise: r.cashCollectedPaise,
      refundedPaise: r.refundedPaise,
      outstandingPaise: Math.max(0, billedPaise - onlinePaise - r.cashCollectedPaise),
    };
  });
  const sum = (key: keyof (typeof jobs)[number]) =>
    jobs.reduce((total, j) => total + (j[key] as number), 0);
  return {
    from: q.from,
    to: q.to,
    totals: {
      jobs: jobs.length,
      billedPaise: sum("billedPaise"),
      platformFeePaise: sum("platformFeePaise"),
      netPaise: sum("netPaise"),
      onlinePaise: sum("onlinePaise"),
      cashPaise: sum("cashPaise"),
      refundedPaise: sum("refundedPaise"),
      outstandingPaise: sum("outstandingPaise"),
    },
    items: jobs.slice((q.page - 1) * q.pageSize, q.page * q.pageSize),
    page: q.page,
    pageSize: q.pageSize,
    total: jobs.length,
    truncated,
  };
}
