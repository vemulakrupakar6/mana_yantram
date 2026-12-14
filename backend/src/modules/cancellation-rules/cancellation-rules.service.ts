import { Prisma } from "@prisma/client";
import { z } from "zod";
import { database } from "../../config/database.js";
import { logger } from "../../config/logger.js";
import { AppError } from "../../common/errors/app-error.js";
import { isExclusionViolation } from "../../utils/pg-errors.js";
import { audit } from "../auth/auth.repository.js";
import type { RequestDetails, UserSummary } from "../auth/auth.types.js";
import {
  refundPctFor,
  scopeOf,
  specificity,
  tiersSchema,
  type RuleScope,
  type Tier,
} from "./cancellation-policy.js";

type Client = Prisma.TransactionClient | typeof database;
const DAY = 86_400_000;
const invalid = (field: string, message: string, status = 422, code = "VALIDATION_ERROR") =>
  new AppError(status, code, message, [{ field, message }]);

/* --------------------------------- schemas --------------------------------- */

export const createRuleSchema = z.strictObject({
  categoryId: z.uuid().optional(),
  districtId: z.uuid().optional(),
  tiers: tiersSchema,
  effectiveFrom: z.iso.datetime({ offset: true }).optional(),
  note: z.string().trim().min(3).max(300).optional(),
});
export const listRulesSchema = z.object({
  categoryId: z.uuid().optional(),
  districtId: z.uuid().optional(),
  scope: z.enum(["STATEWIDE", "CATEGORY", "DISTRICT", "DISTRICT_CATEGORY"]).optional(),
  status: z.enum(["CURRENT", "SCHEDULED", "ENDED", "INACTIVE"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});
export const previewSchema = z.object({
  hoursBefore: z.coerce.number().min(-720).max(8760),
  categoryId: z.uuid().optional(),
  districtId: z.uuid().optional(),
});

/* -------------------------------- resolution -------------------------------- */

export interface ResolvedRule {
  id: string;
  scope: RuleScope;
  tiers: Tier[];
  effectiveFrom: Date;
}

/**
 * The rule that applies to a booking: the most specific active rule effective at `at`
 * (district + category, district, category, then statewide). There is always a statewide rule.
 */
export async function resolveRule(
  client: Client,
  input: { categoryId?: string | null; districtId?: string | null; at?: Date },
): Promise<ResolvedRule> {
  const at = input.at ?? new Date();
  const rows = await client.cancellationRule.findMany({
    where: {
      isActive: true,
      effectiveFrom: { lte: at },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: at } }],
      AND: [
        {
          OR: [
            { categoryId: null },
            ...(input.categoryId ? [{ categoryId: input.categoryId }] : []),
          ],
        },
        {
          OR: [
            { districtId: null },
            ...(input.districtId ? [{ districtId: input.districtId }] : []),
          ],
        },
      ],
    },
    select: { id: true, categoryId: true, districtId: true, tiers: true, effectiveFrom: true },
  });
  const best = rows.sort((a, b) => specificity[scopeOf(b)] - specificity[scopeOf(a)])[0];
  if (!best) {
    logger.error({ at }, "No statewide cancellation rule is in force");
    throw new AppError(500, "CANCELLATION_RULE_MISSING", "Cancellation rules are not configured.");
  }
  return {
    id: best.id,
    scope: scopeOf(best),
    tiers: tiersSchema.parse(best.tiers),
    effectiveFrom: best.effectiveFrom,
  };
}

/* ---------------------------------- admin ---------------------------------- */

const ruleSelect = {
  id: true,
  categoryId: true,
  districtId: true,
  tiers: true,
  effectiveFrom: true,
  effectiveTo: true,
  supersedesId: true,
  isActive: true,
  note: true,
  createdAt: true,
  category: { select: { id: true, code: true, nameEn: true, nameTe: true } },
  district: { select: { id: true, nameEn: true, nameTe: true } },
  createdBy: { select: { id: true, username: true, displayName: true } },
} satisfies Prisma.CancellationRuleSelect;
type RuleRow = Prisma.CancellationRuleGetPayload<{ select: typeof ruleSelect }>;

export type RuleStatus = "CURRENT" | "SCHEDULED" | "ENDED" | "INACTIVE";
function statusOf(row: Pick<RuleRow, "isActive" | "effectiveFrom" | "effectiveTo">, now: Date) {
  if (!row.isActive) return "INACTIVE" as const;
  if (row.effectiveFrom > now) return "SCHEDULED" as const;
  if (row.effectiveTo && row.effectiveTo <= now) return "ENDED" as const;
  return "CURRENT" as const;
}
const present = (row: RuleRow, now = new Date()) => ({
  ...row,
  scope: scopeOf(row),
  status: statusOf(row, now),
});

/** Prisma filter for "same scope", treating a missing category or district as its own value. */
const sameScope = (categoryId: string | null, districtId: string | null) => ({
  categoryId,
  districtId,
});
const scopeLock = (categoryId: string | null, districtId: string | null) =>
  "cancellation-rule:" + (categoryId ?? "-") + ":" + (districtId ?? "-");

export async function listRules(query: z.infer<typeof listRulesSchema>) {
  const now = new Date();
  const scopeFilter: Prisma.CancellationRuleWhereInput =
    query.scope === "STATEWIDE"
      ? { categoryId: null, districtId: null }
      : query.scope === "CATEGORY"
        ? { categoryId: { not: null }, districtId: null }
        : query.scope === "DISTRICT"
          ? { categoryId: null, districtId: { not: null } }
          : query.scope === "DISTRICT_CATEGORY"
            ? { categoryId: { not: null }, districtId: { not: null } }
            : {};
  const statusFilter: Prisma.CancellationRuleWhereInput =
    query.status === "INACTIVE"
      ? { isActive: false }
      : query.status === "SCHEDULED"
        ? { isActive: true, effectiveFrom: { gt: now } }
        : query.status === "ENDED"
          ? { isActive: true, effectiveTo: { lte: now } }
          : query.status === "CURRENT"
            ? {
                isActive: true,
                effectiveFrom: { lte: now },
                OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
              }
            : {};
  const where: Prisma.CancellationRuleWhereInput = {
    AND: [
      scopeFilter,
      statusFilter,
      query.categoryId ? { categoryId: query.categoryId } : {},
      query.districtId ? { districtId: query.districtId } : {},
    ],
  };
  const total = await database.cancellationRule.count({ where });
  const rows = await database.cancellationRule.findMany({
    where,
    select: ruleSelect,
    orderBy: [{ effectiveFrom: "desc" }, { createdAt: "desc" }, { id: "asc" }],
    skip: (query.page - 1) * query.pageSize,
    take: query.pageSize,
  });
  return {
    items: rows.map((r) => present(r, now)),
    page: query.page,
    pageSize: query.pageSize,
    total,
  };
}

/**
 * Publishes a new version for a scope. From `effectiveFrom` (default now) it replaces whatever
 * that scope had: the version in force is closed at that moment, and any version scheduled to
 * start at or after it is withdrawn. A booking keeps the version it snapshotted.
 */
export async function createRule(
  user: UserSummary,
  input: z.infer<typeof createRuleSchema>,
  details: RequestDetails,
) {
  const now = Date.now();
  const from = input.effectiveFrom ? new Date(input.effectiveFrom) : new Date(now);
  if (from.getTime() < now - 60_000)
    throw invalid("effectiveFrom", "A rule cannot start in the past.");
  if (from.getTime() > now + 365 * DAY)
    throw invalid("effectiveFrom", "A rule can be scheduled at most a year ahead.");
  const categoryId = input.categoryId ?? null;
  const districtId = input.districtId ?? null;
  try {
    const id = await database.$transaction(async (tx) => {
      if (categoryId) {
        const category = await tx.serviceCategory.findFirst({
          where: { id: categoryId, isActive: true },
          select: { id: true },
        });
        if (!category) throw invalid("categoryId", "Unknown category.");
      }
      if (districtId) {
        const district = await tx.district.findFirst({
          where: { id: districtId, isActive: true },
          select: { id: true },
        });
        if (!district) throw invalid("districtId", "Unknown district.");
      }
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${scopeLock(categoryId, districtId)}))`;
      const open = await tx.cancellationRule.findMany({
        where: {
          ...sameScope(categoryId, districtId),
          isActive: true,
          OR: [{ effectiveTo: null }, { effectiveTo: { gt: from } }],
        },
        select: { id: true, effectiveFrom: true },
        orderBy: { effectiveFrom: "asc" },
      });
      let supersedes: string | null = null;
      for (const rule of open) {
        if (rule.effectiveFrom >= from) {
          await tx.cancellationRule.update({ where: { id: rule.id }, data: { isActive: false } });
          await audit(tx, details, "CANCELLATION_RULE_WITHDRAWN", user.id, {
            entityType: "cancellation_rule",
            entityId: rule.id,
            metadata: { replacedAt: from.toISOString() },
          });
        } else {
          await tx.cancellationRule.update({ where: { id: rule.id }, data: { effectiveTo: from } });
          supersedes = rule.id;
        }
      }
      const created = await tx.cancellationRule.create({
        data: {
          categoryId,
          districtId,
          tiers: input.tiers as unknown as Prisma.InputJsonArray,
          effectiveFrom: from,
          supersedesId: supersedes,
          note: input.note,
          createdById: user.id,
        },
        select: { id: true },
      });
      await audit(tx, details, "CANCELLATION_RULE_CREATED", user.id, {
        entityType: "cancellation_rule",
        entityId: created.id,
        metadata: {
          scope: scopeOf({ categoryId, districtId }),
          effectiveFrom: from.toISOString(),
          tiers: input.tiers as unknown as Prisma.InputJsonArray,
          supersedes,
        },
      });
      return created.id;
    });
    return present(
      await database.cancellationRule.findUniqueOrThrow({ where: { id }, select: ruleSelect }),
    );
  } catch (error) {
    if (isExclusionViolation(error))
      throw new AppError(
        409,
        "RULE_CONFLICT",
        "Another change to this scope happened at the same time. Reload and try again.",
      );
    throw error;
  }
}

/**
 * Withdraws a version. A scheduled version can always be withdrawn (the version before it is
 * extended again). The statewide version in force cannot: publish a replacement instead, so a
 * statewide rule always exists. Other scopes fall back to the broader rule.
 */
export async function deactivateRule(user: UserSummary, id: string, details: RequestDetails) {
  await database.$transaction(async (tx) => {
    const target = await tx.cancellationRule.findUnique({
      where: { id },
      select: { categoryId: true, districtId: true },
    });
    if (!target) throw new AppError(404, "NOT_FOUND", "Resource not found.");
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${scopeLock(target.categoryId, target.districtId)}))`;
    const rule = await tx.cancellationRule.findUniqueOrThrow({ where: { id } });
    const status = statusOf(rule, new Date());
    if (status === "INACTIVE" || status === "ENDED")
      throw new AppError(409, "INVALID_STATE", "This rule is no longer in force.");
    if (status === "CURRENT" && scopeOf(rule) === "STATEWIDE")
      throw new AppError(
        409,
        "LAST_STATEWIDE_RULE",
        "The statewide rule in force cannot be switched off. Publish a new version instead.",
      );
    await tx.cancellationRule.update({ where: { id }, data: { isActive: false } });
    if (status === "SCHEDULED")
      await tx.cancellationRule.updateMany({
        where: {
          ...sameScope(rule.categoryId, rule.districtId),
          isActive: true,
          effectiveTo: rule.effectiveFrom,
        },
        data: { effectiveTo: rule.effectiveTo },
      });
    await audit(tx, details, "CANCELLATION_RULE_DEACTIVATED", user.id, {
      entityType: "cancellation_rule",
      entityId: id,
      metadata: { scope: scopeOf(rule), status },
    });
  });
  return present(
    await database.cancellationRule.findUniqueOrThrow({ where: { id }, select: ruleSelect }),
  );
}

/** "What would a cancellation N hours before the slot refund?" for the admin calculator. */
export async function preview(query: z.infer<typeof previewSchema>) {
  const rule = await resolveRule(database, query);
  return { rule, refundPct: refundPctFor(rule.tiers, query.hoursBefore) };
}
