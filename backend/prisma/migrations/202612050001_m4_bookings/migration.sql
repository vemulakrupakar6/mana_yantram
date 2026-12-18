-- Milestone 4 · P2 (bookings and acceptance). Unit reservations (job_assignments) are created here
-- rather than in P4 because acceptance must reserve a unit; P4 adds operator assignment.

-- CreateEnum
CREATE TYPE "BookingStatus" AS ENUM ('REQUESTED', 'AWAITING_ADVANCE', 'CONFIRMED', 'SCHEDULED', 'IN_PROGRESS', 'WORK_SUBMITTED', 'COMPLETED', 'CLOSED', 'DISPUTED', 'REJECTED', 'EXPIRED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('NOT_DUE', 'ADVANCE_DUE', 'ADVANCE_PAID', 'BALANCE_DUE', 'CASH_RECORDED', 'PAID', 'REFUND_PENDING', 'REFUNDED', 'PARTIALLY_REFUNDED');

-- CreateEnum
CREATE TYPE "PaymentMode" AS ENUM ('ONLINE_ADVANCE', 'CASH_ON_COMPLETION');

-- CreateEnum
CREATE TYPE "Slot" AS ENUM ('MORNING', 'AFTERNOON', 'FULL_DAY');

-- CreateEnum
CREATE TYPE "ChemicalBy" AS ENUM ('FARMER', 'PROVIDER', 'NOT_APPLICABLE');

-- CreateEnum
CREATE TYPE "BookingActor" AS ENUM ('FARMER', 'PROVIDER', 'OPERATOR', 'SYSTEM', 'ADMIN');

-- CreateEnum
CREATE TYPE "AssignmentStatus" AS ENUM ('ACTIVE', 'RELEASED');

-- CreateTable
CREATE TABLE "bookings" (
    "id" UUID NOT NULL,
    "booking_no" VARCHAR(30) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "farmer_id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
    "equipment_id" UUID NOT NULL,
    "equipment_service_id" UUID NOT NULL,
    "operation_id" UUID NOT NULL,
    "crop_id" UUID,
    "plot_id" UUID NOT NULL,
    "district_id" UUID NOT NULL,
    "mandal_id" UUID NOT NULL,
    "village_id" UUID NOT NULL,
    "plot_latitude" DECIMAL(9,6) NOT NULL,
    "plot_longitude" DECIMAL(9,6) NOT NULL,
    "plot_location" geography(Point,4326) GENERATED ALWAYS AS (ST_SetSRID(ST_MakePoint(plot_longitude::float8, plot_latitude::float8), 4326)::geography) STORED,
    "distance_m" INTEGER NOT NULL,
    "pricing_basis" "PricingBasis" NOT NULL,
    "requested_area_acres" DECIMAL(10,2) NOT NULL,
    "requested_hours" DECIMAL(6,2),
    "requested_days" INTEGER,
    "preferred_date" DATE NOT NULL,
    "slot" "Slot" NOT NULL,
    "slot_starts_at" TIMESTAMPTZ(3) NOT NULL,
    "slot_ends_at" TIMESTAMPTZ(3) NOT NULL,
    "chemical_by" "ChemicalBy" NOT NULL DEFAULT 'NOT_APPLICABLE',
    "instructions" VARCHAR(500),
    "payment_mode" "PaymentMode" NOT NULL,
    "estimate_paise" INTEGER NOT NULL,
    "adjustment_paise" INTEGER NOT NULL DEFAULT 0,
    "chemical_paise" INTEGER NOT NULL DEFAULT 0,
    "confirmed_total_paise" INTEGER,
    "advance_paise" INTEGER NOT NULL DEFAULT 0,
    "final_amount_paise" INTEGER,
    "paid_online_paise" INTEGER NOT NULL DEFAULT 0,
    "cash_collected_paise" INTEGER NOT NULL DEFAULT 0,
    "refunded_paise" INTEGER NOT NULL DEFAULT 0,
    "cancellation_fee_paise" INTEGER NOT NULL DEFAULT 0,
    "price_snapshot" JSONB NOT NULL,
    "cancellation_snapshot" JSONB NOT NULL,
    "status" "BookingStatus" NOT NULL DEFAULT 'REQUESTED',
    "payment_status" "PaymentStatus" NOT NULL DEFAULT 'NOT_DUE',
    "accept_deadline" TIMESTAMPTZ(3) NOT NULL,
    "payment_deadline" TIMESTAMPTZ(3),
    "reject_reason_code" VARCHAR(40),
    "reject_note" VARCHAR(500),
    "cancelled_by_role" "BookingActor",
    "cancel_reason" VARCHAR(500),
    "cancelled_at" TIMESTAMPTZ(3),
    "weather_waiver" BOOLEAN NOT NULL DEFAULT false,
    "dispute_reason" VARCHAR(1000),
    "actual_area_acres" DECIMAL(10,2),
    "actual_hours" DECIMAL(6,2),
    "actual_days" INTEGER,
    "work_remarks" VARCHAR(1000),
    "started_at" TIMESTAMPTZ(3),
    "work_submitted_at" TIMESTAMPTZ(3),
    "completed_at" TIMESTAMPTZ(3),
    "closed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "bookings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "booking_events" (
    "id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "action" VARCHAR(40) NOT NULL,
    "from_status" "BookingStatus",
    "to_status" "BookingStatus" NOT NULL,
    "actor_user_id" UUID,
    "actor_role" "BookingActor" NOT NULL,
    "reason" VARCHAR(1000),
    "meta" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "booking_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "booking_counters" (
    "district_id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "last_seq" INTEGER NOT NULL,

    CONSTRAINT "booking_counters_pkey" PRIMARY KEY ("district_id","day")
);

-- CreateTable
CREATE TABLE "provider_booking_stats" (
    "provider_id" UUID NOT NULL,
    "requested" INTEGER NOT NULL DEFAULT 0,
    "accepted" INTEGER NOT NULL DEFAULT 0,
    "rejected" INTEGER NOT NULL DEFAULT 0,
    "expired" INTEGER NOT NULL DEFAULT 0,
    "cancelled_by_provider" INTEGER NOT NULL DEFAULT 0,
    "completed" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "provider_booking_stats_pkey" PRIMARY KEY ("provider_id")
);

-- CreateTable
CREATE TABLE "job_assignments" (
    "id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "equipment_unit_id" UUID NOT NULL,
    "operator_id" UUID,
    "self_operated" BOOLEAN NOT NULL DEFAULT false,
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "ends_at" TIMESTAMPTZ(3) NOT NULL,
    "status" "AssignmentStatus" NOT NULL DEFAULT 'ACTIVE',
    "released_reason" VARCHAR(40),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "job_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "bookings_booking_no_key" ON "bookings"("booking_no");

-- CreateIndex
CREATE INDEX "bookings_provider_id_status_idx" ON "bookings"("provider_id", "status");

-- CreateIndex
CREATE INDEX "bookings_farmer_id_created_at_idx" ON "bookings"("farmer_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "bookings_plot_id_operation_id_preferred_date_idx" ON "bookings"("plot_id", "operation_id", "preferred_date");

-- CreateIndex
CREATE INDEX "bookings_district_id_status_preferred_date_idx" ON "bookings"("district_id", "status", "preferred_date");

-- CreateIndex
CREATE INDEX "bookings_status_accept_deadline_idx" ON "bookings"("status", "accept_deadline");

-- CreateIndex
CREATE INDEX "bookings_status_payment_deadline_idx" ON "bookings"("status", "payment_deadline");

-- CreateIndex
CREATE INDEX "bookings_preferred_date_status_idx" ON "bookings"("preferred_date", "status");

-- CreateIndex
CREATE INDEX "booking_events_booking_id_created_at_idx" ON "booking_events"("booking_id", "created_at");

-- CreateIndex
CREATE INDEX "job_assignments_booking_id_status_idx" ON "job_assignments"("booking_id", "status");

-- CreateIndex
CREATE INDEX "job_assignments_equipment_unit_id_starts_at_idx" ON "job_assignments"("equipment_unit_id", "starts_at");

-- CreateIndex
CREATE INDEX "job_assignments_operator_id_starts_at_idx" ON "job_assignments"("operator_id", "starts_at");

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_farmer_id_fkey" FOREIGN KEY ("farmer_id") REFERENCES "farmers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "providers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_equipment_id_fkey" FOREIGN KEY ("equipment_id") REFERENCES "equipment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_equipment_service_id_fkey" FOREIGN KEY ("equipment_service_id") REFERENCES "equipment_services"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_operation_id_fkey" FOREIGN KEY ("operation_id") REFERENCES "operations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_crop_id_fkey" FOREIGN KEY ("crop_id") REFERENCES "crops"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_plot_id_fkey" FOREIGN KEY ("plot_id") REFERENCES "farmer_plots"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_district_id_fkey" FOREIGN KEY ("district_id") REFERENCES "districts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_mandal_id_fkey" FOREIGN KEY ("mandal_id") REFERENCES "mandals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_village_id_fkey" FOREIGN KEY ("village_id") REFERENCES "villages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_reject_reason_code_fkey" FOREIGN KEY ("reject_reason_code") REFERENCES "rejection_reasons"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_events" ADD CONSTRAINT "booking_events_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_events" ADD CONSTRAINT "booking_events_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_booking_stats" ADD CONSTRAINT "provider_booking_stats_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "providers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_assignments" ADD CONSTRAINT "job_assignments_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_assignments" ADD CONSTRAINT "job_assignments_equipment_unit_id_fkey" FOREIGN KEY ("equipment_unit_id") REFERENCES "equipment_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_assignments" ADD CONSTRAINT "job_assignments_operator_id_fkey" FOREIGN KEY ("operator_id") REFERENCES "operators"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ------------------------------ integrity rules ------------------------------

-- Money never goes negative (the adjustment is the only signed amount).
ALTER TABLE "bookings" ADD CONSTRAINT chk_booking_money CHECK (
  estimate_paise >= 0 AND chemical_paise >= 0 AND advance_paise >= 0
  AND (confirmed_total_paise IS NULL OR confirmed_total_paise >= 0)
  AND (final_amount_paise IS NULL OR final_amount_paise >= 0)
  AND paid_online_paise >= 0 AND cash_collected_paise >= 0
  AND refunded_paise >= 0 AND cancellation_fee_paise >= 0
);
-- Exactly the quantity that matches the pricing basis is recorded beside the area.
ALTER TABLE "bookings" ADD CONSTRAINT chk_booking_quantity CHECK (
  requested_area_acres > 0
  AND ((pricing_basis = 'HOUR') = (requested_hours IS NOT NULL))
  AND ((pricing_basis = 'DAY') = (requested_days IS NOT NULL))
  AND (requested_hours IS NULL OR requested_hours > 0)
  AND (requested_days IS NULL OR requested_days > 0)
);
-- A chemical charge only when the provider supplies the chemical.
ALTER TABLE "bookings" ADD CONSTRAINT chk_booking_chemical CHECK (chemical_paise = 0 OR chemical_by = 'PROVIDER');
ALTER TABLE "bookings" ADD CONSTRAINT chk_booking_slot CHECK (slot_ends_at > slot_starts_at);
ALTER TABLE "bookings" ADD CONSTRAINT chk_booking_version CHECK (version >= 1);
CREATE INDEX "bookings_plot_location_gist" ON "bookings" USING gist ("plot_location");

ALTER TABLE "booking_counters" ADD CONSTRAINT chk_booking_counter CHECK (last_seq BETWEEN 1 AND 99999);

ALTER TABLE "job_assignments" ADD CONSTRAINT chk_assignment_period CHECK (ends_at > starts_at);
ALTER TABLE "job_assignments" ADD CONSTRAINT chk_assignment_operator CHECK (NOT (self_operated AND operator_id IS NOT NULL));
-- One unit, one job at a time.
ALTER TABLE "job_assignments" ADD CONSTRAINT ex_assignment_unit
  EXCLUDE USING gist (equipment_unit_id WITH =, tstzrange(starts_at, ends_at, '[)') WITH &&)
  WHERE (status = 'ACTIVE');
-- One operator, one job at a time.
ALTER TABLE "job_assignments" ADD CONSTRAINT ex_assignment_operator
  EXCLUDE USING gist (operator_id WITH =, tstzrange(starts_at, ends_at, '[)') WITH &&)
  WHERE (status = 'ACTIVE' AND operator_id IS NOT NULL);

-- Booking-event actions stay tidy.
ALTER TABLE "booking_events" ADD CONSTRAINT chk_booking_event_action CHECK (action ~ '^[a-zA-Z]{2,40}$');
