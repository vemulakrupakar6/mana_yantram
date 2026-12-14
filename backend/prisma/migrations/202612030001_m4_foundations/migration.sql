-- Milestone 4 · P0 foundations: PostGIS, notifications, idempotency, scheduler leases,
-- versioned cancellation rules and rejection reasons.

-- Extensions. PostGIS is not a trusted extension: in production a DBA must create it first.
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS btree_gist;


-- CreateEnum
CREATE TYPE "IdempotencyState" AS ENUM ('IN_PROGRESS', 'COMPLETED');



-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "event_code" VARCHAR(60) NOT NULL,
    "params" JSONB NOT NULL DEFAULT '{}',
    "entity_type" VARCHAR(40),
    "entity_id" UUID,
    "dedupe_key" VARCHAR(200),
    "read_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_keys" (
    "user_id" UUID NOT NULL,
    "key" VARCHAR(100) NOT NULL,
    "endpoint" VARCHAR(200) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "state" "IdempotencyState" NOT NULL DEFAULT 'IN_PROGRESS',
    "response_status" INTEGER,
    "response_body" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("user_id","key")
);

-- CreateTable
CREATE TABLE "scheduler_leases" (
    "task" VARCHAR(60) NOT NULL,
    "locked_until" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_started_at" TIMESTAMPTZ(3),
    "last_finished_at" TIMESTAMPTZ(3),
    "last_error" VARCHAR(500),

    CONSTRAINT "scheduler_leases_pkey" PRIMARY KEY ("task")
);

-- CreateTable
CREATE TABLE "cancellation_rules" (
    "id" UUID NOT NULL,
    "category_id" UUID,
    "district_id" UUID,
    "tiers" JSONB NOT NULL,
    "effective_from" TIMESTAMPTZ(3) NOT NULL,
    "effective_to" TIMESTAMPTZ(3),
    "supersedes_id" UUID,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "note" VARCHAR(300),
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cancellation_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rejection_reasons" (
    "code" VARCHAR(40) NOT NULL,
    "name_en" VARCHAR(120) NOT NULL,
    "name_te" VARCHAR(120) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "rejection_reasons_pkey" PRIMARY KEY ("code")
);

-- CreateIndex
CREATE UNIQUE INDEX "notifications_dedupe_key_key" ON "notifications"("dedupe_key");

-- CreateIndex
CREATE INDEX "notifications_user_id_read_at_created_at_idx" ON "notifications"("user_id", "read_at", "created_at" DESC);

-- CreateIndex
CREATE INDEX "notifications_user_id_created_at_id_idx" ON "notifications"("user_id", "created_at" DESC, "id");

-- CreateIndex
CREATE INDEX "idempotency_keys_created_at_idx" ON "idempotency_keys"("created_at");

-- CreateIndex
CREATE INDEX "cancellation_rules_category_id_district_id_is_active_idx" ON "cancellation_rules"("category_id", "district_id", "is_active");

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cancellation_rules" ADD CONSTRAINT "cancellation_rules_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "service_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cancellation_rules" ADD CONSTRAINT "cancellation_rules_district_id_fkey" FOREIGN KEY ("district_id") REFERENCES "districts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cancellation_rules" ADD CONSTRAINT "cancellation_rules_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Generated geography points (latitude/longitude stay the written source of truth).
ALTER TABLE "providers" ADD COLUMN "location" geography(Point,4326)
  GENERATED ALWAYS AS (ST_SetSRID(ST_MakePoint(base_longitude::float8, base_latitude::float8), 4326)::geography) STORED;
ALTER TABLE "farmer_plots" ADD COLUMN "location" geography(Point,4326)
  GENERATED ALWAYS AS (ST_SetSRID(ST_MakePoint(longitude::float8, latitude::float8), 4326)::geography) STORED;
CREATE INDEX "providers_location_gist" ON "providers" USING gist ("location");
CREATE INDEX "farmer_plots_location_gist" ON "farmer_plots" USING gist ("location");

-- Notifications: keep event codes tidy.
ALTER TABLE "notifications" ADD CONSTRAINT chk_notification_event CHECK (event_code ~ '^[A-Z][A-Z0-9_]{2,59}$');

-- Cancellation rules: tiers are a non-empty JSON array (shape is validated by the API),
-- periods are well formed, and one scope never has two active rules at the same moment.
ALTER TABLE "cancellation_rules" ADD CONSTRAINT chk_cancellation_tiers
  CHECK (jsonb_typeof(tiers) = 'array' AND jsonb_array_length(tiers) BETWEEN 1 AND 6);
ALTER TABLE "cancellation_rules" ADD CONSTRAINT chk_cancellation_period
  CHECK (effective_to IS NULL OR effective_to > effective_from);
ALTER TABLE "cancellation_rules" ADD CONSTRAINT "cancellation_rules_supersedes_id_fkey"
  FOREIGN KEY ("supersedes_id") REFERENCES "cancellation_rules"("id") ON DELETE SET NULL;
ALTER TABLE "cancellation_rules" ADD CONSTRAINT ex_cancellation_rule_scope_period
  EXCLUDE USING gist (
    (coalesce(category_id, '00000000-0000-0000-0000-000000000000'::uuid)) WITH =,
    (coalesce(district_id, '00000000-0000-0000-0000-000000000000'::uuid)) WITH =,
    tstzrange(effective_from, effective_to, '[)') WITH &&
  ) WHERE (is_active);

-- The statewide default (100% ≥24h, 50% ≥6h, otherwise 0%). There must always be one.
INSERT INTO "cancellation_rules" (id, tiers, effective_from, note)
SELECT gen_random_uuid(),
       '[{"hoursBefore":24,"refundPct":100},{"hoursBefore":6,"refundPct":50},{"hoursBefore":0,"refundPct":0}]'::jsonb,
       TIMESTAMPTZ '2026-01-01 00:00:00+05:30',
       'Default statewide policy'
WHERE NOT EXISTS (SELECT 1 FROM "cancellation_rules" WHERE category_id IS NULL AND district_id IS NULL AND is_active);
