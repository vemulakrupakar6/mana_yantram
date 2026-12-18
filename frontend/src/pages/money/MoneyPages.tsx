import { useState, type FormEvent } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import type { LucideIcon } from "lucide-react";
import { Banknote, CreditCard, HandCoins, ReceiptIndianRupee, RotateCcw } from "lucide-react";
import { paymentsApi, type EarningsJob, type HistoryEntry } from "@/api/payments.api";
import { BookingStatusBadge, useIstDateTime } from "@/components/bookings/BookingParts";
import { DataTable, Pagination, type Column } from "@/components/common/DataTable";
import { ErrorState, FullPageLoader, PageHeader } from "@/components/common/shared";
import { FormField } from "@/components/forms/fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorKey } from "@/features/auth/errors";
import { useLocalizedName } from "@/hooks/useLocalizedName";
import { addDaysKey, dateKeyLabel, istToday } from "@/utils/ist";
import { formatInr } from "@/utils/money";

/** Read-only money pages (P5): figures are the server's; nothing here changes state. */

function Totals({ items }: { items: [string, number, LucideIcon][] }) {
  const { t, i18n } = useTranslation();
  return (
    <dl className="metrics-grid">
      {items.map(([label, paise, Icon]) => (
        <div className="metric-card" key={label}>
          <span className="icon-tile">
            <Icon size={22} aria-hidden="true" />
          </span>
          <div>
            <dd>{formatInr(paise, i18n.language)}</dd>
            <dt>{t(label)}</dt>
          </div>
        </div>
      ))}
    </dl>
  );
}

/* ------------------------------ farmer: payments ------------------------------ */

const entryLabel = (e: HistoryEntry) =>
  e.kind === "PAYMENT"
    ? "bkPaid_" + (e.detail ?? "ADVANCE")
    : e.kind === "REFUND"
      ? "bkRefundReason_" + e.detail
      : "payHistoryCash";
const entryState = (e: HistoryEntry) =>
  e.kind === "REFUND"
    ? "bkRefundStatus_" + e.state
    : e.kind === "CASH"
      ? "payHistoryCash_" + e.state
      : "payHistoryReceived";

/** Everything the farmer paid online, got back, or paid in cash, newest first. */
export function FarmerPaymentsPage() {
  const { t, i18n } = useTranslation();
  const at = useIstDateTime();
  const name = useLocalizedName();
  const [page, setPage] = useState(1);
  const query = useQuery({
    queryKey: ["payment-history", page],
    queryFn: ({ signal }) => paymentsApi.history(page, signal),
    placeholderData: keepPreviousData,
  });
  const columns: Column<HistoryEntry>[] = [
    {
      key: "at",
      header: "payHistoryWhen",
      render: (e) => <time dateTime={e.at}>{at(e.at)}</time>,
    },
    {
      key: "booking",
      header: "payHistoryBooking",
      render: (e) => (
        <Link className="text-link" to={"/farmer/bookings/" + e.booking.id}>
          {name(e.operation)} · {e.booking.bookingNo}
        </Link>
      ),
    },
    {
      key: "what",
      header: "payHistoryWhat",
      render: (e) =>
        t(entryLabel(e)) +
        (e.method ? " · " + t("payMethod_" + e.method, { defaultValue: e.method }) : ""),
    },
    {
      key: "amount",
      header: "payHistoryAmount",
      render: (e) => (
        <span className={e.kind === "REFUND" ? "amount-in" : undefined}>
          {(e.kind === "REFUND" ? "+ " : "") + formatInr(e.amountPaise, i18n.language)}
        </span>
      ),
    },
    { key: "state", header: "bkStatusLabel", render: (e) => t(entryState(e)) },
  ];
  return (
    <div className="dashboard-content">
      <PageHeader title={t("payments")} description={t("payHistoryIntro")} />
      {query.isPending ? (
        <FullPageLoader />
      ) : query.isError ? (
        <ErrorState title={t(errorKey(query.error))} retry={() => void query.refetch()} />
      ) : (
        <>
          <Totals
            items={[
              ["payHistoryPaidOnline", query.data.totals.paidOnlinePaise, CreditCard],
              ["payHistoryCashTotal", query.data.totals.cashPaise, Banknote],
              ["payHistoryRefunded", query.data.totals.refundedPaise, RotateCcw],
              ["payHistoryRefundPending", query.data.totals.refundPendingPaise, RotateCcw],
            ]}
          />
          <section className="panel dashboard-section">
            <DataTable columns={columns} rows={query.data.items} empty={t("payHistoryEmpty")} />
            {query.data.total > query.data.pageSize && (
              <Pagination
                page={query.data.page}
                pageSize={query.data.pageSize}
                total={query.data.total}
                onChange={setPage}
              />
            )}
          </section>
        </>
      )}
    </div>
  );
}

/* ----------------------------- provider: earnings ----------------------------- */

const MAX_DAYS = 366;
const monthStart = (key: string) => key.slice(0, 8) + "01";
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86_400_000);

/** Per completed job in a date range: what was billed, the platform fee, net and how it was paid. */
export function ProviderEarningsPage() {
  const { t, i18n } = useTranslation();
  const name = useLocalizedName();
  const today = istToday();
  const [range, setRange] = useState({ from: monthStart(today), to: today });
  const [draft, setDraft] = useState(range);
  const [page, setPage] = useState(1);
  const tooLong = daysBetween(draft.from, draft.to) >= MAX_DAYS;
  const backwards = draft.to < draft.from;
  const query = useQuery({
    queryKey: ["provider-earnings", range, page],
    queryFn: ({ signal }) => paymentsApi.earnings({ ...range, page }, signal),
    placeholderData: keepPreviousData,
  });
  const inr = (paise: number) => formatInr(paise, i18n.language);
  const apply = (event: FormEvent) => {
    event.preventDefault();
    if (tooLong || backwards || !draft.from || !draft.to) return;
    setPage(1);
    setRange(draft);
  };
  const columns: Column<EarningsJob>[] = [
    {
      key: "job",
      header: "earnJob",
      render: (j) => (
        <Link className="text-link" to={"/provider/bookings/" + j.id}>
          {name(j.operation)} · {j.bookingNo}
        </Link>
      ),
    },
    {
      key: "when",
      header: "earnDate",
      render: (j) => dateKeyLabel(j.date, i18n.language),
    },
    { key: "farmer", header: "bkFarmer", render: (j) => j.farmer.name + " · " + name(j.village) },
    { key: "billed", header: "earnBilled", render: (j) => inr(j.billedPaise) },
    { key: "fee", header: "earnFee", render: (j) => inr(j.platformFeePaise) },
    { key: "net", header: "earnNet", render: (j) => <strong>{inr(j.netPaise)}</strong> },
    {
      key: "paid",
      header: "earnHowPaid",
      render: (j) =>
        [
          j.onlinePaise > 0 ? t("earnOnline", { amount: inr(j.onlinePaise) }) : null,
          j.cashPaise > 0 ? t("earnCash", { amount: inr(j.cashPaise) }) : null,
          j.outstandingPaise > 0 ? t("earnOutstanding", { amount: inr(j.outstandingPaise) }) : null,
        ]
          .filter(Boolean)
          .join(" · ") || "—",
    },
    {
      key: "status",
      header: "bkStatusLabel",
      render: (j) => <BookingStatusBadge status={j.status} />,
    },
  ];
  return (
    <div className="dashboard-content">
      <PageHeader title={t("earnings")} description={t("earnIntro")} />
      <section className="panel dashboard-section">
        <form className="filter-row" onSubmit={apply} noValidate>
          <FormField id="earn-from" label={t("earnFrom")}>
            <Input
              id="earn-from"
              type="date"
              value={draft.from}
              max={today}
              onChange={(event) => setDraft({ ...draft, from: event.target.value })}
            />
          </FormField>
          <FormField
            id="earn-to"
            label={t("earnTo")}
            error={
              backwards
                ? t("earnBackwards")
                : tooLong
                  ? t("earnTooLong", { max: MAX_DAYS })
                  : undefined
            }
          >
            <Input
              id="earn-to"
              type="date"
              value={draft.to}
              onChange={(event) => setDraft({ ...draft, to: event.target.value })}
            />
          </FormField>
          <Button type="submit" variant="outline" disabled={tooLong || backwards}>
            {t("applyFilters")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              const last = { from: addDaysKey(today, -29), to: today };
              setDraft(last);
              setPage(1);
              setRange(last);
            }}
          >
            {t("earnLast30")}
          </Button>
        </form>
      </section>
      {query.isPending ? (
        <FullPageLoader />
      ) : query.isError ? (
        <ErrorState title={t(errorKey(query.error))} retry={() => void query.refetch()} />
      ) : (
        <>
          <Totals
            items={[
              ["earnBilled", query.data.totals.billedPaise, ReceiptIndianRupee],
              ["earnFee", query.data.totals.platformFeePaise, HandCoins],
              ["earnNet", query.data.totals.netPaise, HandCoins],
              ["earnOutstandingTotal", query.data.totals.outstandingPaise, Banknote],
            ]}
          />
          <section className="panel dashboard-section">
            <h2>{t("earnJobs", { count: query.data.totals.jobs })}</h2>
            {query.data.truncated && (
              <p className="form-alert" role="status">
                {t("earnTruncated")}
              </p>
            )}
            <DataTable columns={columns} rows={query.data.items} empty={t("earnEmpty")} />
            {query.data.total > query.data.pageSize && (
              <Pagination
                page={query.data.page}
                pageSize={query.data.pageSize}
                total={query.data.total}
                onChange={setPage}
              />
            )}
          </section>
        </>
      )}
    </div>
  );
}
