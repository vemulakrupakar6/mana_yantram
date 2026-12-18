import { useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  masterAdminApi,
  type CropRow,
  type DocumentTypeRow,
  type OperationRow,
  type RejectionReasonRow,
} from "@/api/master-admin.api";
import { DataTable, type Column } from "@/components/common/DataTable";
import { ErrorState, FullPageLoader, PageHeader, StatusBadge } from "@/components/common/shared";
import { FormField, SelectField } from "@/components/forms/fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { pricingBases, type PricingBasis } from "@/types/equipment";
import { ActiveButton, MASTERS, useProblemText, useRefreshMasters } from "./parts";

export const codePattern = /^[A-Z][A-Z0-9_]{1,39}$/;
/** These are named in the app's own logic, so they cannot be switched off. */
export const protectedCodes = ["ID_PROOF", "BANK_PROOF", "REGISTRATION_CERTIFICATE", "OTHER"];

/** The values every catalog form edits; the extras depend on the list. */
export interface CatalogForm {
  code: string;
  nameEn: string;
  nameTe: string;
  basis: PricingBasis;
  scope: "PROVIDER" | "EQUIPMENT";
  sortOrder: string;
}
const emptyForm: CatalogForm = {
  code: "",
  nameEn: "",
  nameTe: "",
  basis: "ACRE",
  scope: "PROVIDER",
  sortOrder: "",
};

interface CatalogRow {
  id: string;
  code: string;
  nameEn: string;
  nameTe: string;
  isActive: boolean;
}

/**
 * One configuration for each list. The page below does the table, the add/edit form and the
 * deactivate button for all of them, so the lists behave the same.
 */
interface CatalogConfig<T extends CatalogRow> {
  queryKey: string;
  load: () => Promise<T[]>;
  title: string;
  help: string;
  addLabel: string;
  editLabel: string;
  emptyLabel: string;
  extraColumns?: Column<T>[];
  extraFields?: (
    form: CatalogForm,
    set: (patch: Partial<CatalogForm>) => void,
    creating: boolean,
  ) => ReactNode;
  toForm: (row: T) => CatalogForm;
  create: (form: CatalogForm) => Promise<unknown>;
  update: (row: T, form: CatalogForm) => Promise<unknown>;
  setActive: (row: T, isActive: boolean) => Promise<unknown>;
}

function CatalogPage<T extends CatalogRow>({ config }: { config: CatalogConfig<T> }) {
  const { t } = useTranslation();
  const problemText = useProblemText();
  const refresh = useRefreshMasters();
  const query = useQuery({ queryKey: [MASTERS, config.queryKey], queryFn: config.load });
  const [editing, setEditing] = useState<T | "new" | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [message, setMessage] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const set = (patch: Partial<CatalogForm>) => setForm((current) => ({ ...current, ...patch }));
  const open = (row: T | "new") => {
    setEditing(row);
    setForm(row === "new" ? emptyForm : config.toForm(row));
    setMessage(null);
    setTouched(false);
  };
  const close = () => setEditing(null);
  const save = useMutation({
    mutationFn: () => {
      const clean = {
        ...form,
        code: form.code.trim().toUpperCase(),
        nameEn: form.nameEn.trim(),
        nameTe: form.nameTe.trim(),
      };
      return editing === "new" ? config.create(clean) : config.update(editing as T, clean);
    },
    onSuccess: () => {
      toast.success(t("masterSaved"));
      close();
      refresh();
    },
    onError: (error) => setMessage(problemText(error)),
  });
  const toggle = useMutation({
    mutationFn: (row: T) => config.setActive(row, !row.isActive),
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
  const sortProblem =
    form.sortOrder !== "" && !/^\d{1,4}$/.test(form.sortOrder) ? t("masterSortHint") : undefined;
  const invalid = Boolean(
    codeProblem || nameProblem(form.nameEn) || nameProblem(form.nameTe) || sortProblem,
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTouched(true);
    if (!invalid) save.mutate();
  };

  if (query.isError) return <ErrorState title={t("error")} retry={() => void query.refetch()} />;
  if (!query.data) return <FullPageLoader />;

  const columns: Column<T>[] = [
    { key: "code", header: "masterCode", render: (r) => r.code },
    { key: "en", header: "nameEnglish", render: (r) => r.nameEn },
    { key: "te", header: "nameTelugu", render: (r) => <span lang="te">{r.nameTe}</span> },
    ...(config.extraColumns ?? []),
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
          {protectedCodes.includes(r.code) ? (
            <span className="muted">{t("masterRequired")}</span>
          ) : (
            <ActiveButton
              active={r.isActive}
              busy={toggle.isPending}
              onToggle={() => toggle.mutate(r)}
            />
          )}
        </div>
      ),
    },
  ];
  const heading = editing === "new" ? config.addLabel : config.editLabel;
  return (
    <>
      <PageHeader title={config.title} description={config.help} />
      <div className="form-actions">
        <Button onClick={() => open("new")} disabled={editing === "new"}>
          {config.addLabel}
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
              id="cat-code"
              label={t("masterCode")}
              hint={editing === "new" ? t("masterCodeHint") : t("masterCodeFixed")}
              error={touched ? codeProblem : undefined}
            >
              <Input
                id="cat-code"
                value={form.code}
                maxLength={40}
                disabled={editing !== "new"}
                onChange={(event) => set({ code: event.target.value })}
              />
            </FormField>
            <FormField
              id="cat-en"
              label={t("nameEnglish")}
              error={touched ? nameProblem(form.nameEn) : undefined}
            >
              <Input
                id="cat-en"
                value={form.nameEn}
                maxLength={120}
                onChange={(event) => set({ nameEn: event.target.value })}
              />
            </FormField>
            <FormField
              id="cat-te"
              label={t("nameTelugu")}
              error={touched ? nameProblem(form.nameTe) : undefined}
            >
              <Input
                id="cat-te"
                lang="te"
                value={form.nameTe}
                maxLength={120}
                onChange={(event) => set({ nameTe: event.target.value })}
              />
            </FormField>
            {config.extraFields?.(form, set, editing === "new")}
          </div>
          {sortProblem && touched && (
            <p role="alert" className="field-error">
              {sortProblem}
            </p>
          )}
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
      <DataTable columns={columns} rows={query.data} empty={config.emptyLabel} />
    </>
  );
}

const sortField = (form: CatalogForm, set: (patch: Partial<CatalogForm>) => void) => (
  <SortOrderField value={form.sortOrder} onChange={(sortOrder) => set({ sortOrder })} />
);
function SortOrderField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { t } = useTranslation();
  return (
    <FormField id="cat-sort" label={t("masterSort")} hint={t("masterSortHint")}>
      <Input
        id="cat-sort"
        inputMode="numeric"
        value={value}
        maxLength={4}
        onChange={(event) => onChange(event.target.value.replace(/\D/g, ""))}
      />
    </FormField>
  );
}
const sortOf = (form: CatalogForm) => (form.sortOrder === "" ? undefined : Number(form.sortOrder));

export function CropsPage() {
  const { t } = useTranslation();
  return (
    <CatalogPage<CropRow>
      config={{
        queryKey: "crops",
        load: masterAdminApi.crops,
        title: t("mastersTabCrops"),
        help: t("cropsHelp"),
        addLabel: t("cropAdd"),
        editLabel: t("cropEdit"),
        emptyLabel: t("cropsEmpty"),
        toForm: (r) => ({ ...emptyForm, code: r.code, nameEn: r.nameEn, nameTe: r.nameTe }),
        create: (f) =>
          masterAdminApi.createCrop({ code: f.code, nameEn: f.nameEn, nameTe: f.nameTe }),
        update: (r, f) => masterAdminApi.updateCrop(r.id, { nameEn: f.nameEn, nameTe: f.nameTe }),
        setActive: (r, isActive) => masterAdminApi.updateCrop(r.id, { isActive }),
      }}
    />
  );
}

export function OperationsPage() {
  const { t } = useTranslation();
  return (
    <CatalogPage<OperationRow>
      config={{
        queryKey: "operations",
        load: masterAdminApi.operations,
        title: t("mastersTabOperations"),
        help: t("operationsHelp"),
        addLabel: t("operationAdd"),
        editLabel: t("operationEdit"),
        emptyLabel: t("operationsEmpty"),
        extraColumns: [
          {
            key: "basis",
            header: "pricingBasis",
            render: (r) => t("basis_" + r.defaultPricingBasis),
          },
        ],
        extraFields: (form, set) => (
          <FormField id="cat-basis" label={t("pricingBasis")}>
            <SelectField
              id="cat-basis"
              value={form.basis}
              onChange={(event) => set({ basis: event.target.value as PricingBasis })}
            >
              {pricingBases.map((b) => (
                <option key={b} value={b}>
                  {t("basis_" + b)}
                </option>
              ))}
            </SelectField>
          </FormField>
        ),
        toForm: (r) => ({
          ...emptyForm,
          code: r.code,
          nameEn: r.nameEn,
          nameTe: r.nameTe,
          basis: r.defaultPricingBasis,
        }),
        create: (f) =>
          masterAdminApi.createOperation({
            code: f.code,
            nameEn: f.nameEn,
            nameTe: f.nameTe,
            defaultPricingBasis: f.basis,
          }),
        update: (r, f) =>
          masterAdminApi.updateOperation(r.id, {
            nameEn: f.nameEn,
            nameTe: f.nameTe,
            defaultPricingBasis: f.basis,
          }),
        setActive: (r, isActive) => masterAdminApi.updateOperation(r.id, { isActive }),
      }}
    />
  );
}

type WithId<T> = T & { id: string };
export function DocumentTypesPage() {
  const { t } = useTranslation();
  return (
    <CatalogPage<WithId<DocumentTypeRow>>
      config={{
        queryKey: "document-types",
        load: async () =>
          (await masterAdminApi.documentTypes()).map((row) => ({ ...row, id: row.code })),
        title: t("mastersTabDocuments"),
        help: t("documentsHelp"),
        addLabel: t("documentAdd"),
        editLabel: t("documentEdit"),
        emptyLabel: t("documentsEmpty"),
        extraColumns: [
          { key: "scope", header: "docScope", render: (r) => t("docScope_" + r.scope) },
          { key: "sort", header: "masterSort", render: (r) => r.sortOrder },
        ],
        extraFields: (form, set, creating) => (
          <>
            <FormField
              id="cat-scope"
              label={t("docScope")}
              hint={creating ? undefined : t("masterCodeFixed")}
            >
              <SelectField
                id="cat-scope"
                value={form.scope}
                disabled={!creating}
                onChange={(event) => set({ scope: event.target.value as CatalogForm["scope"] })}
              >
                {(["PROVIDER", "EQUIPMENT"] as const).map((scope) => (
                  <option key={scope} value={scope}>
                    {t("docScope_" + scope)}
                  </option>
                ))}
              </SelectField>
            </FormField>
            {sortField(form, set)}
          </>
        ),
        toForm: (r) => ({
          ...emptyForm,
          code: r.code,
          nameEn: r.nameEn,
          nameTe: r.nameTe,
          scope: r.scope,
          sortOrder: String(r.sortOrder),
        }),
        create: (f) =>
          masterAdminApi.createDocumentType({
            code: f.code,
            nameEn: f.nameEn,
            nameTe: f.nameTe,
            scope: f.scope,
          }),
        update: (r, f) =>
          masterAdminApi.updateDocumentType(r.code, {
            nameEn: f.nameEn,
            nameTe: f.nameTe,
            sortOrder: sortOf(f),
          }),
        setActive: (r, isActive) => masterAdminApi.updateDocumentType(r.code, { isActive }),
      }}
    />
  );
}

export function RejectionReasonsPage() {
  const { t } = useTranslation();
  return (
    <CatalogPage<WithId<RejectionReasonRow>>
      config={{
        queryKey: "rejection-reasons",
        load: async () =>
          (await masterAdminApi.rejectionReasons()).map((row) => ({ ...row, id: row.code })),
        title: t("mastersTabReasons"),
        help: t("reasonsHelp"),
        addLabel: t("reasonAdd"),
        editLabel: t("reasonEdit"),
        emptyLabel: t("reasonsEmpty"),
        extraColumns: [{ key: "sort", header: "masterSort", render: (r) => r.sortOrder }],
        extraFields: (form, set) => sortField(form, set),
        toForm: (r) => ({
          ...emptyForm,
          code: r.code,
          nameEn: r.nameEn,
          nameTe: r.nameTe,
          sortOrder: String(r.sortOrder),
        }),
        create: (f) =>
          masterAdminApi.createRejectionReason({
            code: f.code,
            nameEn: f.nameEn,
            nameTe: f.nameTe,
          }),
        update: (r, f) =>
          masterAdminApi.updateRejectionReason(r.code, {
            nameEn: f.nameEn,
            nameTe: f.nameTe,
            sortOrder: sortOf(f),
          }),
        setActive: (r, isActive) => masterAdminApi.updateRejectionReason(r.code, { isActive }),
      }}
    />
  );
}
