import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Navigation } from "lucide-react";
import axios from "axios";
import { schedulingApi, type JobBucket, type OperatorJob } from "@/api/scheduling.api";
import { BookingStatusBadge, useIstDateTime } from "@/components/bookings/BookingParts";
import { JobPhotos, StartJobButton, SubmitWorkDialog } from "@/components/bookings/Completion";
import { Pagination } from "@/components/common/DataTable";
import { EmptyState, ErrorState, FullPageLoader, PageHeader } from "@/components/common/shared";
import { Button } from "@/components/ui/button";
import { errorKey } from "@/features/auth/errors";
import { useLocalizedName } from "@/hooks/useLocalizedName";
import { dateKeyLabel, istTime } from "@/utils/ist";

const buckets: JobBucket[] = ["upcoming", "past"];
const notFound = (error: unknown) => axios.isAxiosError(error) && error.response?.status === 404;

/** FR-SCH-03: the jobs an operator is assigned to (upcoming) and the ones that ended (past). */
export function OperatorJobsPage() {
  const { t, i18n } = useTranslation();
  const name = useLocalizedName();
  const [params, setParams] = useSearchParams();
  const bucket = (buckets as string[]).includes(params.get("bucket") ?? "")
    ? (params.get("bucket") as JobBucket)
    : "upcoming";
  const page = Math.max(1, Number(params.get("page")) || 1);
  const jobs = useQuery({
    queryKey: ["operator-jobs", bucket, page],
    queryFn: ({ signal }) => schedulingApi.operatorJobs({ bucket, page }, signal),
  });
  return (
    <div className="dashboard-content">
      <PageHeader title={t("jobsTitle")} description={t("jobsIntro")} />
      <div role="tablist" className="tab-list" aria-label={t("jobsTitle")}>
        {buckets.map((b) => (
          <button
            key={b}
            type="button"
            role="tab"
            aria-selected={b === bucket}
            className={"tab" + (b === bucket ? " active" : "")}
            onClick={() => setParams({ bucket: b }, { replace: true })}
          >
            {t("jobs_" + b)}
          </button>
        ))}
      </div>
      <section className="panel dashboard-section">
        {jobs.isPending ? (
          <FullPageLoader />
        ) : jobs.isError ? (
          <ErrorState title={t(errorKey(jobs.error))} retry={() => void jobs.refetch()} />
        ) : jobs.data.items.length === 0 ? (
          <EmptyState title={t("jobsNone_" + bucket)} />
        ) : (
          <>
            <ul className="booking-list">
              {jobs.data.items.map((job) => (
                <li key={job.id} className="booking-card">
                  <Link to={`/operator/jobs/${job.id}`} className="booking-card-link">
                    <span className="booking-card-head">
                      <strong>{name(job.operation)}</strong>
                      <BookingStatusBadge status={job.status} />
                    </span>
                    <span>
                      {dateKeyLabel(job.date, i18n.language)} ·{" "}
                      {istTime(job.slotStartsAt, i18n.language)}–
                      {istTime(job.slotEndsAt, i18n.language)}
                    </span>
                    <span className="muted">
                      {name(job.village)}, {name(job.mandal)} · {job.farmer.name} ·{" "}
                      {job.equipment.make} {job.equipment.model}
                    </span>
                    <span className="muted">{job.bookingNo}</span>
                  </Link>
                </li>
              ))}
            </ul>
            <Pagination
              page={jobs.data.page}
              pageSize={jobs.data.pageSize}
              total={jobs.data.total}
              onChange={(next) => setParams({ bucket, page: String(next) }, { replace: true })}
            />
          </>
        )}
      </section>
    </div>
  );
}

export function OperatorJobDetailPage() {
  const { t } = useTranslation();
  const { jobId = "" } = useParams();
  const job = useQuery({
    queryKey: ["operator-job", jobId],
    queryFn: ({ signal }) => schedulingApi.operatorJob(jobId, signal),
    retry: false,
  });
  if (job.isError)
    return (
      <div className="dashboard-content">
        <ErrorState
          title={t(notFound(job.error) ? "jobNotFound" : errorKey(job.error))}
          retry={notFound(job.error) ? undefined : () => void job.refetch()}
        />
        <Button asChild variant="outline">
          <Link to="/operator/jobs">{t("jobsTitle")}</Link>
        </Button>
      </div>
    );
  if (!job.data) return <FullPageLoader />;
  return <JobDetail job={job.data} />;
}

function JobDetail({ job }: { job: OperatorJob }) {
  const { t, i18n } = useTranslation();
  const name = useLocalizedName();
  const at = useIstDateTime();
  const queryClient = useQueryClient();
  const can = (action: string) => job.allowedActions.includes(action);
  const update = (next: OperatorJob) => {
    queryClient.setQueryData(["operator-job", job.id], next);
    void queryClient.invalidateQueries({ queryKey: ["operator-jobs"] });
  };
  const c = job.completion;
  const actualKey = { ACRE: "bkAcres", HOUR: "bkQtyHours", DAY: "bkQtyDays" } as const;
  const w = job.work;
  const qty =
    w.pricingBasis === "HOUR" && w.hours !== null
      ? t("bkQtyHours", { n: w.hours })
      : w.pricingBasis === "DAY" && w.days !== null
        ? t("bkQtyDays", { n: w.days })
        : null;
  return (
    <div className="dashboard-content">
      <Link to="/operator/jobs" className="back-link">
        <ArrowLeft aria-hidden="true" size={16} />
        {t("jobsTitle")}
      </Link>
      <PageHeader
        title={name(job.operation) + " · " + name(job.place.village)}
        description={job.bookingNo}
      >
        <BookingStatusBadge status={job.status} />
      </PageHeader>
      {(job.plot.location || job.allowedActions.length > 0) && (
        <div className="booking-actions">
          {can("start") && (
            <StartJobButton
              run={(otp, key) => schedulingApi.startJob(job.id, otp, key)}
              onDone={update}
            />
          )}
          {can("submitWork") && (
            <SubmitWorkDialog
              limits={c.limits}
              proof={c.proof}
              run={(input, key) => schedulingApi.submitWork(job.id, input, key)}
              onDone={update}
            />
          )}
          {job.plot.location && (
            <Button asChild variant={job.allowedActions.length > 0 ? "outline" : "default"}>
              <a href={job.plot.location.directionsUrl} target="_blank" rel="noreferrer">
                <Navigation aria-hidden="true" size={17} />
                {t("bkDirections")}
              </a>
            </Button>
          )}
        </div>
      )}
      {job.status === "SCHEDULED" && !can("start") && (
        <p className="booking-next" role="status">
          {t("bkStartsOn", { time: at(c.startableFrom) })}
        </p>
      )}
      <section className="panel dashboard-section" aria-labelledby="job-facts">
        <h2 id="job-facts">{t("bkDetails")}</h2>
        <dl className="account-facts">
          <div>
            <dt>{t("bkWhen")}</dt>
            <dd>
              {job.windows.length > 0 ? (
                <ul className="plain-list">
                  {job.windows.map((win) => (
                    <li key={win.startsAt}>
                      {t("bkWindow", {
                        date: dateKeyLabel(
                          new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(
                            new Date(win.startsAt),
                          ),
                          i18n.language,
                        ),
                        from: istTime(win.startsAt, i18n.language),
                        to: istTime(win.endsAt, i18n.language),
                      })}
                    </li>
                  ))}
                </ul>
              ) : (
                dateKeyLabel(job.date, i18n.language)
              )}
              <span className="muted">{t("slot_" + job.slot)}</span>
            </dd>
          </div>
          <div>
            <dt>{t("bkWork")}</dt>
            <dd>
              {name(job.operation)}
              {job.crop ? " · " + name(job.crop) : ""}
            </dd>
          </div>
          <div>
            <dt>{t("serviceEquipment")}</dt>
            <dd>
              {job.equipment.make} {job.equipment.model} · {name(job.equipment.category)}
              {job.unit ? " · " + job.unit.unitLabel : ""}
            </dd>
          </div>
          <div>
            <dt>{t("bkPlace")}</dt>
            <dd>
              {[job.place.village, job.place.mandal, job.place.district]
                .map((p) => name(p))
                .join(", ")}
              {" · "}
              {t("searchPlot")} {job.plot.surveyNo}
            </dd>
          </div>
          <div>
            <dt>{t("searchArea")}</dt>
            <dd>
              {t("bkAcres", { n: w.areaAcres })}
              {qty ? " · " + qty : ""}
            </dd>
          </div>
          <div>
            <dt>{t("bkChemical")}</dt>
            <dd>{t("bkChemical_" + w.chemicalBy)}</dd>
          </div>
          {w.instructions && (
            <div>
              <dt>{t("bkInstructions")}</dt>
              <dd className="pre-wrap">{w.instructions}</dd>
            </div>
          )}
          {c.actual && (
            <div>
              <dt>{t("bkWorkDone")}</dt>
              <dd>
                {t(actualKey[c.actual.basis], { n: c.actual.value })}
                {c.remarks && <span className="pre-wrap muted"> · {c.remarks}</span>}
              </dd>
            </div>
          )}
          <div>
            <dt>{t("bkFarmer")}</dt>
            <dd>
              {job.farmer.name}
              {job.farmer.mobile && (
                <>
                  {" · "}
                  <a href={"tel:+91" + job.farmer.mobile}>{job.farmer.mobile}</a>
                </>
              )}
            </dd>
          </div>
          <div>
            <dt>{t("serviceProvider")}</dt>
            <dd>
              {job.provider.name}
              {" · "}
              <a href={"tel:+91" + job.provider.mobile}>{job.provider.mobile}</a>
            </dd>
          </div>
        </dl>
      </section>
      <JobPhotos photos={c.photos} />
    </div>
  );
}
