import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowLeft } from "lucide-react";
import axios from "axios";
import {
  adminBookingsApi,
  type AdminBookingItem,
  type AdminBookingQuery,
  type BookingStatus,
} from "@/api/bookings.api";
import {
  BookingFacts,
  BookingPayments,
  BookingPrice,
  BookingStatusBadge,
  BookingTimeline,
} from "@/components/bookings/BookingParts";
import { FinalBill } from "@/components/bookings/Completion";
import { CrewFact } from "@/components/bookings/Scheduling";
import { DataTable, Pagination, type Column } from "@/components/common/DataTable";
import { ErrorState, FullPageLoader, PageHeader, StatusBadge } from "@/components/common/shared";
import { FormField, SelectField } from "@/components/forms/fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorKey } from "@/features/auth/errors";
import { useLocalizedName } from "@/hooks/useLocalizedName";
import { dateKeyLabel } from "@/utils/ist";
import { formatInr } from "@/utils/money";

/**
 * The officer's read-only booking monitor (P5): bookings in their jurisdiction, as the server
 * scopes them. No actions; disputes are visible here for follow-up outside the system.
 */
const statuses: BookingStatus[] = [
  "REQUESTED",
  "AWAITING_ADVANCE",
  "CONFIRMED",
  "SCHEDULED",
  "IN_PROGRESS",
  "WORK_SUBMITTED",
  "COMPLETED",
  "CLOSED",
  "DISPUTED",
  "REJECTED",
  "EXPIRED",
  "CANCELLED",
];
const notFound = (error: unknown) => axios.isAxiosError(error) && error.response?.status === 404;

export function AdminBookingsPage() {
  const { t, i18n } = useTranslation();
  const name = useLocalizedName();
  const [filters, setFilters] = useState<AdminBookingQuery>({});
  const [page, setPage] = useState(1);
  const query = useQuery({
    queryKey: ["admin-bookings", filters, page],
    queryFn: ({ signal }) => adminBookingsApi.list({ ...filters, page }, signal),
    placeholderData: keepPreviousData,
  });
  const columns: Column<AdminBookingItem>[] = [
    {
      key: "no",
      header: "bkNumber",
      render: (b) => (
        <Link className="text-link" to={"/admin/bookings/" + b.id}>
          {b.bookingNo}
        </Link>
      ),
    },
    { key: "work", header: "bkWork", render: (b) => name(b.operation) },
    {
      key: "when",
      header: "bkWhen",
      render: (b) => dateKeyLabel(b.date, i18n.language) + " · " + t("slot_" + b.slot),
    },
    {
      key: "place",
      header: "bkPlace",
      render: (b) => name(b.village) + ", " + name(b.district),
    },
    {
      key: "who",
      header: "adminBkParties",
      render: (b) => (b.farmer?.name ?? "") + " → " + (b.provider?.name ?? ""),
    },
    { key: "total", header: "priceTotal", render: (b) => formatInr(b.totalPaise, i18n.language) },
    {
      key: "status",
      header: "bkStatusLabel",
      render: (b) => (
        <span className="badge-row">
          <BookingStatusBadge status={b.status} />
          {b.disputed && <StatusBadge tone="danger">{t("adminBkDisputed")}</StatusBadge>}
        </span>
      ),
    },
  ];
  return (
    <div className="dashboard-content">
      <PageHeader title={t("bookings")} description={t("adminBkIntro")} />
      <section className="panel dashboard-section">
        <form
          className="filter-row"
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            const value = (k: string) => String(data.get(k) ?? "").trim() || undefined;
            setPage(1);
            setFilters({
              status: value("status") as BookingStatus | undefined,
              from: value("from"),
              to: value("to"),
              bookingNo: value("bookingNo"),
            });
          }}
        >
          <FormField id="abk-no" label={t("bkNumber")}>
            <Input id="abk-no" name="bookingNo" defaultValue={filters.bookingNo} />
          </FormField>
          <FormField id="abk-status" label={t("bkStatusLabel")}>
            <SelectField id="abk-status" name="status" defaultValue={filters.status ?? ""}>
              <option value="">{t("all")}</option>
              {statuses.map((s) => (
                <option key={s} value={s}>
                  {t("bkStatus_" + s)}
                </option>
              ))}
            </SelectField>
          </FormField>
          <FormField id="abk-from" label={t("earnFrom")}>
            <Input id="abk-from" name="from" type="date" defaultValue={filters.from} />
          </FormField>
          <FormField id="abk-to" label={t("earnTo")}>
            <Input id="abk-to" name="to" type="date" defaultValue={filters.to} />
          </FormField>
          <Button type="submit" variant="outline">
            {t("applyFilters")}
          </Button>
        </form>
        {query.isPending ? (
          <FullPageLoader />
        ) : query.isError ? (
          <ErrorState title={t(errorKey(query.error))} retry={() => void query.refetch()} />
        ) : (
          <>
            <DataTable columns={columns} rows={query.data.items} empty={t("adminBkEmpty")} />
            <Pagination
              page={query.data.page}
              pageSize={query.data.pageSize}
              total={query.data.total}
              onChange={setPage}
            />
          </>
        )}
      </section>
    </div>
  );
}

export function AdminBookingDetailPage() {
  const { t } = useTranslation();
  const name = useLocalizedName();
  const { bookingId = "" } = useParams();
  const query = useQuery({
    queryKey: ["admin-booking", bookingId],
    queryFn: ({ signal }) => adminBookingsApi.get(bookingId, signal),
    retry: false,
  });
  if (query.isError)
    return (
      <div className="dashboard-content">
        <ErrorState
          title={t(notFound(query.error) ? "bkNotFound" : errorKey(query.error))}
          retry={notFound(query.error) ? undefined : () => void query.refetch()}
        />
        <Button asChild variant="outline">
          <Link to="/admin/bookings">{t("bookings")}</Link>
        </Button>
      </div>
    );
  if (!query.data) return <FullPageLoader />;
  const booking = query.data;
  return (
    <div className="dashboard-content">
      <Link to="/admin/bookings" className="back-link">
        <ArrowLeft aria-hidden="true" size={16} />
        {t("bookings")}
      </Link>
      <PageHeader
        title={name(booking.operation) + " · " + booking.provider.name}
        description={booking.bookingNo}
      >
        <BookingStatusBadge status={booking.status} />
      </PageHeader>
      {booking.disputeReason && (
        <p className="form-alert" role="status">
          <strong>{t("bkDisputeReason")}</strong> {booking.disputeReason}
        </p>
      )}
      <section className="panel dashboard-section" aria-labelledby="abk-facts">
        <h2 id="abk-facts">{t("bkDetails")}</h2>
        <BookingFacts
          booking={booking}
          extra={
            <>
              <div>
                <dt>{t("bkFarmer")}</dt>
                <dd>
                  {booking.farmer.name}
                  {booking.farmer.mobile && (
                    <>
                      {" · "}
                      <a href={"tel:+91" + booking.farmer.mobile}>{booking.farmer.mobile}</a>
                    </>
                  )}
                </dd>
              </div>
              <div>
                <dt>{t("serviceProvider")}</dt>
                <dd>
                  {booking.provider.name}
                  {booking.provider.mobile && (
                    <>
                      {" · "}
                      <a href={"tel:+91" + booking.provider.mobile}>{booking.provider.mobile}</a>
                    </>
                  )}
                </dd>
              </div>
              <div>
                <dt>{t("searchPlot")}</dt>
                <dd>{booking.plot.surveyNo}</dd>
              </div>
              <CrewFact booking={booking} side="FARMER" />
            </>
          }
        />
      </section>
      <FinalBill booking={booking} />
      <section className="panel dashboard-section" aria-labelledby="abk-price">
        <h2 id="abk-price">{t("priceBreakdown")}</h2>
        <BookingPrice booking={booking} />
      </section>
      <BookingPayments booking={booking} />
      <section className="panel dashboard-section" aria-labelledby="abk-history">
        <h2 id="abk-history">{t("bkHistory")}</h2>
        <BookingTimeline booking={booking} />
      </section>
    </div>
  );
}
