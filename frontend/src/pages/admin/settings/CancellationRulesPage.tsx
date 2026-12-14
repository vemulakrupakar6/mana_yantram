import { useState } from "react";
import { useTierSummary } from "@/hooks/useTierSummary";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  cancellationRulesApi,
  tierProblem,
  type CancellationRule,
  type RuleCreate,
  type RuleStatus,
  type Tier,
} from "@/api/booking-settings.api";
import { equipmentApi } from "@/api/equipment.api";
import { mastersApi } from "@/api/masters.api";
import { DataTable, type Column } from "@/components/common/DataTable";
import { ErrorState, FullPageLoader, PageHeader, StatusBadge } from "@/components/common/shared";
import { FormField, SelectField } from "@/components/forms/fields";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { errorKey } from "@/features/auth/errors";
import { useLocalizedName } from "@/hooks/useLocalizedName";

const KEY = ["cancellation-rules"] as const;
const statusTone = {
  CURRENT: "success",
  SCHEDULED: "info",
  ENDED: "neutral",
  INACTIVE: "neutral",
} as const;
const defaultTiers: Tier[] = [
  { hoursBefore: 24, refundPct: 100 },
  { hoursBefore: 6, refundPct: 50 },
  { hoursBefore: 0, refundPct: 0 },
];

/** Date and time in India Standard Time, whatever the browser's zone. */
export function useIstDateTime() {
  const { i18n } = useTranslation();
  const format = new Intl.DateTimeFormat(i18n.language === "te" ? "te-IN" : "en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Kolkata",
  });
  return (iso: string) => format.format(new Date(iso));
}

/** "≥ 24 h: 100% · ≥ 6 h: 50% · < 6 h: 0%" */
export { useTierSummary };

export function TierEditor({
  tiers,
  onChange,
}: {
  tiers: Tier[];
  onChange: (tiers: Tier[]) => void;
}) {
  const { t } = useTranslation();
  const set = (index: number, patch: Partial<Tier>) =>
    onChange(tiers.map((tier, i) => (i === index ? { ...tier, ...patch } : tier)));
  const number = (value: string) => (value === "" ? Number.NaN : Number(value));
  return (
    <fieldset className="tier-editor">
      <legend>{t("tiersLegend")}</legend>
      <p className="field-hint">{t("tiersHelp")}</p>
      {tiers.map((tier, i) => {
        const last = i === tiers.length - 1;
        return (
          <div className="tier-row" key={i}>
            <FormField id={"tier-hours-" + i} label={t("tierHours", { n: i + 1 })}>
              <Input
                id={"tier-hours-" + i}
                type="number"
                inputMode="numeric"
                min={0}
                max={720}
                value={Number.isNaN(tier.hoursBefore) ? "" : tier.hoursBefore}
                readOnly={last}
                aria-readonly={last}
                onChange={(event) => set(i, { hoursBefore: number(event.target.value) })}
              />
            </FormField>
            <FormField id={"tier-pct-" + i} label={t("tierPct", { n: i + 1 })}>
              <Input
                id={"tier-pct-" + i}
                type="number"
                inputMode="numeric"
                min={0}
                max={100}
                value={Number.isNaN(tier.refundPct) ? "" : tier.refundPct}
                onChange={(event) => set(i, { refundPct: number(event.target.value) })}
              />
            </FormField>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t("tierRemove", { n: i + 1 })}
              disabled={last || tiers.length <= 1}
              onClick={() => onChange(tiers.filter((_, j) => j !== i))}
            >
              <Trash2 size={18} aria-hidden="true" />
            </Button>
          </div>
        );
      })}
      <Button
        variant="outline"
        disabled={tiers.length >= 6}
        onClick={() =>
          onChange([{ hoursBefore: (tiers[0]?.hoursBefore ?? 0) + 24, refundPct: 100 }, ...tiers])
        }
      >
        <Plus size={16} aria-hidden="true" />
        {t("tierAdd")}
      </Button>
    </fieldset>
  );
}

function PublishForm() {
  const { t } = useTranslation();
  const name = useLocalizedName();
  const queryClient = useQueryClient();
  const categories = useQuery({ queryKey: ["categories"], queryFn: equipmentApi.categories });
  const districts = useQuery({ queryKey: ["districts"], queryFn: mastersApi.districts });
  const summary = useTierSummary();
  const [categoryId, setCategoryId] = useState("");
  const [districtId, setDistrictId] = useState("");
  const [tiers, setTiers] = useState<Tier[]>(defaultTiers);
  const [startAt, setStartAt] = useState("");
  const [note, setNote] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const problem = tierProblem(tiers);
  const create = useMutation({
    mutationFn: (payload: RuleCreate) => cancellationRulesApi.create(payload),
    onSuccess: () => {
      toast.success(t("rulePublished"));
      setMessage(null);
      setNote("");
      setStartAt("");
      void queryClient.invalidateQueries({ queryKey: KEY });
    },
    onError: (error) => setMessage(errorKey(error)),
  });
  const payload = (): RuleCreate => ({
    tiers,
    ...(categoryId ? { categoryId } : {}),
    ...(districtId ? { districtId } : {}),
    // The picker is read as India Standard Time.
    ...(startAt ? { effectiveFrom: startAt + ":00+05:30" } : {}),
    ...(note.trim() ? { note: note.trim() } : {}),
  });
  const scopeName = [
    categoryId
      ? name(categories.data?.find((c) => c.id === categoryId) ?? { nameEn: "", nameTe: "" })
      : t("allCategories"),
    districtId
      ? name(districts.data?.find((d) => d.id === districtId) ?? { nameEn: "", nameTe: "" })
      : t("statewide"),
  ].join(" · ");
  return (
    <section className="form-stack panel dashboard-section" aria-labelledby="rule-publish">
      <h2 id="rule-publish">{t("rulePublishHeading")}</h2>
      <p className="muted">{t("rulePublishHelp")}</p>
      <div className="form-grid">
        <FormField id="rule-category" label={t("categoryLabel")}>
          <SelectField
            id="rule-category"
            value={categoryId}
            onChange={(event) => setCategoryId(event.target.value)}
          >
            <option value="">{t("allCategories")}</option>
            {categories.data?.map((c) => (
              <option key={c.id} value={c.id}>
                {name(c)}
              </option>
            ))}
          </SelectField>
        </FormField>
        <FormField id="rule-district" label={t("district")}>
          <SelectField
            id="rule-district"
            value={districtId}
            onChange={(event) => setDistrictId(event.target.value)}
          >
            <option value="">{t("statewide")}</option>
            {districts.data?.map((d) => (
              <option key={d.id} value={d.id}>
                {name(d)}
              </option>
            ))}
          </SelectField>
        </FormField>
        <FormField id="rule-start" label={t("ruleStart")} hint={t("ruleStartHint")}>
          <Input
            id="rule-start"
            type="datetime-local"
            value={startAt}
            onChange={(event) => setStartAt(event.target.value)}
            aria-describedby="rule-start-hint"
          />
        </FormField>
        <FormField id="rule-note" label={t("ruleNote")}>
          <Input
            id="rule-note"
            maxLength={300}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </FormField>
      </div>
      <TierEditor tiers={tiers} onChange={setTiers} />
      {(problem || message) && (
        <p role="alert" className="form-alert">
          {t(problem ?? message!)}
        </p>
      )}
      <div className="form-actions">
        <ConfirmDialog
          trigger={
            <Button disabled={Boolean(problem) || create.isPending} aria-busy={create.isPending}>
              {t("rulePublish")}
            </Button>
          }
          title={t("rulePublishConfirmTitle")}
          description={t("rulePublishConfirmBody", {
            scope: scopeName,
            tiers: problem ? "" : summary(tiers),
          })}
          action={t("rulePublish")}
          onConfirm={() => create.mutate(payload())}
        />
      </div>
    </section>
  );
}

function PreviewCalculator() {
  const { t } = useTranslation();
  const name = useLocalizedName();
  const categories = useQuery({ queryKey: ["categories"], queryFn: equipmentApi.categories });
  const districts = useQuery({ queryKey: ["districts"], queryFn: mastersApi.districts });
  const [hours, setHours] = useState("12");
  const [categoryId, setCategoryId] = useState("");
  const [districtId, setDistrictId] = useState("");
  const parsed = Number(hours);
  const valid = hours !== "" && Number.isFinite(parsed) && parsed >= 0 && parsed <= 8760;
  const preview = useQuery({
    queryKey: [...KEY, "preview", parsed, categoryId, districtId],
    queryFn: () =>
      cancellationRulesApi.preview({
        hoursBefore: parsed,
        ...(categoryId ? { categoryId } : {}),
        ...(districtId ? { districtId } : {}),
      }),
    enabled: valid,
  });
  return (
    <section className="panel dashboard-section" aria-labelledby="rule-preview">
      <h2 id="rule-preview">{t("rulePreviewHeading")}</h2>
      <div className="form-grid">
        <FormField id="preview-hours" label={t("rulePreviewHours")}>
          <Input
            id="preview-hours"
            type="number"
            inputMode="decimal"
            min={0}
            value={hours}
            onChange={(event) => setHours(event.target.value)}
          />
        </FormField>
        <FormField id="preview-category" label={t("categoryLabel")}>
          <SelectField
            id="preview-category"
            value={categoryId}
            onChange={(event) => setCategoryId(event.target.value)}
          >
            <option value="">{t("allCategories")}</option>
            {categories.data?.map((c) => (
              <option key={c.id} value={c.id}>
                {name(c)}
              </option>
            ))}
          </SelectField>
        </FormField>
        <FormField id="preview-district" label={t("district")}>
          <SelectField
            id="preview-district"
            value={districtId}
            onChange={(event) => setDistrictId(event.target.value)}
          >
            <option value="">{t("statewide")}</option>
            {districts.data?.map((d) => (
              <option key={d.id} value={d.id}>
                {name(d)}
              </option>
            ))}
          </SelectField>
        </FormField>
      </div>
      <p aria-live="polite">
        {valid && preview.data
          ? t("rulePreviewResult", {
              pct: preview.data.refundPct,
              scope: t("scope_" + preview.data.rule.scope),
            })
          : null}
      </p>
    </section>
  );
}

function RuleActions({ rule }: { rule: CancellationRule }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const deactivate = useMutation({
    mutationFn: () => cancellationRulesApi.deactivate(rule.id),
    onSuccess: () => {
      toast.success(t("ruleSwitchedOff"));
      void queryClient.invalidateQueries({ queryKey: KEY });
    },
    onError: (error) => toast.error(t(errorKey(error))),
  });
  if (rule.status === "ENDED" || rule.status === "INACTIVE") return null;
  if (rule.status === "CURRENT" && rule.scope === "STATEWIDE")
    return <span className="muted">{t("ruleStatewideLocked")}</span>;
  return (
    <ConfirmDialog
      trigger={
        <Button variant="outline" disabled={deactivate.isPending}>
          {t("ruleSwitchOff")}
        </Button>
      }
      title={t("ruleSwitchOff")}
      description={t(
        rule.status === "SCHEDULED" ? "ruleSwitchOffScheduled" : "ruleSwitchOffCurrent",
      )}
      action={t("ruleSwitchOff")}
      onConfirm={() => deactivate.mutate()}
    />
  );
}

export function CancellationRulesPage() {
  const { t } = useTranslation();
  const name = useLocalizedName();
  const when = useIstDateTime();
  const summary = useTierSummary();
  const [status, setStatus] = useState<RuleStatus | "">("");
  const rules = useQuery({
    queryKey: [...KEY, "list", status],
    queryFn: () => cancellationRulesApi.list(status ? { status } : {}),
  });
  const columns: Column<CancellationRule>[] = [
    {
      key: "scope",
      header: "ruleScope",
      render: (r) =>
        [
          r.category ? name(r.category) : t("allCategories"),
          r.district ? name(r.district) : t("statewide"),
        ].join(" · "),
    },
    { key: "tiers", header: "ruleTiers", render: (r) => summary(r.tiers) },
    {
      key: "period",
      header: "rulePeriod",
      render: (r) =>
        when(r.effectiveFrom) + " – " + (r.effectiveTo ? when(r.effectiveTo) : t("ruleOpenEnded")),
    },
    {
      key: "status",
      header: "ruleStatus",
      render: (r) => (
        <StatusBadge tone={statusTone[r.status]}>{t("ruleStatus_" + r.status)}</StatusBadge>
      ),
    },
    { key: "actions", header: "capActions", render: (r) => <RuleActions rule={r} /> },
  ];
  return (
    <>
      <PageHeader title={t("cancellationTitle")} description={t("cancellationDescription")} />
      <section className="dashboard-section" aria-labelledby="rules-list">
        <div className="section-heading-row">
          <h2 id="rules-list">{t("rulesHeading")}</h2>
          <FormField id="rule-status-filter" label={t("ruleStatus")}>
            <SelectField
              id="rule-status-filter"
              value={status}
              onChange={(event) => setStatus(event.target.value as RuleStatus | "")}
            >
              <option value="">{t("all")}</option>
              {(["CURRENT", "SCHEDULED", "ENDED", "INACTIVE"] as const).map((s) => (
                <option key={s} value={s}>
                  {t("ruleStatus_" + s)}
                </option>
              ))}
            </SelectField>
          </FormField>
        </div>
        {rules.isError ? (
          <ErrorState title={t("error")} retry={() => void rules.refetch()} />
        ) : !rules.data ? (
          <FullPageLoader />
        ) : (
          <DataTable columns={columns} rows={rules.data.items} empty={t("noRules")} />
        )}
      </section>
      <PublishForm />
      <PreviewCalculator />
    </>
  );
}
