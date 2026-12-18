import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { masterAdminApi, type DistrictRow, type GeoWorkbookLevel } from "@/api/master-admin.api";
import { fieldDescription, FormField, SelectField } from "@/components/forms/fields";
import { Button } from "@/components/ui/button";
import { useLocalizedName } from "@/hooks/useLocalizedName";
import { downloadBlob, MASTERS, useProblemText, useRefreshMasters } from "./parts";

const options = {
  districts: { label: "excelImportDistricts", column: "district" },
  mandals: { label: "excelImportMandals", column: "mandal" },
  villages: { label: "excelImportVillages", column: "village" },
} as const;
const levels: GeoWorkbookLevel[] = ["districts", "mandals", "villages"];

export function GeographyWorkbookImport({ districts }: { districts: DistrictRow[] }) {
  const { t } = useTranslation();
  const name = useLocalizedName();
  const problemText = useProblemText();
  const refresh = useRefreshMasters();
  const [level, setLevel] = useState<GeoWorkbookLevel>("districts");
  const [file, setFile] = useState<File | null>(null);
  const [districtId, setDistrictId] = useState("");
  const [mandalId, setMandalId] = useState("");
  const [byWorksheet, setByWorksheet] = useState(false);
  const selectParent = level !== "districts" && !byWorksheet;
  const parentId = level === "mandals" ? districtId : mandalId;
  const mandals = useQuery({
    queryKey: [MASTERS, "mandals", districtId],
    queryFn: () => masterAdminApi.mandals(districtId),
    enabled: selectParent && level === "villages" && Boolean(districtId),
  });
  const run = useMutation({
    mutationFn: ({ file, parentId }: { file: File; parentId?: string }) =>
      masterAdminApi.importGeographyWorkbook(level, file, parentId),
    onSuccess: refresh,
  });
  const template = useMutation({
    mutationFn: async (type: GeoWorkbookLevel) => {
      const blob = await masterAdminApi.geographyWorkbookTemplate(type);
      downloadBlob(blob, type + "-template.xlsx");
    },
  });
  const tooLarge = file !== null && file.size > 8 * 1024 * 1024;
  const validFile = file !== null && file.size > 0 && /\.xlsx$/i.test(file.name) && !tooLarge;
  const fileError =
    file && !validFile ? t(tooLarge ? "excelImportSize" : "excelImportInvalidFile") : undefined;
  const canImport = validFile && (!selectParent || Boolean(parentId)) && !run.isPending;
  const { column } = options[level];

  return (
    <section className="form-stack panel dashboard-section" aria-labelledby="excel-import">
      <h2 id="excel-import">{t("excelImportTitle")}</h2>
      <p className="muted">{t("excelImportOrder")}</p>
      <div className="form-actions">
        {levels.map((type) => (
          <Button
            key={type}
            variant={type === level ? "default" : "outline"}
            aria-pressed={type === level}
            disabled={run.isPending}
            onClick={() => {
              if (level === type) return;
              setLevel(type);
              setFile(null);
              setDistrictId("");
              setMandalId("");
              setByWorksheet(false);
              run.reset();
              template.reset();
            }}
          >
            {t(options[type].label)}
          </Button>
        ))}
      </div>
      <form
        className="form-stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (canImport && file)
            run.mutate({ file, parentId: selectParent ? parentId : undefined });
        }}
      >
        <p>
          <code>
            {column}_lgd, {column}_en, {column}_te
          </code>
        </p>
        {level !== "districts" && (
          <label className="flex flex-wrap items-center gap-2">
            <input
              type="checkbox"
              checked={byWorksheet}
              disabled={run.isPending}
              onChange={(event) => {
                setByWorksheet(event.target.checked);
                run.reset();
              }}
            />
            {t("excelImportByWorksheet")}
          </label>
        )}
        {level !== "districts" && byWorksheet && (
          <p className="muted">
            {t(level === "mandals" ? "excelImportDistrictSheets" : "excelImportMandalSheets")}
          </p>
        )}
        <div className="form-grid">
          {selectParent && (
            <FormField id="excel-district" label={t("district")}>
              <SelectField
                id="excel-district"
                value={districtId}
                disabled={run.isPending}
                onChange={(event) => {
                  setDistrictId(event.target.value);
                  setMandalId("");
                  run.reset();
                }}
              >
                <option value="">{t("excelImportChooseDistrict")}</option>
                {districts.map((district) => (
                  <option key={district.id} value={district.id}>
                    {name(district)} ({district.lgdCode})
                  </option>
                ))}
              </SelectField>
            </FormField>
          )}
          {selectParent && level === "villages" && (
            <FormField id="excel-mandal" label={t("mandal")}>
              <SelectField
                id="excel-mandal"
                value={mandalId}
                disabled={!mandals.data?.items.length || run.isPending}
                onChange={(event) => {
                  setMandalId(event.target.value);
                  run.reset();
                }}
              >
                <option value="">
                  {t(districtId && mandals.isPending ? "loading" : "excelImportChooseMandal")}
                </option>
                {mandals.data?.items.map((mandal) => (
                  <option key={mandal.id} value={mandal.id}>
                    {name(mandal)} ({mandal.lgdCode})
                  </option>
                ))}
              </SelectField>
            </FormField>
          )}
          <FormField
            id="excel-file"
            label={t("excelImportFile")}
            hint={t("excelImportFileHint")}
            error={fileError}
          >
            <input
              key={level}
              id="excel-file"
              className="input"
              type="file"
              accept=".xlsx"
              aria-describedby={fieldDescription("excel-file", true, fileError)}
              aria-invalid={Boolean(fileError)}
              disabled={run.isPending}
              onChange={(event) => {
                setFile(event.target.files?.[0] ?? null);
                run.reset();
              }}
            />
          </FormField>
        </div>
        {selectParent && level === "villages" && mandals.isError && (
          <p role="alert" className="form-alert">
            {problemText(mandals.error)}
          </p>
        )}
        {selectParent && level === "villages" && mandals.data?.items.length === 0 && (
          <p className="muted">{t("geoEmpty_mandal")}</p>
        )}
        {run.isPending && <p role="status">{t("importWorking")}</p>}
        {(run.isError || template.isError) && (
          <p role="alert" className="form-alert">
            {problemText(run.error ?? template.error)}
          </p>
        )}
        {run.data && (
          <p role="status" className="form-success">
            {t("excelImportDone", { ...run.data })}
          </p>
        )}
        <div className="form-actions">
          <Button type="submit" disabled={!canImport} aria-busy={run.isPending}>
            {t("excelImportSubmit")}
          </Button>
          <Button
            variant="outline"
            disabled={template.isPending}
            onClick={() => template.mutate(level)}
          >
            {t("excelImportTemplate")}
          </Button>
        </div>
      </form>
    </section>
  );
}
