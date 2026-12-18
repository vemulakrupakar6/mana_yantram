import { useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { masterAdminApi, type CategoryRow } from "@/api/master-admin.api";
import { DataTable, type Column } from "@/components/common/DataTable";
import { ErrorState, FullPageLoader, PageHeader, StatusBadge } from "@/components/common/shared";
import { FormField } from "@/components/forms/fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useLocalizedName } from "@/hooks/useLocalizedName";
import { codePattern } from "./CatalogPages";
import { ActiveButton, MASTERS, useProblemText, useRefreshMasters } from "./parts";

interface Form {
  code: string;
  nameEn: string;
  nameTe: string;
  requiresPilotLicence: boolean;
  operationIds: string[];
  documentTypeCodes: string[];
}
const emptyForm: Form = {
  code: "",
  nameEn: "",
  nameTe: "",
  requiresPilotLicence: false,
  operationIds: [],
  documentTypeCodes: [],
};
const toggleIn = (list: string[], value: string, on: boolean) =>
  on ? [...list, value] : list.filter((item) => item !== value);

/** Service categories: what a provider can list, which operations it offers, which papers it needs. */
export function CategoriesPage() {
  const { t } = useTranslation();
  const name = useLocalizedName();
  const problemText = useProblemText();
  const refresh = useRefreshMasters();
  const categories = useQuery({
    queryKey: [MASTERS, "categories"],
    queryFn: masterAdminApi.categories,
  });
  const operations = useQuery({
    queryKey: [MASTERS, "operations"],
    queryFn: masterAdminApi.operations,
  });
  const documents = useQuery({
    queryKey: [MASTERS, "document-types"],
    queryFn: masterAdminApi.documentTypes,
  });
  const [editing, setEditing] = useState<CategoryRow | "new" | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [message, setMessage] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const open = (row: CategoryRow | "new") => {
    setEditing(row);
    setForm(
      row === "new"
        ? emptyForm
        : {
            code: row.code,
            nameEn: row.nameEn,
            nameTe: row.nameTe,
            requiresPilotLicence: row.requiresPilotLicence,
            operationIds: row.operationIds,
            documentTypeCodes: row.documentTypeCodes,
          },
    );
    setMessage(null);
    setTouched(false);
  };
  const close = () => setEditing(null);
  const save = useMutation({
    mutationFn: () => {
      const body = {
        nameEn: form.nameEn.trim(),
        nameTe: form.nameTe.trim(),
        requiresPilotLicence: form.requiresPilotLicence,
        operationIds: form.operationIds,
        documentTypeCodes: form.documentTypeCodes,
      };
      return editing === "new"
        ? masterAdminApi.createCategory({ code: form.code.trim().toUpperCase(), ...body })
        : masterAdminApi.updateCategory((editing as CategoryRow).id, body);
    },
    onSuccess: () => {
      toast.success(t("masterSaved"));
      close();
      refresh();
    },
    onError: (error) => setMessage(problemText(error)),
  });
  const toggle = useMutation({
    mutationFn: (row: CategoryRow) =>
      masterAdminApi.updateCategory(row.id, { isActive: !row.isActive }),
    onSuccess: () => {
      toast.success(t("masterSaved"));
      refresh();
    },
    onError: (error) => toast.error(problemText(error)),
  });

  const codeProblem =
    editing === "new" && !codePattern.test(form.code.trim().toUpperCase())
      ? t("masterCodeHint")
      : undefined;
  const nameProblem = (value: string) =>
    value.trim().length < 2 ? t("masterNameShort") : undefined;
  const operationProblem = form.operationIds.length ? undefined : t("categoryOperationsMin");
  const invalid = Boolean(
    codeProblem || nameProblem(form.nameEn) || nameProblem(form.nameTe) || operationProblem,
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTouched(true);
    if (!invalid) save.mutate();
  };

  const queries = [categories, operations, documents];
  if (queries.some((q) => q.isError))
    return <ErrorState title={t("error")} retry={() => queries.forEach((q) => void q.refetch())} />;
  if (!categories.data || !operations.data || !documents.data) return <FullPageLoader />;

  const operationNames = new Map(operations.data.map((o) => [o.id, name(o)]));
  const columns: Column<CategoryRow>[] = [
    { key: "code", header: "masterCode", render: (r) => r.code },
    { key: "en", header: "nameEnglish", render: (r) => r.nameEn },
    { key: "te", header: "nameTelugu", render: (r) => <span lang="te">{r.nameTe}</span> },
    {
      key: "ops",
      header: "categoryOperations",
      render: (r) => r.operationIds.map((id) => operationNames.get(id) ?? "—").join(", "),
    },
    { key: "docs", header: "categoryDocuments", render: (r) => r.documentTypeCodes.length },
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
  const heading = t(editing === "new" ? "categoryAdd" : "categoryEdit");
  return (
    <>
      <PageHeader title={t("mastersTabCategories")} description={t("categoriesHelp")} />
      <div className="form-actions">
        <Button onClick={() => open("new")} disabled={editing === "new"}>
          {t("categoryAdd")}
        </Button>
      </div>
      {editing && (
        <form
          className="form-stack panel dashboard-section"
          aria-label={heading}
          onSubmit={submit}
          noValidate
        >
          <h2>{heading}</h2>
          <div className="form-grid">
            <FormField
              id="cg-code"
              label={t("masterCode")}
              hint={editing === "new" ? t("masterCodeHint") : t("masterCodeFixed")}
              error={touched ? codeProblem : undefined}
            >
              <Input
                id="cg-code"
                value={form.code}
                maxLength={40}
                disabled={editing !== "new"}
                onChange={(event) => setForm({ ...form, code: event.target.value })}
              />
            </FormField>
            <FormField
              id="cg-en"
              label={t("nameEnglish")}
              error={touched ? nameProblem(form.nameEn) : undefined}
            >
              <Input
                id="cg-en"
                value={form.nameEn}
                maxLength={120}
                onChange={(event) => setForm({ ...form, nameEn: event.target.value })}
              />
            </FormField>
            <FormField
              id="cg-te"
              label={t("nameTelugu")}
              error={touched ? nameProblem(form.nameTe) : undefined}
            >
              <Input
                id="cg-te"
                lang="te"
                value={form.nameTe}
                maxLength={120}
                onChange={(event) => setForm({ ...form, nameTe: event.target.value })}
              />
            </FormField>
          </div>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={form.requiresPilotLicence}
              onChange={(event) => setForm({ ...form, requiresPilotLicence: event.target.checked })}
            />
            {t("requiresPilotLicence")}
          </label>
          <fieldset className="check-list">
            <legend>{t("categoryOperations")}</legend>
            {operations.data.map((op) => (
              <label key={op.id} className="checkbox-row">
                <input
                  type="checkbox"
                  checked={form.operationIds.includes(op.id)}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      operationIds: toggleIn(form.operationIds, op.id, event.target.checked),
                    })
                  }
                />
                {name(op)}
                {op.isActive ? "" : ` (${t("masterInactive")})`}
              </label>
            ))}
            {touched && operationProblem && (
              <p className="field-error" role="alert">
                {operationProblem}
              </p>
            )}
          </fieldset>
          <fieldset className="check-list">
            <legend>{t("categoryDocuments")}</legend>
            {documents.data.map((doc) => (
              <label key={doc.code} className="checkbox-row">
                <input
                  type="checkbox"
                  checked={form.documentTypeCodes.includes(doc.code)}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      documentTypeCodes: toggleIn(
                        form.documentTypeCodes,
                        doc.code,
                        event.target.checked,
                      ),
                    })
                  }
                />
                {name(doc)} · {t("docScope_" + doc.scope)}
                {doc.isActive ? "" : ` (${t("masterInactive")})`}
              </label>
            ))}
          </fieldset>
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
      <DataTable columns={columns} rows={categories.data} empty={t("categoriesEmpty")} />
    </>
  );
}
