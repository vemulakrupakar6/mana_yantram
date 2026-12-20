CREATE TYPE "ProviderChangeStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'RETURNED');

CREATE TABLE "provider_change_requests" (
    "id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
    "status" "ProviderChangeStatus" NOT NULL DEFAULT 'DRAFT',
    "revision" INTEGER NOT NULL DEFAULT 0,
    "profile" JSONB,
    "bank_account" JSONB,
    "remarks" VARCHAR(500),
    "submitted_at" TIMESTAMPTZ(3),
    CONSTRAINT "provider_change_requests_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "provider_change_requests_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "providers"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "provider_change_requests_provider_id_key" ON "provider_change_requests"("provider_id");
CREATE INDEX "provider_change_requests_status_submitted_at_idx" ON "provider_change_requests"("status", "submitted_at");

CREATE TABLE "provider_change_documents" (
    "request_id" UUID NOT NULL,
    "document_type_code" VARCHAR(40) NOT NULL,
    "file_id" UUID,
    CONSTRAINT "provider_change_documents_pkey" PRIMARY KEY ("request_id", "document_type_code"),
    CONSTRAINT "provider_change_documents_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "provider_change_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "provider_change_documents_document_type_code_fkey" FOREIGN KEY ("document_type_code") REFERENCES "document_types"("code") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "provider_change_documents_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "files"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "provider_change_documents_file_id_key" ON "provider_change_documents"("file_id");
