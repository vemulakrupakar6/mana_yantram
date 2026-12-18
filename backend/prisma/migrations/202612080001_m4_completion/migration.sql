-- M4 P5: completion, balance in cash, auto-complete, earnings.

ALTER TABLE "bookings"
  ADD COLUMN "auto_complete_at" TIMESTAMPTZ(3),
  ADD COLUMN "cash_recorded_at" TIMESTAMPTZ(3),
  ADD COLUMN "cash_confirmed_at" TIMESTAMPTZ(3);

CREATE INDEX "bookings_status_auto_complete_at_idx" ON "bookings"("status", "auto_complete_at");
CREATE INDEX "bookings_provider_id_completed_at_idx" ON "bookings"("provider_id", "completed_at");

-- Actuals are positive; cash is recorded before it is confirmed; money columns never go negative.
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_actuals_chk" CHECK (
  ("actual_area_acres" IS NULL OR "actual_area_acres" > 0)
  AND ("actual_hours" IS NULL OR "actual_hours" > 0)
  AND ("actual_days" IS NULL OR "actual_days" > 0)
);
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_cash_chk" CHECK (
  "cash_collected_paise" >= 0
  AND ("cash_confirmed_at" IS NULL OR "cash_recorded_at" IS NOT NULL)
  AND (("cash_recorded_at" IS NULL) = ("cash_collected_paise" = 0))
);
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_final_amount_chk" CHECK (
  "final_amount_paise" IS NULL OR "final_amount_paise" >= 0
);
