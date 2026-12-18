import { z } from "zod";

/**
 * Pure cancellation-refund rules (implementation plan §5.2), shared by the admin API, the booking
 * snapshot and the refund engine.
 *
 * A rule is a list of tiers ordered from furthest to nearest the slot. Cancelling `h` hours before
 * the slot starts gives the refund % of the first tier whose `hoursBefore` is ≤ h, so with the
 * default tiers exactly 24 h before still refunds 100 %.
 */
export const tierSchema = z.strictObject({
  hoursBefore: z.number().int().min(0).max(720),
  refundPct: z.number().int().min(0).max(100),
});
export type Tier = z.infer<typeof tierSchema>;

export const tiersSchema = z
  .array(tierSchema)
  .min(1)
  .max(6)
  .superRefine((tiers, ctx) => {
    tiers.forEach((tier, i) => {
      if (i === 0) return;
      const previous = tiers[i - 1];
      if (tier.hoursBefore >= previous.hoursBefore)
        ctx.addIssue({
          code: "custom",
          path: [i, "hoursBefore"],
          message: "List tiers from the most hours before the slot to the fewest.",
        });
      if (tier.refundPct > previous.refundPct)
        ctx.addIssue({
          code: "custom",
          path: [i, "refundPct"],
          message: "The refund cannot grow as the slot gets closer.",
        });
    });
    if (tiers.length && tiers[tiers.length - 1].hoursBefore !== 0)
      ctx.addIssue({
        code: "custom",
        path: [tiers.length - 1, "hoursBefore"],
        message: "The last tier must start at 0 hours, so every cancellation is covered.",
      });
  });

/** Refund % for a cancellation `hoursBeforeSlot` hours before the slot (negative = after start). */
export function refundPctFor(tiers: Tier[], hoursBeforeSlot: number): number {
  const parsed = tiersSchema.parse(tiers);
  const hours = Math.max(0, hoursBeforeSlot);
  return (parsed.find((tier) => hours >= tier.hoursBefore) ?? parsed[parsed.length - 1]).refundPct;
}

export type RuleScope = "STATEWIDE" | "CATEGORY" | "DISTRICT" | "DISTRICT_CATEGORY";
export function scopeOf(rule: { categoryId: string | null; districtId: string | null }): RuleScope {
  if (rule.districtId && rule.categoryId) return "DISTRICT_CATEGORY";
  if (rule.districtId) return "DISTRICT";
  if (rule.categoryId) return "CATEGORY";
  return "STATEWIDE";
}
/** Higher wins when several rules apply: district + category, district, category, statewide. */
export const specificity: Record<RuleScope, number> = {
  DISTRICT_CATEGORY: 3,
  DISTRICT: 2,
  CATEGORY: 1,
  STATEWIDE: 0,
};
