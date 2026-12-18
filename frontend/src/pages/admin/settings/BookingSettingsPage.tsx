import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  bookingSettingsApi,
  paymentModes,
  type BookingSettings,
  type BookingSettingsView,
} from "@/api/booking-settings.api";
import { ErrorState, FullPageLoader, PageHeader } from "@/components/common/shared";
import { FormField, SelectField } from "@/components/forms/fields";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { errorKey } from "@/features/auth/errors";
import { useIstDateTime } from "./CancellationRulesPage";

const KEY = ["booking-settings"] as const;
type NumberKey = {
  [K in keyof BookingSettings]: BookingSettings[K] extends number ? K : never;
}[keyof BookingSettings];
/** Field limits, matching the server's schema. `step` 0.01 allows two decimals. */
const limits: Record<NumberKey, [min: number, max: number]> = {
  acceptWindowMinutes: [15, 1440],
  acceptBeforeSlotMinutes: [0, 720],
  paymentWindowMinutes: [15, 1440],
  advancePct: [1, 100],
  priceTolerancePct: [0, 50],
  maxOpenRequestsPerPlotOperationDate: [1, 10],
  minLeadHours: [0, 168],
  maxDaysAhead: [1, 180],
  rescheduleExpiryHours: [1, 72],
  maxReschedules: [0, 5],
  actualAreaMaxOverPct: [0, 100],
  taxPct: [0, 28],
};
const twoDecimals = (v: number) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6;

/** Client-side check mirroring the server; returns field → i18n key. */
export function settingsProblems(s: BookingSettings): Record<string, string> {
  const problems: Record<string, string> = {};
  for (const [key, [min, max]] of Object.entries(limits) as [NumberKey, [number, number]][]) {
    const v = s[key];
    const decimals = key === "taxPct";
    if (
      !Number.isFinite(v) ||
      v < min ||
      v > max ||
      (decimals ? !twoDecimals(v) : !Number.isInteger(v))
    )
      problems[key] = "settingOutOfRange";
  }
  if (s.autoCompleteHours !== null) {
    const v = s.autoCompleteHours;
    if (!Number.isInteger(v) || v < 12 || v > 720) problems.autoCompleteHours = "settingOutOfRange";
  }
  const fee = s.platformFee.pct;
  if (!Number.isFinite(fee) || fee < 0 || fee > 30 || !twoDecimals(fee))
    problems.platformFeePct = "settingOutOfRange";
  if (s.enabledPaymentModes.length === 0) problems.enabledPaymentModes = "settingModesRequired";
  const w = s.rankingWeights;
  const weights = [w.distance, w.price, w.completion, w.rating];
  if (weights.some((x) => !Number.isFinite(x) || x < 0 || x > 1 || !twoDecimals(x)))
    problems.rankingWeights = "settingOutOfRange";
  else if (Math.abs(weights.reduce((a, b) => a + b, 0) - 1) >= 0.001)
    problems.rankingWeights = "settingWeightsSum";
  if (!problems.minLeadHours && !problems.maxDaysAhead && s.minLeadHours > s.maxDaysAhead * 24)
    problems.minLeadHours = "settingLeadBeyondHorizon";
  return problems;
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <fieldset className="panel dashboard-section settings-group" aria-labelledby={id}>
      <legend id={id} className="settings-legend">
        {title}
      </legend>
      <div className="form-grid">{children}</div>
    </fieldset>
  );
}

function SettingsForm({ view }: { view: BookingSettingsView }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const when = useIstDateTime();
  const [s, setS] = useState<BookingSettings>(view.settings);
  const [message, setMessage] = useState<string | null>(null);
  const problems = settingsProblems(s);
  const invalid = Object.keys(problems).length > 0;
  const save = useMutation({
    mutationFn: (next: BookingSettings) => bookingSettingsApi.update(next),
    onSuccess: (next) => {
      toast.success(t("changesSaved"));
      setMessage(null);
      setS(next.settings);
      queryClient.setQueryData(KEY, next);
    },
    onError: (error) => setMessage(errorKey(error)),
  });
  const parse = (value: string) => (value === "" ? Number.NaN : Number(value));
  const numberField = (key: NumberKey, step = 1) => {
    const [min, max] = limits[key];
    const id = "setting-" + key;
    const error = problems[key];
    return (
      <FormField
        id={id}
        label={t("setting_" + key)}
        hint={t("settingRange", { min, max })}
        error={error ? t(error) : undefined}
      >
        <Input
          id={id}
          type="number"
          inputMode={step === 1 ? "numeric" : "decimal"}
          min={min}
          max={max}
          step={step}
          value={Number.isNaN(s[key]) ? "" : s[key]}
          aria-invalid={Boolean(error)}
          aria-describedby={id + "-hint" + (error ? " " + id + "-error" : "")}
          onChange={(event) => setS({ ...s, [key]: parse(event.target.value) })}
        />
      </FormField>
    );
  };
  const weight = (key: keyof BookingSettings["rankingWeights"]) => (
    <FormField id={"weight-" + key} label={t("weight_" + key)}>
      <Input
        id={"weight-" + key}
        type="number"
        inputMode="decimal"
        min={0}
        max={1}
        step={0.05}
        value={Number.isNaN(s.rankingWeights[key]) ? "" : s.rankingWeights[key]}
        onChange={(event) =>
          setS({ ...s, rankingWeights: { ...s.rankingWeights, [key]: parse(event.target.value) } })
        }
      />
    </FormField>
  );
  return (
    <form
      className="form-stack"
      aria-label={t("bookingSettingsTitle")}
      noValidate
      onSubmit={(event) => event.preventDefault()}
    >
      <p className="muted">
        {view.updatedAt
          ? t("settingsUpdatedAt", { when: when(view.updatedAt) })
          : t("settingsUsingDefaults")}
      </p>
      <Section id="grp-windows" title={t("settingsGroupWindows")}>
        {numberField("acceptWindowMinutes")}
        {numberField("acceptBeforeSlotMinutes")}
        {numberField("paymentWindowMinutes")}
      </Section>
      <Section id="grp-payment" title={t("settingsGroupPayment")}>
        {numberField("advancePct")}
        <fieldset className="form-field">
          <legend>{t("setting_enabledPaymentModes")}</legend>
          {paymentModes.map((mode) => (
            <label key={mode} className="checkbox-row">
              <input
                type="checkbox"
                checked={s.enabledPaymentModes.includes(mode)}
                onChange={(event) =>
                  setS({
                    ...s,
                    enabledPaymentModes: event.target.checked
                      ? paymentModes.filter((m) => m === mode || s.enabledPaymentModes.includes(m))
                      : s.enabledPaymentModes.filter((m) => m !== mode),
                  })
                }
              />
              {t("paymentMode_" + mode)}
            </label>
          ))}
          {problems.enabledPaymentModes && (
            <p className="field-error" role="alert">
              {t(problems.enabledPaymentModes)}
            </p>
          )}
        </fieldset>
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={s.allowCashBalance}
            onChange={(event) => setS({ ...s, allowCashBalance: event.target.checked })}
          />
          {t("setting_allowCashBalance")}
        </label>
      </Section>
      <Section id="grp-limits" title={t("settingsGroupLimits")}>
        {numberField("minLeadHours")}
        {numberField("maxDaysAhead")}
        {numberField("maxOpenRequestsPerPlotOperationDate")}
        {numberField("priceTolerancePct")}
      </Section>
      <Section id="grp-reschedule" title={t("settingsGroupReschedule")}>
        {numberField("rescheduleExpiryHours")}
        {numberField("maxReschedules")}
      </Section>
      <Section id="grp-completion" title={t("settingsGroupCompletion")}>
        {numberField("actualAreaMaxOverPct")}
        <FormField
          id="setting-autoCompleteHours"
          label={t("setting_autoCompleteHours")}
          hint={t("settingAutoCompleteHint")}
          error={problems.autoCompleteHours ? t(problems.autoCompleteHours) : undefined}
        >
          <Input
            id="setting-autoCompleteHours"
            type="number"
            inputMode="numeric"
            min={12}
            max={720}
            value={
              s.autoCompleteHours === null || Number.isNaN(s.autoCompleteHours)
                ? ""
                : s.autoCompleteHours
            }
            aria-describedby="setting-autoCompleteHours-hint"
            onChange={(event) =>
              setS({
                ...s,
                autoCompleteHours: event.target.value === "" ? null : Number(event.target.value),
              })
            }
          />
        </FormField>
      </Section>
      <Section id="grp-fees" title={t("settingsGroupFees")}>
        <FormField
          id="setting-platformFeePct"
          label={t("setting_platformFeePct")}
          hint={t("settingRange", { min: 0, max: 30 })}
          error={problems.platformFeePct ? t(problems.platformFeePct) : undefined}
        >
          <Input
            id="setting-platformFeePct"
            type="number"
            inputMode="decimal"
            min={0}
            max={30}
            step={0.01}
            value={Number.isNaN(s.platformFee.pct) ? "" : s.platformFee.pct}
            onChange={(event) =>
              setS({ ...s, platformFee: { ...s.platformFee, pct: parse(event.target.value) } })
            }
          />
        </FormField>
        <FormField id="setting-feeChargedTo" label={t("setting_feeChargedTo")}>
          <SelectField
            id="setting-feeChargedTo"
            value={s.platformFee.chargedTo}
            onChange={(event) =>
              setS({
                ...s,
                platformFee: {
                  ...s.platformFee,
                  chargedTo: event.target.value as "PROVIDER" | "FARMER",
                },
              })
            }
          >
            <option value="PROVIDER">{t("feeChargedTo_PROVIDER")}</option>
            <option value="FARMER">{t("feeChargedTo_FARMER")}</option>
          </SelectField>
        </FormField>
        {numberField("taxPct", 0.01)}
      </Section>
      <Section id="grp-ranking" title={t("settingsGroupRanking")}>
        {weight("distance")}
        {weight("price")}
        {weight("completion")}
        {weight("rating")}
        {problems.rankingWeights && (
          <p className="field-error" role="alert">
            {t(problems.rankingWeights)}
          </p>
        )}
      </Section>
      {message && (
        <p role="alert" className="form-alert">
          {t(message)}
        </p>
      )}
      <div className="form-actions">
        <Button variant="outline" onClick={() => setS(view.defaults)}>
          {t("settingsResetDefaults")}
        </Button>
        <ConfirmDialog
          trigger={
            <Button disabled={invalid || save.isPending} aria-busy={save.isPending}>
              {t("save")}
            </Button>
          }
          title={t("settingsSaveConfirmTitle")}
          description={t("settingsSaveConfirmBody")}
          action={t("save")}
          onConfirm={() => save.mutate(s)}
        />
      </div>
    </form>
  );
}

export function BookingSettingsPage() {
  const { t } = useTranslation();
  const view = useQuery({ queryKey: KEY, queryFn: bookingSettingsApi.get });
  return (
    <>
      <PageHeader title={t("bookingSettingsTitle")} description={t("bookingSettingsDescription")} />
      {view.isError ? (
        <ErrorState title={t("error")} retry={() => void view.refetch()} />
      ) : !view.data ? (
        <FullPageLoader />
      ) : (
        <SettingsForm key={view.data.updatedAt ?? "defaults"} view={view.data} />
      )}
    </>
  );
}
