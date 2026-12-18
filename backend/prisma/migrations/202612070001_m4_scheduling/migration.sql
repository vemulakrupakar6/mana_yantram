-- M4 P4: reschedule requests.

-- CreateEnum
CREATE TYPE "RescheduleStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'WITHDRAWN');

-- CreateTable
CREATE TABLE "booking_reschedules" (
    "id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "requested_by_role" "BookingActor" NOT NULL,
    "requested_by_user_id" UUID NOT NULL,
    "from_date" DATE NOT NULL,
    "from_slot" "Slot" NOT NULL,
    "new_date" DATE NOT NULL,
    "new_slot" "Slot" NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "is_weather" BOOLEAN NOT NULL DEFAULT false,
    "status" "RescheduleStatus" NOT NULL DEFAULT 'PENDING',
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "responded_by_user_id" UUID,
    "responded_at" TIMESTAMPTZ(3),
    "response_note" VARCHAR(500),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "booking_reschedules_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "booking_reschedules_booking_id_created_at_idx" ON "booking_reschedules"("booking_id", "created_at");

-- CreateIndex
CREATE INDEX "booking_reschedules_status_expires_at_idx" ON "booking_reschedules"("status", "expires_at");

-- AddForeignKey
ALTER TABLE "booking_reschedules" ADD CONSTRAINT "booking_reschedules_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_reschedules" ADD CONSTRAINT "booking_reschedules_requested_by_user_id_fkey" FOREIGN KEY ("requested_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_reschedules" ADD CONSTRAINT "booking_reschedules_responded_by_user_id_fkey" FOREIGN KEY ("responded_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- One pending request per booking at a time.
CREATE UNIQUE INDEX "uq_booking_reschedule_pending" ON "booking_reschedules"("booking_id") WHERE "status" = 'PENDING';

-- A resolved request records when; a pending one has no answer yet.
ALTER TABLE "booking_reschedules" ADD CONSTRAINT "booking_reschedules_resolved_chk"
  CHECK (("status" = 'PENDING') = ("responded_at" IS NULL));
ALTER TABLE "booking_reschedules" ADD CONSTRAINT "booking_reschedules_requester_role_chk"
  CHECK ("requested_by_role" IN ('FARMER', 'PROVIDER'));
ALTER TABLE "booking_reschedules" ADD CONSTRAINT "booking_reschedules_moves_chk"
  CHECK ("new_date" <> "from_date" OR "new_slot" <> "from_slot");
