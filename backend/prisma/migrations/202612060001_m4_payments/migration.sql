-- Milestone 4 P3: payments (orders, captured transactions, refunds, exceptions).

-- CreateEnum
CREATE TYPE "PaymentPurpose" AS ENUM ('ADVANCE', 'BALANCE');

-- CreateEnum
CREATE TYPE "PaymentOrderStatus" AS ENUM ('CREATED', 'PAID', 'ABANDONED');

-- CreateEnum
CREATE TYPE "RefundReason" AS ENUM ('CANCELLATION', 'PROVIDER_CANCELLED', 'REJECTED_AFTER_PAYMENT', 'LATE_PAYMENT', 'OVERPAID_ADVANCE');

-- CreateEnum
CREATE TYPE "RefundStatus" AS ENUM ('PENDING', 'PROCESSED', 'FAILED');

-- CreateTable
CREATE TABLE "payment_orders" (
    "id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "purpose" "PaymentPurpose" NOT NULL,
    "amount_paise" INTEGER NOT NULL,
    "currency" VARCHAR(3) NOT NULL DEFAULT 'INR',
    "gateway" VARCHAR(20) NOT NULL,
    "gateway_order_id" VARCHAR(64) NOT NULL,
    "status" "PaymentOrderStatus" NOT NULL DEFAULT 'CREATED',
    "next_poll_at" TIMESTAMPTZ(3),
    "poll_count" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "paid_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "payment_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_transactions" (
    "id" UUID NOT NULL,
    "payment_order_id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "gateway_payment_id" VARCHAR(64) NOT NULL,
    "method" VARCHAR(30),
    "amount_paise" INTEGER NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "raw" JSONB NOT NULL DEFAULT '{}',
    "captured_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refunds" (
    "id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "payment_transaction_id" UUID NOT NULL,
    "amount_paise" INTEGER NOT NULL,
    "reason" "RefundReason" NOT NULL,
    "rule_snapshot" JSONB NOT NULL DEFAULT '{}',
    "gateway_refund_id" VARCHAR(64),
    "status" "RefundStatus" NOT NULL DEFAULT 'PENDING',
    "next_poll_at" TIMESTAMPTZ(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" VARCHAR(500),
    "processed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "refunds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_exceptions" (
    "id" UUID NOT NULL,
    "booking_id" UUID,
    "payment_order_id" UUID,
    "gateway_payment_id" VARCHAR(64) NOT NULL,
    "kind" VARCHAR(40) NOT NULL,
    "detail" JSONB NOT NULL DEFAULT '{}',
    "resolved_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_exceptions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payment_orders_gateway_order_id_key" ON "payment_orders"("gateway_order_id");

-- CreateIndex
CREATE INDEX "payment_orders_booking_id_purpose_idx" ON "payment_orders"("booking_id", "purpose");

-- CreateIndex
CREATE UNIQUE INDEX "payment_transactions_gateway_payment_id_key" ON "payment_transactions"("gateway_payment_id");

-- CreateIndex
CREATE INDEX "payment_transactions_booking_id_captured_at_idx" ON "payment_transactions"("booking_id", "captured_at");

-- CreateIndex
CREATE UNIQUE INDEX "refunds_gateway_refund_id_key" ON "refunds"("gateway_refund_id");

-- CreateIndex
CREATE INDEX "refunds_booking_id_idx" ON "refunds"("booking_id");

-- CreateIndex
CREATE UNIQUE INDEX "refunds_payment_transaction_id_reason_key" ON "refunds"("payment_transaction_id", "reason");

-- CreateIndex
CREATE UNIQUE INDEX "payment_exceptions_gateway_payment_id_kind_key" ON "payment_exceptions"("gateway_payment_id", "kind");

-- AddForeignKey
ALTER TABLE "payment_orders" ADD CONSTRAINT "payment_orders_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_payment_order_id_fkey" FOREIGN KEY ("payment_order_id") REFERENCES "payment_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_payment_transaction_id_fkey" FOREIGN KEY ("payment_transaction_id") REFERENCES "payment_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_exceptions" ADD CONSTRAINT "payment_exceptions_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written: invariants Prisma cannot express.

-- At most one open order per booking and purpose, so "Pay" retried or raced reuses it.
CREATE UNIQUE INDEX "uq_payment_order_open" ON "payment_orders"("booking_id", "purpose") WHERE "status" = 'CREATED';
-- The poller's work queues.
CREATE INDEX "payment_orders_poll_idx" ON "payment_orders"("next_poll_at") WHERE "status" = 'CREATED';
CREATE INDEX "refunds_poll_idx" ON "refunds"("next_poll_at") WHERE "status" = 'PENDING';

ALTER TABLE "payment_orders"
  ADD CONSTRAINT "chk_payment_order_amount" CHECK ("amount_paise" > 0),
  ADD CONSTRAINT "chk_payment_order_currency" CHECK ("currency" = 'INR'),
  ADD CONSTRAINT "chk_payment_order_paid" CHECK (("status" = 'PAID') = ("paid_at" IS NOT NULL)),
  ADD CONSTRAINT "chk_payment_order_polls" CHECK ("poll_count" >= 0);
ALTER TABLE "payment_transactions"
  ADD CONSTRAINT "chk_payment_txn_amount" CHECK ("amount_paise" > 0);
ALTER TABLE "refunds"
  ADD CONSTRAINT "chk_refund_amount" CHECK ("amount_paise" > 0),
  ADD CONSTRAINT "chk_refund_attempts" CHECK ("attempts" >= 0),
  ADD CONSTRAINT "chk_refund_processed" CHECK (("status" = 'PROCESSED') = ("processed_at" IS NOT NULL));
