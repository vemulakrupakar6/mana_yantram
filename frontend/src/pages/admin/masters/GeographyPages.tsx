import { useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  masterAdminApi,
  type DistrictRow,
  type GeoCreate,
  type GeoImportResult,
  type GeoRow,
  type GeoUpdate,
  type MandalRow,
} from "@/api/master-admin.api";
import { DataTable, type Column } from "@/components/common/DataTable";
import { ErrorState, FullPageLoader, PageHeader, StatusBadge } from "@/components/common/shared";
import { FormField } from "@/components/forms/fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useLocalizedName } from "@/hooks/useLocalizedName";
import { ActiveButton, MASTERS, useProblemText, useRefreshMasters } from "./parts";

const lgdPattern = /^[A-Za-z0-9]{1,10}$/;
type Entity = "district" | "mandal" | "village";
const emptyForm = { lgdCode: "", nameEn: "", nameTe: "" };

/** The add and edit form plus the table, shared by the three levels. */
function GeoList<T extends GeoRow>({
  entity,
  rows,
  columns,
  create,
  update,
}: {
  entity: Entity;
  rows: T[];
  columns: Column<T>[];
  create: (body: GeoCreate) => Promise<unknown>;
  update: (id: string, body: GeoUpdate) => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const problemText = useProblemText();
  const refresh = useRefreshMasters();
  const [editing, setEditing] = useState<T | "new" | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [message, setMessage] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const open = (row: T | "new") => {
    setEditing(row);
    setForm(
      row === "new" ? emptyForm : { lgdCode: row.lgdCode, nameEn: row.nameEn, nameTe: row.nameTe },
    );
    setMessage(null);
    setTouched(false);
  };
  const close = () => setEditing(null);
  const save = useMutation({
    mutationFn: () =>
      editing === "new"
        ? create({
            lgdCode: form.lgdCode.trim(),
            nameEn: form.nameEn.trim(),
            nameTe: form.nameTe.trim(),
          })
        : update((editing as T).id, { nameEn: form.nameEn.trim(), nameTe: form.nameTe.trim() }),
    onSuccess: () => {
      toast.success(t("masterSaved"));
      close();
      refresh();
    },
    onError: (error) => setMessage(problemText(error)),
  });
  const toggle = useMutation({
    mutationFn: (row: T) => update(row.id, { isActive: !row.isActive }),
    onSuccess: () => {
      toast.success(t("masterSaved"));
      refresh();
    },
    onError: (error) => toast.error(problemText(error)),
  });
  const codeProblem =
    editing === "new" && !lgdPattern.test(form.lgdCode.trim()) ? t("lgdCodeHint") : undefined;
  const nameProblem = (value: string) =>
    value.trim().length < 2 ? t("masterNameShort") : undefined;
  const invalid = Boolean(codeProblem || nameProblem(form.nameEn) || nameProblem(form.nameTe));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTouched(true);
    if (!invalid) save.mutate();
  };
  const all: Column<T>[] = [
    { key: "code", header: "lgdCode", render: (r) => r.lgdCode },
    ...columns,
    {
      key: "te",
      header: "nameTelugu",
      render: (r) => <span lang="te">{r.nameTe}</span>,
    },
    {
      key: "state",
      header: "masterStatus",
      render: (r) => (
        <StatusBadge tone={r.isActive ? "success" : "neutral"}>
          {t(r.isActive ? "masterActive" : "masterInactive")}
        </StatusBadge>
      ),
    },
    {
      key: "actions",
      header: "capActions",
      render: (r) => (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="small" onClick={() => open(r)}>
            {t("edit")}
          </Button>
          <ActiveButton
            active={r.isActive}
            busy={toggle.isPending}
            onToggle={() => toggle.mutate(r)}
          />
        </div>
      ),
    },
  ];
  return (
    <>
      <div className="form-actions">
        <Button onClick={() => open("new")} disabled={editing === "new"}>
          {t("geoAdd_" + entity)}
        </Button>
      </div>
      {editing && (
        <form
          className="form-stack panel dashboard-section"
          aria-label={t(editing === "new" ? "geoAdd_" + entity : "geoEdit_" + entity)}
          onSubmit={submit}
          noValidate
        >
          <h2>{t(editing === "new" ? "geoAdd_" + entity : "geoEdit_" + entity)}</h2>
          <div className="form-grid">
            <FormField
              id="geo-code"
              label={t("lgdCode")}
              hint={editing === "new" ? t("lgdCodeHint") : t("masterCodeFixed")}
              error={touched ? codeProblem : undefined}
            >
              <Input
                id="geo-code"
                value={form.lgdCode}
                maxLength={10}
                disabled={editing !== "new"}
                onChange={(event) => setForm({ ...form, lgdCode: event.target.value })}
              />
            </FormField>
            <FormField
              id="geo-en"
              label={t("nameEnglish")}
              error={touched ? nameProblem(form.nameEn) : undefined}
            >
              <Input
                id="geo-en"
                value={form.nameEn}
                maxLength={120}
                onChange={(event) => setForm({ ...form, nameEn: event.target.value })}
              />
            </FormField>
            <FormField
              id="geo-te"
              label={t("nameTelugu")}
              error={touched ? nameProblem(form.nameTe) : undefined}
            >
              <Input
                id="geo-te"
                lang="te"
                value={form.nameTe}
                maxLength={120}
                onChange={(event) => setForm({ ...form, nameTe: event.target.value })}
              />
            </FormField>
          </div>
          {message && (
            <p role="alert" className="form-alert">
              {message}
            </p>
          )}
          <div className="form-actions">
            <Button type="submit" disabled={save.isPending} aria-busy={save.isPending}>
              {t("save")}
            </Button>
            <Button variant="outline" onClick={close}>
              {t("cancel")}
            </Button>
          </div>
        </form>
      )}
      <DataTable columns={all} rows={rows} empty={t("geoEmpty_" + entity)} />
    </>
  );
}

function Crumbs({ items }: { items: { to?: string; label: ReactNode }[] }) {
  const { t } = useTranslation();
  return (
    <nav className="breadcrumbs" aria-label={t("breadcrumb")}>
      <ol>
        {items.map((item, index) => (
          <li key={index} aria-current={item.to ? undefined : "page"}>
            {item.to ? <Link to={item.to}>{item.label}</Link> : item.label}
          </li>
        ))}
      </ol>
    </nav>
  );
}

const readFile = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file, "utf-8");
  });
const templateText =
  "district_lgd,district_en,district_te,mandal_lgd,mandal_en,mandal_te,village_lgd,village_en,village_te\n" +
  "101,Example District,ఉదాహరణ జిల్లా,1001,Example Mandal,ఉదాహరణ మండలం,100101,Example Village,ఉదాహరణ గ్రామం\n";

/** Bulk load: the file is read in the browser and sent as text; the server checks all of it first. */
function ImportPanel() {
  const { t } = useTranslation();
  const problemText = useProblemText();
  const refresh = useRefreshMasters();
  const [file, setFile] = useState<File | null>(null);
  const [rows, setRows] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [result, setResult] = useState<GeoImportResult | null>(null);
  const run = useMutation({
    mutationFn: async () => masterAdminApi.importGeography(await readFile(file!)),
    onSuccess: (data) => {
      setResult(data);
      setMessage(null);
      refresh();
    },
    onError: (error) => {
      setResult(null);
      setMessage(problemText(error));
    },
  });
  const choose = async (picked: File | null) => {
    setFile(picked);
    setResult(null);
    setMessage(null);
    setRows(
      picked
        ? Math.max(0, (await readFile(picked)).split(/\r?\n/).filter((l) => l.trim()).length - 1)
        : null,
    );
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob(["﻿" + templateText], { type: "text/csv" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "geography-template.csv";
    link.click();
    URL.revokeObjectURL(url);
  };
  return (
    <section className="form-stack panel dashboard-section" aria-labelledby="geo-import">
      <h2 id="geo-import">{t("importTitle")}</h2>
      <p className="muted">{t("importHelp")}</p>
      <p>
        <code>
          district_lgd, district_en, district_te, mandal_lgd, mandal_en, mandal_te, village_lgd,
          village_en, village_te
        </code>
      </p>
      <div className="form-grid">
        <FormField id="geo-file" label={t("importFile")} hint={t("importFileHint")}>
          <input
            id="geo-file"
            className="input"
            type="file"
            accept=".csv,text/csv"
            onChange={(event) => void choose(event.target.files?.[0] ?? null)}
          />
        </FormField>
      </div>
      {file && rows !== null && <p>{t("importRows", { count: rows })}</p>}
      {run.isPending && <p role="status">{t("importWorking")}</p>}
      {message && (
        <p role="alert" className="form-alert">
          {message}
        </p>
      )}
      {result && (
        <p role="status" className="form-success">
          {t("importDone", {
            districts: result.created.districts,
            mandals: result.created.mandals,
            villages: result.created.villages,
          })}
        </p>
      )}
      <div className="form-actions">
        <Button
          disabled={!file || !rows || run.isPending}
          aria-busy={run.isPending}
          onClick={() => run.mutate()}
        >
          {t("importButton")}
        </Button>
        <Button variant="outline" onClick={download}>
          {t("importTemplate")}
        </Button>
      </div>
    </section>
  );
}

function Loaded<T>({
  query,
  children,
}: {
  query: { data: T | undefined; isError: boolean; refetch: () => unknown };
  children: (data: T) => ReactNode;
}) {
  const { t } = useTranslation();
  if (query.isError) return <ErrorState title={t("error")} retry={() => void query.refetch()} />;
  if (!query.data) return <FullPageLoader />;
  return <>{children(query.data)}</>;
}

export function DistrictsPage() {
  const { t } = useTranslation();
  const districts = useQuery({
    queryKey: [MASTERS, "districts"],
    queryFn: masterAdminApi.districts,
  });
  const columns: Column<DistrictRow>[] = [
    {
      key: "name",
      header: "nameEnglish",
      render: (r) => <Link to={"/admin/masters/geography/" + r.id}>{r.nameEn}</Link>,
    },
    { key: "mandals", header: "geoMandals", render: (r) => r.mandalCount },
    { key: "villages", header: "geoVillages", render: (r) => r.villageCount },
  ];
  return (
    <>
      <PageHeader title={t("geoDistrictsTitle")} description={t("geoHelp")} />
      <Loaded query={districts}>
        {(rows) => (
          <GeoList
            entity="district"
            rows={rows}
            columns={columns}
            create={masterAdminApi.createDistrict}
            update={masterAdminApi.updateDistrict}
          />
        )}
      </Loaded>
      <ImportPanel />
    </>
  );
}

export function MandalsPage() {
  const { t } = useTranslation();
  const name = useLocalizedName();
  const { districtId = "" } = useParams();
  const mandals = useQuery({
    queryKey: [MASTERS, "mandals", districtId],
    queryFn: () => masterAdminApi.mandals(districtId),
  });
  const columns: Column<MandalRow>[] = [
    {
      key: "name",
      header: "nameEnglish",
      render: (r) => <Link to={`/admin/masters/geography/${districtId}/${r.id}`}>{r.nameEn}</Link>,
    },
    { key: "villages", header: "geoVillages", render: (r) => r.villageCount },
  ];
  return (
    <Loaded query={mandals}>
      {({ district, items }) => (
        <>
          <Crumbs
            items={[
              { to: "/admin/masters/geography", label: t("geoDistrictsTitle") },
              { label: name(district) },
            ]}
          />
          <PageHeader
            title={t("geoMandalsTitle", { district: name(district) })}
            description={district.isActive ? undefined : t("geoParentOff_district")}
          />
          <GeoList
            entity="mandal"
            rows={items}
            columns={columns}
            create={(body) => masterAdminApi.createMandal(districtId, body)}
            update={masterAdminApi.updateMandal}
          />
        </>
      )}
    </Loaded>
  );
}

export function VillagesPage() {
  const { t } = useTranslation();
  const name = useLocalizedName();
  const { districtId = "", mandalId = "" } = useParams();
  const villages = useQuery({
    queryKey: [MASTERS, "villages", mandalId],
    queryFn: () => masterAdminApi.villages(mandalId),
  });
  const columns: Column<GeoRow>[] = [
    { key: "name", header: "nameEnglish", render: (r) => r.nameEn },
  ];
  return (
    <Loaded query={villages}>
      {({ mandal, items }) => (
        <>
          <Crumbs
            items={[
              { to: "/admin/masters/geography", label: t("geoDistrictsTitle") },
              { to: "/admin/masters/geography/" + districtId, label: name(mandal.district) },
              { label: name(mandal) },
            ]}
          />
          <PageHeader
            title={t("geoVillagesTitle", { mandal: name(mandal) })}
            description={mandal.isActive ? undefined : t("geoParentOff_mandal")}
          />
          <GeoList
            entity="village"
            rows={items}
            columns={columns}
            create={(body) => masterAdminApi.createVillage(mandalId, body)}
            update={masterAdminApi.updateVillage}
          />
        </>
      )}
    </Loaded>
  );
}
