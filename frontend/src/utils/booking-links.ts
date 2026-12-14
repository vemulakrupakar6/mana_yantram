import type { Slot } from "@/api/search.api";

/** Service detail links carry the search context so the calculator starts from it. */
export const detailHref = (
  id: string,
  f: { plotId: string; date: string; slot: Slot; areaAcres?: number },
) => {
  const params = new URLSearchParams({ plotId: f.plotId, date: f.date, slot: f.slot });
  if (f.areaAcres !== undefined) params.set("areaAcres", String(f.areaAcres));
  return `/farmer/search/${id}?${params}`;
};

/** The request page reads the calculator's inputs from the URL. */
export interface BookIntent {
  plotId: string;
  date: string;
  slot: Slot;
  paymentMode: string;
  areaAcres?: number;
  hours?: number;
  days?: number;
}
export function bookHref(id: string, f: BookIntent) {
  const params = new URLSearchParams({
    plotId: f.plotId,
    date: f.date,
    slot: f.slot,
    paymentMode: f.paymentMode,
  });
  for (const key of ["areaAcres", "hours", "days"] as const)
    if (f[key] !== undefined) params.set(key, String(f[key]));
  return `/farmer/book/${id}?${params}`;
}
