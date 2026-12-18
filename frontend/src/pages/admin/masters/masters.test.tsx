import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, expect, test, vi } from "vitest";
import { masterAdminApi } from "@/api/master-admin.api";
import { setLanguage } from "@/config/i18n";
import { CategoriesPage } from "./CategoriesPage";
import { DocumentTypesPage, OperationsPage } from "./CatalogPages";
import { DistrictsPage, MandalsPage } from "./GeographyPages";

vi.mock("@/api/master-admin.api", () => ({
  masterAdminApi: {
    districts: vi.fn(),
    createDistrict: vi.fn(),
    updateDistrict: vi.fn(),
    mandals: vi.fn(),
    createMandal: vi.fn(),
    updateMandal: vi.fn(),
    importGeography: vi.fn(),
    importGeographyWorkbook: vi.fn(),
    geographyWorkbookTemplate: vi.fn(),
    operations: vi.fn(),
    createOperation: vi.fn(),
    updateOperation: vi.fn(),
    documentTypes: vi.fn(),
    createDocumentType: vi.fn(),
    updateDocumentType: vi.fn(),
    categories: vi.fn(),
    createCategory: vi.fn(),
    updateCategory: vi.fn(),
  },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const api = vi.mocked(masterAdminApi);
const district = {
  id: "d1",
  lgdCode: "101",
  nameEn: "Adilabad",
  nameTe: "ఆదిలాబాద్",
  isActive: true,
  mandalCount: 2,
  villageCount: 9,
};
const operation = {
  id: "o1",
  code: "PLOUGHING",
  nameEn: "Ploughing",
  nameTe: "దుక్కి",
  isActive: true,
  defaultPricingBasis: "ACRE" as const,
};
const idProof = {
  code: "ID_PROOF",
  nameEn: "ID proof",
  nameTe: "గుర్తింపు",
  scope: "PROVIDER" as const,
  sortOrder: 1,
  isActive: true,
};
beforeEach(async () => {
  await setLanguage("en");
  vi.resetAllMocks();
  api.districts.mockResolvedValue([district]);
  api.operations.mockResolvedValue([operation]);
  api.documentTypes.mockResolvedValue([idProof]);
  api.categories.mockResolvedValue([]);
});
const renderAt = (path: string, route: string, element: React.ReactNode) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path={route} element={element} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );

test("lists districts with counts and links to their mandals", async () => {
  renderAt("/g", "/g", <DistrictsPage />);
  const link = await screen.findByRole("link", { name: "Adilabad" });
  expect(link).toHaveAttribute("href", "/admin/masters/geography/d1");
  expect(screen.getByRole("cell", { name: "9" })).toBeInTheDocument();
});
test("checks the form, then adds a district", async () => {
  api.createDistrict.mockResolvedValue(district);
  const user = userEvent.setup();
  renderAt("/g", "/g", <DistrictsPage />);
  await screen.findByRole("link", { name: "Adilabad" });
  await user.click(screen.getByRole("button", { name: "Add district" }));
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  expect(api.createDistrict).not.toHaveBeenCalled();
  expect(screen.getAllByRole("alert")[0]).toHaveTextContent(/Letters and digits only/);
  await user.type(screen.getByLabelText("LGD code"), "102");
  await user.type(screen.getByLabelText("Name (English)"), " Karimnagar ");
  await user.type(screen.getByLabelText("Name (Telugu)"), "కరీంనగర్");
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() =>
    expect(api.createDistrict).toHaveBeenCalledWith({
      lgdCode: "102",
      nameEn: "Karimnagar",
      nameTe: "కరీంనగర్",
    }),
  );
});
test("shows the server's message when the code is already used", async () => {
  api.createDistrict.mockRejectedValue(
    Object.assign(new Error("conflict"), {
      isAxiosError: true,
      response: { status: 409, data: { code: "LGD_CODE_TAKEN" } },
    }),
  );
  const user = userEvent.setup();
  renderAt("/g", "/g", <DistrictsPage />);
  await screen.findByRole("link", { name: "Adilabad" });
  await user.click(screen.getByRole("button", { name: "Add district" }));
  await user.type(screen.getByLabelText("LGD code"), "101");
  await user.type(screen.getByLabelText("Name (English)"), "Again");
  await user.type(screen.getByLabelText("Name (Telugu)"), "మళ్లీ");
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  expect(await screen.findByText("That LGD code is already used.")).toBeInTheDocument();
});
test("deactivating a district asks first", async () => {
  api.updateDistrict.mockResolvedValue(district);
  const user = userEvent.setup();
  renderAt("/g", "/g", <DistrictsPage />);
  await user.click(await screen.findByRole("button", { name: "Deactivate" }));
  expect(api.updateDistrict).not.toHaveBeenCalled();
  const dialog = await screen.findByRole("alertdialog");
  await user.click(within(dialog).getByRole("button", { name: "Deactivate" }));
  await waitFor(() => expect(api.updateDistrict).toHaveBeenCalledWith("d1", { isActive: false }));
});
test("the import button needs a file and sends its text", async () => {
  api.importGeography.mockResolvedValue({
    districts: 1,
    mandals: 1,
    villages: 1,
    created: { districts: 1, mandals: 1, villages: 1 },
  });
  const user = userEvent.setup();
  renderAt("/g", "/g", <DistrictsPage />);
  await screen.findByRole("link", { name: "Adilabad" });
  expect(screen.getByRole("button", { name: "Import file" })).toBeDisabled();
  const csv = "district_lgd,district_en\n101,A\n";
  await user.upload(
    screen.getByLabelText("CSV file"),
    new File([csv], "geo.csv", { type: "text/csv" }),
  );
  expect(await screen.findByText("1 rows found in the file.")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Import file" }));
  await waitFor(() => expect(api.importGeography).toHaveBeenCalledWith(csv));
  expect(await screen.findByText(/Import complete/)).toBeInTheDocument();
});
test("uploads separate Excel files with their selected parents", async () => {
  api.importGeographyWorkbook.mockResolvedValue({ created: 1, updated: 0, unchanged: 0 });
  api.mandals.mockResolvedValue({
    district,
    items: [
      { id: "m1", lgdCode: "1001", nameEn: "Boath", nameTe: "బోథ్", isActive: true, villageCount: 4 },
    ],
  });
  const user = userEvent.setup();
  renderAt("/g", "/g", <DistrictsPage />);
  const excel = screen.getByRole("region", { name: "Import from Excel" });
  const submit = within(excel).getByRole("button", { name: "Upload Excel file" });
  const file = new File(["test workbook"], "locations.xlsx");
  const upload = () => user.upload(within(excel).getByLabelText("Excel file"), file);

  await upload();
  await user.click(submit);
  await waitFor(() =>
    expect(api.importGeographyWorkbook).toHaveBeenCalledWith("districts", file, undefined),
  );
  expect(await within(excel).findByRole("status")).toHaveTextContent("Added 1");

  await user.click(within(excel).getByRole("button", { name: "Import mandals" }));
  await upload();
  expect(submit).toBeDisabled();
  await user.selectOptions(within(excel).getByLabelText("District"), district.id);
  await user.click(submit);
  await waitFor(() =>
    expect(api.importGeographyWorkbook).toHaveBeenCalledWith("mandals", file, district.id),
  );
  await within(excel).findByText(/already matched 0/);

  await user.click(within(excel).getByRole("button", { name: "Import villages" }));
  await upload();
  await user.selectOptions(within(excel).getByLabelText("District"), district.id);
  const mandal = within(excel).getByLabelText("Mandal");
  await within(excel).findByRole("option", { name: "Boath (1001)" });
  expect(submit).toBeDisabled();
  await user.selectOptions(mandal, "m1");
  await user.click(submit);
  await waitFor(() =>
    expect(api.importGeographyWorkbook).toHaveBeenCalledWith("villages", file, "m1"),
  );
  await within(excel).findByText(/already matched 0/);

  await user.click(
    within(excel).getByRole("checkbox", { name: "Use worksheet names to assign parents" }),
  );
  expect(within(excel).queryByLabelText("Mandal")).not.toBeInTheDocument();
  await user.click(submit);
  await waitFor(() =>
    expect(api.importGeographyWorkbook).toHaveBeenCalledWith("villages", file, undefined),
  );
});
test("mandals page shows the district in its heading and breadcrumb", async () => {
  api.mandals.mockResolvedValue({
    district,
    items: [
      { id: "m1", lgdCode: "1001", nameEn: "Boath", nameTe: "బోథ్", isActive: true, villageCount: 4 },
    ],
  });
  renderAt("/g/d1", "/g/:districtId", <MandalsPage />);
  expect(await screen.findByRole("heading", { name: "Mandals in Adilabad" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Boath" })).toHaveAttribute(
    "href",
    "/admin/masters/geography/d1/m1",
  );
  expect(screen.getByRole("link", { name: "Districts" })).toBeInTheDocument();
});
test("adds an operation with its pricing basis", async () => {
  api.createOperation.mockResolvedValue(operation);
  const user = userEvent.setup();
  renderAt("/o", "/o", <OperationsPage />);
  await screen.findByRole("cell", { name: "PLOUGHING" });
  await user.click(screen.getByRole("button", { name: "Add operation" }));
  await user.type(screen.getByLabelText("Code"), "sowing");
  await user.type(screen.getByLabelText("Name (English)"), "Sowing");
  await user.type(screen.getByLabelText("Name (Telugu)"), "విత్తనం");
  await user.selectOptions(screen.getByLabelText("Charged per"), "HOUR");
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() =>
    expect(api.createOperation).toHaveBeenCalledWith({
      code: "SOWING",
      nameEn: "Sowing",
      nameTe: "విత్తనం",
      defaultPricingBasis: "HOUR",
    }),
  );
});
test("a document type the app needs cannot be deactivated", async () => {
  renderAt("/d", "/d", <DocumentTypesPage />);
  await screen.findByRole("cell", { name: "ID_PROOF" });
  expect(screen.queryByRole("button", { name: "Deactivate" })).not.toBeInTheDocument();
  expect(screen.getByText("Required by the app")).toBeInTheDocument();
});
test("a category needs at least one operation, then saves the choices", async () => {
  api.createCategory.mockResolvedValue({
    id: "c1",
    code: "SPRAYER",
    nameEn: "Sprayer",
    nameTe: "స్ప్రేయర్",
    isActive: true,
    requiresPilotLicence: false,
    sortOrder: 1,
    operationIds: ["o1"],
    documentTypeCodes: ["ID_PROOF"],
  });
  const user = userEvent.setup();
  renderAt("/c", "/c", <CategoriesPage />);
  await user.click(await screen.findByRole("button", { name: "Add category" }));
  await user.type(screen.getByLabelText("Code"), "sprayer");
  await user.type(screen.getByLabelText("Name (English)"), "Sprayer");
  await user.type(screen.getByLabelText("Name (Telugu)"), "స్ప్రేయర్");
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  expect(await screen.findByText("Choose at least one operation.")).toBeInTheDocument();
  expect(api.createCategory).not.toHaveBeenCalled();
  await user.click(screen.getByRole("checkbox", { name: "Ploughing" }));
  await user.click(screen.getByRole("checkbox", { name: /ID proof/ }));
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() =>
    expect(api.createCategory).toHaveBeenCalledWith({
      code: "SPRAYER",
      nameEn: "Sprayer",
      nameTe: "స్ప్రేయర్",
      requiresPilotLicence: false,
      operationIds: ["o1"],
      documentTypeCodes: ["ID_PROOF"],
    }),
  );
});
