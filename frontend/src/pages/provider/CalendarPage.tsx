import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight, Lock } from "lucide-react";
import {
  schedulingApi,
  type CalendarAssignment,
  type CalendarBlock,
  type ProviderCalendar,
} from "@/api/scheduling.api";
import { BookingStatusBadge } from "@/components/bookings/BookingParts";
import { EmptyState, ErrorState, FullPageLoader, PageHeader } from "@/components/common/shared";
import { FormField, SelectField } from "@/components/forms/fields";
import { Button } from "@/components/ui/button";
import { errorKey } from "@/features/auth/errors";
import { useLocalizedName } from "@/hooks/useLocalizedName";
import { addDaysKey, dateKeyLabel, istTime, istToday } from "@/utils/ist";

const isDateKey = (v: string | null): v is string => Boolean(v && /^\d{4}-\d{2}-\d{2}$/.test(v));
/** Monday of the IST week containing the date key. */
export const weekStart = (key: string) =>
  addDaysKey(key, -((new Date(key + "T00:00:00Z").getUTCDay() + 6) % 7));
const dayOf = (iso: string) => istToday(new Date(iso));

type Entry =
  | { kind: "job"; unitId: string; startsAt: string; item: CalendarAssignment }
  | { kind: "block"; unitId: string; startsAt: string; item: CalendarBlock };

/** Every entry of the week, keyed by IST day (a block spanning days appears on each of them). */
function byDay(data: ProviderCalendar, days: string[]) {
  const map = new Map<string, Entry[]>(days.map((d) => [d, []]));
  for (const a of data.assignments)
    map
      .get(dayOf(a.startsAt))
      ?.push({ kind: "job", unitId: a.unitId, startsAt: a.startsAt, item: a });
  const istMidnight = (key: string) => Date.parse(key + "T00:00:00+05:30");
  for (const b of data.blocks)
    for (const d of days)
      if (
        Date.parse(b.startsAt) < istMidnight(addDaysKey(d, 1)) &&
        Date.parse(b.endsAt) > istMidnight(d)
      )
        map.get(d)!.push({ kind: "block", unitId: b.unitId, startsAt: b.startsAt, item: b });
  for (const list of map.values()) list.sort((x, y) => x.startsAt.localeCompare(y.startsAt));
  return map;
}

/**
 * FR-SCH-02: the provider's week: reserved work and blocked periods per unit, as a grid or as a
 * day list (easier on a phone), with a unit filter. Each job links to its booking.
 */
export function CalendarPage() {
  const { t, i18n } = useTranslation();
  const name = useLocalizedName();
  const [params, setParams] = useSearchParams();
  const [view, setView] = useState<"week" | "list">("week");
  const from = weekStart(isDateKey(params.get("week")) ? params.get("week")! : istToday());
  const to = addDaysKey(from, 6);
  const unitId = params.get("unit") ?? "";
  const days = Array.from({ length: 7 }, (_, i) => addDaysKey(from, i));
  const set = (next: { week?: string; unit?: string }) => {
    const p = new URLSearchParams(params);
    if (next.week !== undefined) p.set("week", next.week);
    if (next.unit !== undefined) {
      if (next.unit) p.set("unit", next.unit);
      else p.delete("unit");
    }
    setParams(p, { replace: true });
  };
  const all = useQuery({
    queryKey: ["provider-calendar", from, to],
    queryFn: ({ signal }) => schedulingApi.calendar({ from, to }, signal),
  });
  const data = all.data && {
    ...all.data,
    units: unitId ? all.data.units.filter((u) => u.id === unitId) : all.data.units,
    assignments: unitId
      ? all.data.assignments.filter((a) => a.unitId === unitId)
      : all.data.assignments,
    blocks: unitId ? all.data.blocks.filter((b) => b.unitId === unitId) : all.data.blocks,
  };
  const label = (d: string) => dateKeyLabel(d, i18n.language);
  const time = (iso: string) => istTime(iso, i18n.language);
  const unitLabel = (id: string) => data?.units.find((u) => u.id === id)?.unitLabel ?? "";

  const entry = (e: Entry, withUnit: boolean) =>
    e.kind === "job" ? (
      <li key={"j" + e.item.id} className="cal-entry cal-job">
        <Link to={`/provider/bookings/${e.item.booking.id}`}>
          <span className="cal-time">
            {time(e.item.startsAt)}–{time(e.item.endsAt)}
          </span>
          <strong>{name(e.item.booking.operation)}</strong>
          <span>
            {name(e.item.booking.village)} · {e.item.booking.farmerName}
          </span>
          <span className="muted">
            {withUnit ? unitLabel(e.unitId) + " · " : ""}
            {e.item.operator
              ? e.item.operator.fullName
              : e.item.selfOperated
                ? t("bkCrewSelfMine")
                : t("bkCrewPending")}
          </span>
        </Link>
        <BookingStatusBadge status={e.item.booking.status} />
      </li>
    ) : (
      <li key={"b" + e.item.id} className="cal-entry cal-block">
        <Lock aria-hidden="true" size={14} />
        <span>
          {t("calBlocked")}
          {withUnit ? " · " + unitLabel(e.unitId) : ""}
        </span>
        <span className="muted">
          {time(e.item.startsAt)}–{time(e.item.endsAt)} · {e.item.reason}
        </span>
      </li>
    );

  return (
    <div className="dashboard-content">
      <PageHeader title={t("calTitle")} description={t("calIntro")} />
      <section className="panel dashboard-section cal-toolbar" aria-label={t("calTitle")}>
        <div className="cal-nav">
          <Button
            variant="outline"
            onClick={() => set({ week: addDaysKey(from, -7) })}
            aria-label={t("calPrevWeek")}
          >
            <ChevronLeft aria-hidden="true" size={17} />
          </Button>
          <strong aria-live="polite">
            {label(from)} – {label(to)}
          </strong>
          <Button
            variant="outline"
            onClick={() => set({ week: addDaysKey(from, 7) })}
            aria-label={t("calNextWeek")}
          >
            <ChevronRight aria-hidden="true" size={17} />
          </Button>
          <Button variant="ghost" onClick={() => set({ week: istToday() })}>
            {t("calThisWeek")}
          </Button>
        </div>
        <FormField id="cal-unit" label={t("calUnit")}>
          <SelectField id="cal-unit" value={unitId} onChange={(e) => set({ unit: e.target.value })}>
            <option value="">{t("calAllUnits")}</option>
            {all.data?.units.map((u) => (
              <option key={u.id} value={u.id}>
                {u.equipment.make} {u.equipment.model} · {u.unitLabel}
              </option>
            ))}
          </SelectField>
        </FormField>
        <div className="segmented" role="group" aria-label={t("calView")}>
          {(["week", "list"] as const).map((v) => (
            <Button
              key={v}
              variant={view === v ? "default" : "outline"}
              aria-pressed={view === v}
              onClick={() => setView(v)}
            >
              {t(v === "week" ? "calWeek" : "calList")}
            </Button>
          ))}
        </div>
      </section>

      <section className="panel dashboard-section">
        {all.isPending ? (
          <FullPageLoader />
        ) : all.isError ? (
          <ErrorState title={t(errorKey(all.error))} retry={() => void all.refetch()} />
        ) : !data || data.units.length === 0 ? (
          <EmptyState title={t("calNoUnits")} />
        ) : view === "week" ? (
          <div className="cal-scroll">
            <table className="cal-grid">
              <caption className="sr-only">
                {t("calTitle")}: {label(from)} – {label(to)}
              </caption>
              <thead>
                <tr>
                  <th scope="col">{t("calUnit")}</th>
                  {days.map((d) => (
                    <th key={d} scope="col" className={d === istToday() ? "cal-today" : undefined}>
                      {label(d)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.units.map((u) => {
                  const map = byDay(
                    {
                      ...data,
                      assignments: data.assignments.filter((a) => a.unitId === u.id),
                      blocks: data.blocks.filter((b) => b.unitId === u.id),
                    },
                    days,
                  );
                  return (
                    <tr key={u.id}>
                      <th scope="row">
                        {u.unitLabel}
                        <span className="muted">
                          {u.equipment.make} {u.equipment.model}
                        </span>
                      </th>
                      {days.map((d) => (
                        <td key={d}>
                          {map.get(d)!.length > 0 && (
                            <ul className="cal-entries">
                              {map.get(d)!.map((e) => entry(e, false))}
                            </ul>
                          )}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          (() => {
            const map = byDay(data, days);
            const busy = days.filter((d) => map.get(d)!.length > 0);
            if (busy.length === 0) return <EmptyState title={t("calNothing")} />;
            return (
              <div className="cal-days">
                {busy.map((d) => (
                  <section key={d} aria-labelledby={"cal-" + d}>
                    <h3 id={"cal-" + d}>{label(d)}</h3>
                    <ul className="cal-entries">{map.get(d)!.map((e) => entry(e, true))}</ul>
                  </section>
                ))}
              </div>
            );
          })()
        )}
      </section>
    </div>
  );
}
