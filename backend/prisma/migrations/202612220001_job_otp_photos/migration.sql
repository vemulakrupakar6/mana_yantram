-- Job photos are a new kind of stored file.
ALTER TYPE "FileBucket" ADD VALUE 'JOB_PHOTO';

-- Sensitive request fingerprints are keyed HMACs; the key id allows rotation (null = plain SHA-256).
ALTER TABLE "idempotency_keys" ADD COLUMN "fingerprint_key_id" VARCHAR(16);

CREATE TYPE "JobOtpPurpose" AS ENUM ('START', 'COMPLETE');
CREATE TYPE "JobPhotoKind" AS ENUM ('BEFORE', 'AFTER');

CREATE TABLE "job_otps" (
    "booking_id" UUID NOT NULL,
    "purpose" "JobOtpPurpose" NOT NULL,
    "code_mac" CHAR(64) NOT NULL,
    "key_id" VARCHAR(16) NOT NULL,
    "issued_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "consumed_at" TIMESTAMPTZ(3),
    CONSTRAINT "job_otps_pkey" PRIMARY KEY ("booking_id", "purpose"),
    CONSTRAINT "job_otps_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "job_otps_attempts_check" CHECK ("attempts" >= 0)
);

CREATE TABLE "job_photos" (
    "file_id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "kind" "JobPhotoKind" NOT NULL,
    "sort_order" INTEGER NOT NULL,
    CONSTRAINT "job_photos_pkey" PRIMARY KEY ("file_id"),
    CONSTRAINT "job_photos_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "job_photos_file_id_fkey" FOREIGN KEY ("file_id") REFERENCES "files"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "job_photos_booking_id_kind_sort_order_idx" ON "job_photos"("booking_id", "kind", "sort_order");
