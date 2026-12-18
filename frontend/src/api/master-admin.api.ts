import type { ApiResponse } from "@/types/auth";
import type { PricingBasis } from "@/types/equipment";
import { api } from "./axios";

/** Administration of the master lists (/admin/masters), for settings.manage. */
export interface GeoRow {
  id: string;
  lgdCode: string;
  nameEn: string;
  nameTe: string;
  isActive: boolean;
}
export interface DistrictRow extends GeoRow {
  mandalCount: number;
  villageCount: number;
}
export interface MandalRow extends GeoRow {
  villageCount: number;
}
export type GeoCreate = Pick<GeoRow, "lgdCode" | "nameEn" | "nameTe">;
export type GeoUpdate = Partial<Pick<GeoRow, "nameEn" | "nameTe" | "isActive">>;
export interface GeoImportResult {
  districts: number;
  mandals: number;
  villages: number;
  created: { districts: number; mandals: number; villages: number };
}
export type GeoWorkbookLevel = "districts" | "mandals" | "villages";
export interface GeoWorkbookResult {
  created: number;
  updated: number;
  unchanged: number;
}

export interface CropRow {
  id: string;
  code: string;
  nameEn: string;
  nameTe: string;
  isActive: boolean;
}
export interface OperationRow extends CropRow {
  defaultPricingBasis: PricingBasis;
}
export interface DocumentTypeRow {
  code: string;
  nameEn: string;
  nameTe: string;
  scope: "PROVIDER" | "EQUIPMENT";
  sortOrder: number;
  isActive: boolean;
}
export interface RejectionReasonRow {
  code: string;
  nameEn: string;
  nameTe: string;
  sortOrder: number;
  isActive: boolean;
}
export interface CategoryRow extends CropRow {
  requiresPilotLicence: boolean;
  sortOrder: number;
  operationIds: string[];
  documentTypeCodes: string[];
}
export interface CategoryCreate {
  code: string;
  nameEn: string;
  nameTe: string;
  requiresPilotLicence: boolean;
  operationIds: string[];
  documentTypeCodes: string[];
}
export type CategoryUpdate = Partial<
  Pick<CategoryRow, "nameEn" | "nameTe" | "requiresPilotLicence" | "isActive"> & {
    operationIds: string[];
    documentTypeCodes: string[];
  }
>;

const base = "/admin/masters";
const get = async <T>(path: string) => (await api.get<ApiResponse<T>>(base + path)).data.data;
const post = async <T>(path: string, body: unknown) =>
  (await api.post<ApiResponse<T>>(base + path, body)).data.data;
const patch = async <T>(path: string, body: unknown) =>
  (await api.patch<ApiResponse<T>>(base + path, body)).data.data;

export const masterAdminApi = {
  districts: () => get<DistrictRow[]>("/geography/districts"),
  createDistrict: (body: GeoCreate) => post<DistrictRow>("/geography/districts", body),
  updateDistrict: (id: string, body: GeoUpdate) =>
    patch<GeoRow>("/geography/districts/" + id, body),
  mandals: (districtId: string) =>
    get<{ district: GeoRow; items: MandalRow[] }>(`/geography/districts/${districtId}/mandals`),
  createMandal: (districtId: string, body: GeoCreate) =>
    post<MandalRow>(`/geography/districts/${districtId}/mandals`, body),
  updateMandal: (id: string, body: GeoUpdate) => patch<GeoRow>("/geography/mandals/" + id, body),
  villages: (mandalId: string) =>
    get<{ mandal: GeoRow & { district: GeoRow }; items: GeoRow[] }>(
      `/geography/mandals/${mandalId}/villages`,
    ),
  createVillage: (mandalId: string, body: GeoCreate) =>
    post<GeoRow>(`/geography/mandals/${mandalId}/villages`, body),
  updateVillage: (id: string, body: GeoUpdate) => patch<GeoRow>("/geography/villages/" + id, body),
  /** Sends the file's text as the body; a whole state can take a minute, so the timeout is longer. */
  importGeography: async (csv: string) =>
    (
      await api.post<ApiResponse<GeoImportResult>>(base + "/geography/import", csv, {
        headers: { "Content-Type": "text/csv" },
        timeout: 180_000,
        transformRequest: [(data: unknown) => data],
      })
    ).data.data,
  importGeographyWorkbook: async (level: GeoWorkbookLevel, file: File, parentId?: string) =>
    (
      await api.post<ApiResponse<GeoWorkbookResult>>(base + "/geography/excel/" + level, file, {
        headers: {
          "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        },
        params: { parentId },
        timeout: 180_000,
      })
    ).data.data,
  geographyWorkbookTemplate: async (level: GeoWorkbookLevel) =>
    (
      await api.get<Blob>(base + "/geography/excel/" + level + "/template", {
        responseType: "blob",
      })
    ).data,

  crops: () => get<CropRow[]>("/crops"),
  createCrop: (body: Pick<CropRow, "code" | "nameEn" | "nameTe">) => post<CropRow>("/crops", body),
  updateCrop: (id: string, body: Partial<Pick<CropRow, "nameEn" | "nameTe" | "isActive">>) =>
    patch<CropRow>("/crops/" + id, body),

  operations: () => get<OperationRow[]>("/operations"),
  createOperation: (
    body: Pick<OperationRow, "code" | "nameEn" | "nameTe" | "defaultPricingBasis">,
  ) => post<OperationRow>("/operations", body),
  updateOperation: (
    id: string,
    body: Partial<Pick<OperationRow, "nameEn" | "nameTe" | "defaultPricingBasis" | "isActive">>,
  ) => patch<OperationRow>("/operations/" + id, body),

  documentTypes: () => get<DocumentTypeRow[]>("/document-types"),
  createDocumentType: (body: Pick<DocumentTypeRow, "code" | "nameEn" | "nameTe" | "scope">) =>
    post<DocumentTypeRow>("/document-types", body),
  updateDocumentType: (
    code: string,
    body: Partial<Pick<DocumentTypeRow, "nameEn" | "nameTe" | "sortOrder" | "isActive">>,
  ) => patch<DocumentTypeRow>("/document-types/" + code, body),

  rejectionReasons: () => get<RejectionReasonRow[]>("/rejection-reasons"),
  createRejectionReason: (body: Pick<RejectionReasonRow, "code" | "nameEn" | "nameTe">) =>
    post<RejectionReasonRow>("/rejection-reasons", body),
  updateRejectionReason: (
    code: string,
    body: Partial<Pick<RejectionReasonRow, "nameEn" | "nameTe" | "sortOrder" | "isActive">>,
  ) => patch<RejectionReasonRow>("/rejection-reasons/" + code, body),

  categories: () => get<CategoryRow[]>("/categories"),
  createCategory: (body: CategoryCreate) => post<CategoryRow>("/categories", body),
  updateCategory: (id: string, body: CategoryUpdate) =>
    patch<CategoryRow>("/categories/" + id, body),
};
