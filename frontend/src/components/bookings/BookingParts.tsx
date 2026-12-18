import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import type { Booking, BookingListItem, BookingStatus, Bucket } from "@/api/bookings.api";
import { StatusBadge } from "@/components/common/shared";
import { PriceBreakdown } from "@/components/search/PriceBreakdown";
import { useLocalizedName } from "@/hooks/useLocalizedName";
import { useTierSummary } from "@/hooks/useTierSummary";
import { formatInr } from "@/utils/money";
import { dateKeyLabel, istTime } from "@/utils/ist";

const tones: Record<
  BookingStatus,
  "neutral" | "warning" | "success" | "info" | "danger" | "orange"
> = {
  REQUESTED: "warning",
  AWAITING_ADVANCE: "orange",
  CONFIRMED: "info",
  SCHEDULED: "info",
  IN_PROGRESS: "info",
  WORK_SUBMITTED: "orange",
  COMPLETED: "success",
  CLOSED: "success",
  REJECTED: "danger",
  EXPIRED: "neutral",
  CANCELLED: "danger",
  DISPUTED: "danger",
};
export function BookingStatusBadge({ status }: { status: BookingStatus }) {
  const { t } = useTranslation();
  return <StatusBadge tone={tones[status]}>{t("bkStatus_" + status)}</StatusBadge>;
}

/** "Fri, 11 Dec 2026, 6:00 am" in IST. */
export function useIstDateTime() {
  const { i18n } = useTranslation();
  return (iso: string) =>
    new Intl.DateTimeFormat(i18n.language === "te" ? "te-IN" : "en-IN", {
      timeZone: "Asia/Kolkata",
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(iso));
}

/** The date(s) and times the machine is reserved for. */
export function ScheduleText({ booking }: { booking: Pick<Booking, "schedule" | "request"> }) {
  const { t, i18n } = useTranslation();
  if (booking.schedule.length === 0)
    return <>{dateKeyLabel(booking.request.date, i18n.language)}</>;
  return (
    <ul className="plain-list">
      {booking.schedule.map((w) => (
        <li key={w.startsAt}>
          {t("bkWindow", {
            date: dateKeyLabel(w.date, i18n.language),
            from: istTime(w.startsAt, i18n.language),
            to: istTime(w.endsAt, i18n.language),
          })}
        </li>
      ))}
    </ul>
  );
}

/** Facts common to both sides; `extra` rows are added by the caller (contacts, plot). */
export function BookingFacts({ booking, extra }: { booking: Booking; extra?: ReactNode }) {
  const { t } = useTranslation();
  const name = useLocalizedName();
  const r = booking.request;
  const qty =
    r.pricingBasis === "HOUR" && r.hours !== null
      ? t("bkQtyHours", { n: r.hours })
      : r.pricingBasis === "DAY" && r.days !== null
        ? t("bkQtyDays", { n: r.days })
        : null;
  return (
    <dl className="account-facts">
      <div>
        <dt>{t("bkWork")}</dt>
        <dd>
          {name(booking.operation)}
          {booking.crop ? " · " + name(booking.crop) : ""}
        </dd>
      </div>
      <div>
        <dt>{t("serviceEquipment")}</dt>
        <dd>
          {booking.equipment.make} {booking.equipment.model} · {name(booking.equipment.category)}
        </dd>
      </div>
      <div>
        <dt>{t("bkWhen")}</dt>
        <dd>
          <ScheduleText booking={booking} />
          <span className="muted">{t("slot_" + r.slot)}</span>
        </dd>
      </div>
      <div>
        <dt>{t("bkPlace")}</dt>
        <dd>
          {[booking.place.village, booking.place.mandal, booking.place.district]
            .map((p) => name(p))
            .join(", ")}
          {" · "}
          {t("kmAway", { km: booking.distanceKm })}
        </dd>
      </div>
      <div>
        <dt>{t("searchArea")}</dt>
        <dd>
          {t("bkAcres", { n: r.areaAcres })}
          {qty ? " · " + qty : ""}
        </dd>
      </div>
      <div>
        <dt>{t("bkChemical")}</dt>
        <dd>{t("bkChemical_" + r.chemicalBy)}</dd>
      </div>
      {r.instructions && (
        <div>
          <dt>{t("bkInstructions")}</dt>
          <dd className="pre-wrap">{r.instructions}</dd>
        </div>
      )}
      <div>
        <dt>{t("calcPayment")}</dt>
        <dd>{t("paymentMode_" + booking.paymentMode)}</dd>
      </div>
      {extra}
    </dl>
  );
}

/** The confirmed price when there is one, otherwise the estimate; and the cancellation terms. */
export function BookingPrice({ booking }: { booking: Booking }) {
  const { t } = useTranslation();
  const tierSummary = useTierSummary();
  const price = booking.price.confirmed ?? booking.price.estimate;
  return (
    <>
      <p className="muted">
        {booking.price.confirmed ? t("bkPriceConfirmed") : t("bkPriceEstimate")}
      </p>
      <PriceBreakdown
        price={price}
        basis={booking.price.quantity.basis}
        paymentMode={booking.paymentMode}
      />
      {booking.cancellationTerms && (
        <p className="muted">
          <strong>{t("cancellationTerms")}</strong> {tierSummary(booking.cancellationTerms.tiers)}
        </p>
      )}
    </>
  );
}

/** What happens next, in words, with the relevant deadline. */
export function NextStep({ booking, side }: { booking: Booking; side: "FARMER" | "PROVIDER" }) {
  const { t } = useTranslation();
  const at = useIstDateTime();
  const name = useLocalizedName();
  const s = booking.status;
  let text: string | null = null;
  if (s === "REQUESTED")
    text = t(side === "FARMER" ? "bkNext_REQUESTED_farmer" : "bkNext_REQUESTED_provider", {
      time: at(booking.deadlines.acceptBy),
    });
  else if (s === "AWAITING_ADVANCE" && booking.deadlines.payBy)
    text = t(
      side === "FARMER" ? "bkNext_AWAITING_ADVANCE_farmer" : "bkNext_AWAITING_ADVANCE_provider",
      { time: at(booking.deadlines.payBy) },
    );
  else if (s === "CONFIRMED")
    text = t(side === "PROVIDER" ? "bkNext_CONFIRMED_provider" : "bkNext_CONFIRMED");
  else if (s === "SCHEDULED") text = t("bkNext_SCHEDULED");
  else if (s === "IN_PROGRESS") text = t("bkNext_IN_PROGRESS");
  else if (s === "WORK_SUBMITTED")
    text = t(side === "FARMER" ? "bkNext_WORK_SUBMITTED_farmer" : "bkNext_WORK_SUBMITTED_provider");
  else if (s === "COMPLETED") {
    const who = side === "FARMER" ? "farmer" : "provider";
    const ps = booking.paymentStatus;
    if (ps === "BALANCE_DUE" || ps === "CASH_RECORDED") text = t(`bkNext_${ps}_${who}`);
    else if (ps === "REFUND_PENDING") text = t("bkNext_COMPLETED_REFUND");
  } else if (s === "CLOSED") text = t("bkNext_CLOSED");
  else if (s === "DISPUTED") text = t("bkNext_DISPUTED");
  else if (s === "REJECTED" && booking.rejection)
    text = t("bkNext_REJECTED", { reason: name(booking.rejection.reason) });
  else if (s === "EXPIRED") text = t("bkNext_EXPIRED");
  else if (s === "CANCELLED" && booking.cancellation)
    text = t("bkNext_CANCELLED", { by: t("bkActor_" + booking.cancellation.byRole) });
  if (!text) return null;
  return (
    <p className="booking-next" role="status">
      {text}
    </p>
  );
}

/** Money received online and refunds, with their state. Nothing shown when there is none. */
export function BookingPayments({ booking }: { booking: Booking }) {
  const { t, i18n } = useTranslation();
  const at = useIstDateTime();
  const inr = (paise: number) => formatInr(paise, i18n.language);
  const { transactions, refunds } = booking.payments;
  if (transactions.length === 0 && refunds.length === 0) return null;
  return (
    <section className="panel dashboard-section" aria-labelledby="bk-payments">
      <h2 id="bk-payments">{t("bkPayments")}</h2>
      <ul className="plain-list payment-list">
        {transactions.map((p) => (
          <li key={p.id}>
            <strong>{inr(p.amountPaise)}</strong> · {t("bkPaid_" + p.purpose)}
            {p.method ? " · " + t("payMethod_" + p.method, { defaultValue: p.method }) : ""}
            <span className="muted">
              {" "}
              · <time dateTime={p.capturedAt}>{at(p.capturedAt)}</time>
            </span>
          </li>
        ))}
        {refunds.map((r) => (
          <li key={r.id}>
            <strong>{inr(r.amountPaise)}</strong> · {t("bkRefundReason_" + r.reason)} ·{" "}
            <span className={"refund-" + r.status.toLowerCase()}>
              {t("bkRefundStatus_" + r.status)}
            </span>
            <span className="muted">
              {" "}
              ·{" "}
              <time dateTime={r.processedAt ?? r.createdAt}>
                {at(r.processedAt ?? r.createdAt)}
              </time>
            </span>
          </li>
        ))}
      </ul>
      {refunds.some((r) => r.status === "PENDING") && (
        <p className="field-hint">{t("bkRefundTiming")}</p>
      )}
    </section>
  );
}

/** The booking's history, oldest first. */
export function BookingTimeline({ booking }: { booking: Booking }) {
  const { t } = useTranslation();
  const at = useIstDateTime();
  return (
    <ol className="booking-timeline">
      {booking.timeline.map((e, i) => (
        <li key={i}>
          <strong>{t("bkEvent_" + e.action, { defaultValue: e.action })}</strong>
          <span className="muted">
            {t("bkActor_" + e.actorRole)} · <time dateTime={e.createdAt}>{at(e.createdAt)}</time>
          </span>
          {e.reason && <span className="pre-wrap">{e.reason}</span>}
        </li>
      ))}
    </ol>
  );
}

/** One row in a booking list (farmer or provider), as a card. */
export function BookingCard({ item, href }: { item: BookingListItem; href: string }) {
  const { t, i18n } = useTranslation();
  const name = useLocalizedName();
  const who = item.provider?.name ?? item.farmer?.name ?? "";
  return (
    <li className="booking-card">
      <Link to={href} className="booking-card-link">
        <span className="booking-card-head">
          <strong>{name(item.operation)}</strong>
          <BookingStatusBadge status={item.status} />
        </span>
        <span>
          {who} · {name(item.village)}
        </span>
        <span className="muted">
          {dateKeyLabel(item.date, i18n.language)} · {t("slot_" + item.slot)} ·{" "}
          {formatInr(item.totalPaise, i18n.language)}
        </span>
        <span className="muted">{item.bookingNo}</span>
      </Link>
    </li>
  );
}

/** Bucket tabs above a booking list. */
export function BucketTabs({
  buckets,
  value,
  label,
  onChange,
}: {
  buckets: Bucket[];
  value: Bucket;
  label: string;
  onChange: (bucket: Bucket) => void;
}) {
  const { t } = useTranslation();
  return (
    <div role="tablist" className="tab-list" aria-label={label}>
      {buckets.map((b) => (
        <button
          key={b}
          role="tab"
          type="button"
          aria-selected={value === b}
          className={"tab" + (value === b ? " active" : "")}
          onClick={() => onChange(b)}
        >
          {t("bkBucket_" + b)}
        </button>
      ))}
    </div>
  );
}
