/**
 * Search ranking (implementation plan §7, FR-SRC-05). Pure: candidates are scored on distance,
 * price, completion rate and rating, weighted by the admin's booking settings.
 *
 *   score = w_d·(1 − min(d / maxD, 1)) + w_p·(1 − normPrice) + w_c·completion + w_r·rating / 5
 *
 * maxD is the farthest candidate (or 1 m when all are at the same place); normPrice is the
 * candidate's position between the cheapest and dearest total (0 when all cost the same).
 */
export interface Weights {
  distance: number;
  price: number;
  completion: number;
  rating: number;
}
export interface Rankable {
  distanceM: number;
  totalPaise: number;
  /** Completed ÷ accepted jobs, 0–1; null when the provider has no history yet. */
  completionRate: number | null;
  /** Average rating 1–5; null until ratings exist (SRS §3.10). */
  rating: number | null;
}
export type Sort = "recommended" | "price" | "distance";

/** A provider with no history is scored as average rather than as the worst. */
export const NEUTRAL_COMPLETION = 0.5;
export const NEUTRAL_RATING = 3;

export function scoreAll<T extends Rankable>(
  candidates: T[],
  weights: Weights,
): (T & { score: number })[] {
  if (candidates.length === 0) return [];
  const maxD = Math.max(1, ...candidates.map((c) => c.distanceM));
  const prices = candidates.map((c) => c.totalPaise);
  const minP = Math.min(...prices);
  const spread = Math.max(...prices) - minP;
  return candidates.map((c) => {
    const distance = 1 - Math.min(c.distanceM / maxD, 1);
    const priceScore = spread === 0 ? 1 : 1 - (c.totalPaise - minP) / spread;
    const completion = c.completionRate ?? NEUTRAL_COMPLETION;
    const rating = (c.rating ?? NEUTRAL_RATING) / 5;
    const score =
      weights.distance * distance +
      weights.price * priceScore +
      weights.completion * completion +
      weights.rating * rating;
    return { ...c, score: Math.round(score * 10_000) / 10_000 };
  });
}

/** Stable ordering with deterministic tie-breaks (then distance, price, and the id). */
export function sortCandidates<T extends Rankable & { score: number; id: string }>(
  candidates: T[],
  sort: Sort,
): T[] {
  const byId = (a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const compare: Record<Sort, (a: T, b: T) => number> = {
    recommended: (a, b) =>
      b.score - a.score || a.distanceM - b.distanceM || a.totalPaise - b.totalPaise || byId(a, b),
    price: (a, b) => a.totalPaise - b.totalPaise || a.distanceM - b.distanceM || byId(a, b),
    distance: (a, b) => a.distanceM - b.distanceM || a.totalPaise - b.totalPaise || byId(a, b),
  };
  return [...candidates].sort(compare[sort]);
}
