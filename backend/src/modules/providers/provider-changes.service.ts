import { Prisma, type Provider, type ProviderChangeRequest } from "@prisma/client";
import { z } from "zod";
import { AppError } from "../../common/errors/app-error.js";
import { database } from "../../config/database.js";
import { audit } from "../auth/auth.repository.js";
import type { RequestDetails, UserSummary } from "../auth/auth.types.js";
import { attachFile, detachAndDelete, present as presentFile } from "../files/files.service.js";
import { assertLocationHierarchy } from "../masters/location.js";
import { assertInJurisdiction } from "../rbac/jurisdiction.js";
import { lockOwnProvider, requiredDocumentsFor } from "./providers.repository.js";
import { providerProfilePatchSchema, type ProviderProfilePatch } from "./providers.schema.js";

type Tx = Prisma.TransactionClient;

const bankDetailsSchema = z.object({
  holderName: z.string(),
  accountNoEnc: z.string(),
  accountNoLast4: z.string(),
  ifsc: z.string(),
  bankName: z.string().nullable(),
  branchName: z.string().nullable(),
});
export type BankDetails = z.infer<typeof bankDetailsSchema>;
export const maskAccount = (last4: string) => "XXXXXX" + last4;

const readProfile = (request: ProviderChangeRequest): ProviderProfilePatch =>
  request.profile ? providerProfilePatchSchema.parse(request.profile) : {};
export const readBank = (request: ProviderChangeRequest) =>
  request.bankAccount ? bankDetailsSchema.parse(request.bankAccount) : null;

const conflict = (message: string) => new AppError(409, "INVALID_STATE", message);
const names = { id: true, lgdCode: true, nameEn: true, nameTe: true } as const;

export async function changeRequestFor(providerId: string, submittedOnly = false) {
  const request = await database.providerChangeRequest.findUnique({
    where: { providerId, status: submittedOnly ? "SUBMITTED" : undefined },
    include: { documents: { include: { file: true, documentType: true } } },
  });
  if (!request) return null;
  const profile = readProfile(request);
  const bank = readBank(request);
  const [district, mandal, village] = await Promise.all([
    profile.districtId &&
      database.district.findUnique({ where: { id: profile.districtId }, select: names }),
    profile.mandalId &&
      database.mandal.findUnique({ where: { id: profile.mandalId }, select: names }),
    profile.villageId &&
      database.village.findUnique({ where: { id: profile.villageId }, select: names }),
  ]);
  return {
    id: request.id,
    status: request.status,
    revision: request.revision,
    remarks: request.remarks,
    submittedAt: request.submittedAt,
    profile,
    location: district && mandal && village ? { district, mandal, village } : null,
    bankAccount: bank && {
      holderName: bank.holderName,
      accountNumber: maskAccount(bank.accountNoLast4),
      ifsc: bank.ifsc,
      bankName: bank.bankName,
      branchName: bank.branchName,
      status: "PENDING" as const,
      remarks: null,
    },
    documents: request.documents.map((doc) => ({
      documentTypeCode: doc.documentTypeCode,
      nameEn: doc.documentType.nameEn,
      nameTe: doc.documentType.nameTe,
      file: doc.file && presentFile(doc.file),
    })),
  };
}

// Every mutation takes the provider row lock before reading or writing its request.
async function editableRequest(tx: Tx, providerId: string) {
  const existing = await tx.providerChangeRequest.findUnique({ where: { providerId } });
  if (existing?.status === "SUBMITTED") throw conflict("Your changes are already under review.");
  return existing ?? tx.providerChangeRequest.create({ data: { providerId } });
}

export async function validateProfileUpdate(
  tx: Tx,
  provider: Provider,
  input: ProviderProfilePatch,
) {
  const type = input.type ?? provider.type;
  const registration =
    input.registrationNo === undefined ? provider.registrationNo : input.registrationNo;
  if (type !== "INDIVIDUAL" && !registration)
    throw new AppError(422, "VALIDATION_ERROR", "Validation failed.", [
      {
        field: "registrationNo",
        message: "A registration number is required for this provider type.",
      },
    ]);
  if (input.districtId && input.mandalId && input.villageId)
    await assertLocationHierarchy(tx, {
      districtId: input.districtId,
      mandalId: input.mandalId,
      villageId: input.villageId,
    });
}

export async function stageProfile(tx: Tx, provider: Provider, input: ProviderProfilePatch) {
  const request = await editableRequest(tx, provider.id);
  const merged = { ...readProfile(request), ...input };
  await validateProfileUpdate(tx, provider, merged);
  const locationChanged =
    (merged.districtId !== undefined && merged.districtId !== provider.districtId) ||
    (merged.mandalId !== undefined && merged.mandalId !== provider.mandalId) ||
    (merged.villageId !== undefined && merged.villageId !== provider.villageId);
  const changes = Object.fromEntries(
    Object.entries(merged).filter(([key, value]) => {
      if (key === "districtId" || key === "mandalId" || key === "villageId") return locationChanged;
      if (key === "baseLatitude" || key === "baseLongitude") return value !== Number(provider[key]);
      return value !== provider[key as keyof ProviderProfilePatch];
    }),
  );
  if (Object.keys(changes).length || request.profile)
    await tx.providerChangeRequest.update({
      where: { id: request.id },
      data: { profile: Object.keys(changes).length ? changes : Prisma.DbNull },
    });
  if (!Object.keys(changes).length && request.status === "DRAFT" && !request.bankAccount)
    await tx.providerChangeRequest.deleteMany({
      where: { id: request.id, documents: { none: {} } },
    });
}

export async function stageBank(tx: Tx, providerId: string, data: BankDetails) {
  const request = await editableRequest(tx, providerId);
  await tx.providerChangeRequest.update({ where: { id: request.id }, data: { bankAccount: data } });
}

export async function stageDocument(
  tx: Tx,
  providerId: string,
  userId: string,
  documentTypeCode: string,
  fileId: string | null,
) {
  const request = await editableRequest(tx, providerId);
  const key = { requestId: request.id, documentTypeCode };
  const previous = await tx.providerChangeDocument.findUnique({
    where: { requestId_documentTypeCode: key },
  });
  if (previous && previous.fileId === fileId) return;
  if (fileId)
    await attachFile(tx, {
      fileId,
      userId,
      bucket: "DOCUMENT",
      entityType: "provider-change",
      entityId: request.id,
    });
  if (previous?.fileId) await detachAndDelete(tx, previous.fileId);
  await tx.providerChangeDocument.upsert({
    where: { requestId_documentTypeCode: key },
    create: { ...key, fileId },
    update: { fileId },
  });
}

function changeAudit(
  tx: Tx,
  details: RequestDetails,
  userId: string,
  request: ProviderChangeRequest,
  action: "SUBMITTED" | "RETURNED" | "APPROVED" | "DISCARDED",
  remarks?: string,
) {
  return audit(tx, details, "PROVIDER_CHANGES_" + action, userId, {
    entityType: "provider",
    entityId: request.providerId,
    metadata: {
      changeRequestId: request.id,
      revision: request.revision,
      ...(remarks ? { remarks } : {}),
    },
  });
}

async function validateDocuments(
  tx: Tx,
  provider: Provider,
  profile: ProviderProfilePatch,
  changes: { documentTypeCode: string; fileId: string | null }[],
) {
  const type = profile.type ?? provider.type;
  if (type === provider.type && changes.every((doc) => doc.fileId)) return;
  const required = await requiredDocumentsFor({ id: provider.id, type }, tx);
  const removed = new Set(changes.filter((doc) => !doc.fileId).map((doc) => doc.documentTypeCode));
  const missing = required.filter((doc) => !doc.equipmentId && removed.has(doc.documentTypeCode));
  if (
    provider.type === "INDIVIDUAL" &&
    type !== "INDIVIDUAL" &&
    !changes.some((doc) => doc.documentTypeCode === "REGISTRATION_CERTIFICATE" && doc.fileId) &&
    !removed.has("REGISTRATION_CERTIFICATE")
  ) {
    const certificate = await tx.providerDocument.findFirst({
      where: {
        providerId: provider.id,
        equipmentId: null,
        documentTypeCode: "REGISTRATION_CERTIFICATE",
        status: "ACCEPTED",
      },
    });
    if (!certificate)
      throw new AppError(
        422,
        "APPLICATION_INCOMPLETE",
        "Upload the registration certificate before submitting.",
      );
  }
  if (missing.length)
    throw new AppError(
      422,
      "APPLICATION_INCOMPLETE",
      "A required document must be replaced before submitting.",
      missing.map((doc) => ({ field: "documents", message: doc.documentTypeCode })),
    );
}

export async function submitChanges(user: UserSummary, details: RequestDetails) {
  const providerId = await database.$transaction(async (tx) => {
    const provider = await lockOwnProvider(tx, user.id);
    if (provider.status !== "APPROVED")
      throw conflict("Only approved providers can submit profile changes.");
    const request = await tx.providerChangeRequest.findUnique({
      where: { providerId: provider.id },
      include: { documents: true },
    });
    if (!request || (!request.profile && !request.bankAccount && !request.documents.length))
      throw conflict("Save at least one change before submitting.");
    if (request.status === "SUBMITTED") throw conflict("Your changes are already under review.");
    const profile = readProfile(request);
    await validateProfileUpdate(tx, provider, profile);
    await validateDocuments(tx, provider, profile, request.documents);
    const submitted = await tx.providerChangeRequest.update({
      where: { id: request.id },
      data: {
        status: "SUBMITTED",
        submittedAt: new Date(),
        revision: { increment: 1 },
        remarks: null,
      },
    });
    await changeAudit(tx, details, user.id, submitted, "SUBMITTED");
    return provider.id;
  });
  return changeRequestFor(providerId);
}

export async function discardChanges(user: UserSummary, details: RequestDetails) {
  await database.$transaction(async (tx) => {
    const provider = await lockOwnProvider(tx, user.id);
    const request = await tx.providerChangeRequest.findUnique({
      where: { providerId: provider.id },
      include: { documents: true },
    });
    if (!request) return;
    if (request.status === "SUBMITTED") throw conflict("Your changes are already under review.");
    for (const doc of request.documents) {
      if (doc.fileId) await detachAndDelete(tx, doc.fileId);
    }
    await tx.providerChangeRequest.delete({ where: { id: request.id } });
    await changeAudit(tx, details, user.id, request, "DISCARDED");
  });
}

export async function submittedRequest(tx: Tx, provider: Provider, id: string, revision: number) {
  const request = await tx.providerChangeRequest.findUnique({
    where: { providerId: provider.id },
    include: { documents: true },
  });
  if (
    provider.status !== "APPROVED" ||
    !request ||
    request.id !== id ||
    request.revision !== revision ||
    request.status !== "SUBMITTED"
  )
    throw conflict("This change request is no longer available for review. Refresh the page.");
  return request;
}

export async function decideChanges(
  tx: Tx,
  provider: Provider,
  user: UserSummary,
  id: string,
  input: { action: "APPROVE" | "RETURN"; remarks?: string; revision: number },
  details: RequestDetails,
) {
  const request = await submittedRequest(tx, provider, id, input.revision);
  if (input.action === "RETURN") {
    await tx.providerChangeRequest.update({
      where: { id },
      data: { status: "RETURNED", remarks: input.remarks },
    });
    await changeAudit(tx, details, user.id, request, "RETURNED", input.remarks);
    return;
  }

  const profile = readProfile(request);
  assertInJurisdiction(user, {
    districtId: profile.districtId ?? provider.districtId,
    mandalId: profile.mandalId ?? provider.mandalId,
  });
  await validateProfileUpdate(tx, provider, profile);
  await validateDocuments(tx, provider, profile, request.documents);
  if (request.profile) await tx.provider.update({ where: { id: provider.id }, data: profile });
  const reviewed = {
    status: "ACCEPTED" as const,
    remarks: null,
    reviewedById: user.id,
    reviewedAt: new Date(),
  };
  const bank = readBank(request);
  if (bank)
    await tx.providerBankAccount.upsert({
      where: { providerId: provider.id },
      create: { providerId: provider.id, ...bank, ...reviewed },
      update: { ...bank, ...reviewed },
    });
  for (const { documentTypeCode, fileId } of request.documents) {
    const existing = await tx.providerDocument.findFirst({
      where: { providerId: provider.id, equipmentId: null, documentTypeCode },
    });
    if (fileId) {
      await tx.storedFile.update({
        where: { id: fileId },
        data: { entityType: "provider", entityId: provider.id },
      });
      if (existing)
        await tx.providerDocument.update({
          where: { id: existing.id },
          data: { fileId, ...reviewed },
        });
      else
        await tx.providerDocument.create({
          data: { providerId: provider.id, documentTypeCode, fileId, ...reviewed },
        });
    } else if (existing) {
      await tx.providerDocument.delete({ where: { id: existing.id } });
    }
    if (existing) await detachAndDelete(tx, existing.fileId);
  }
  await tx.providerChangeRequest.delete({ where: { id } });
  await changeAudit(tx, details, user.id, request, "APPROVED", input.remarks);
}
