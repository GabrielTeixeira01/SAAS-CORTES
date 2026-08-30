-- Replace the legacy minute-based plan enum with the three supported plans.
ALTER TYPE "SubscriptionPlan" RENAME TO "SubscriptionPlan_old";
CREATE TYPE "SubscriptionPlan" AS ENUM ('FREE', 'STARTER', 'PRO');
CREATE TYPE "BillingCycle" AS ENUM ('MONTHLY', 'ANNUAL');
CREATE TYPE "CreditTransactionType" AS ENUM (
  'FREE_SIGNUP',
  'SUBSCRIPTION_START',
  'SUBSCRIPTION_RENEWAL',
  'VIDEO_PROCESSING',
  'VIDEO_PROCESSING_REFUND',
  'ADMIN_ADJUSTMENT'
);
ALTER TYPE "SubscriptionStatus" ADD VALUE IF NOT EXISTS 'EXPIRED';

CREATE TABLE "plans" (
  "id" UUID NOT NULL,
  "name" VARCHAR(80) NOT NULL,
  "slug" "SubscriptionPlan" NOT NULL,
  "monthly_price" DECIMAL(10,2) NOT NULL,
  "annual_price" DECIMAL(10,2),
  "monthly_credits" INTEGER NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "plans_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "plans_monthly_credits_check" CHECK ("monthly_credits" >= 0),
  CONSTRAINT "plans_monthly_price_check" CHECK ("monthly_price" >= 0),
  CONSTRAINT "plans_annual_price_check" CHECK ("annual_price" IS NULL OR "annual_price" >= 0)
);

CREATE UNIQUE INDEX "plans_slug_key" ON "plans"("slug");
CREATE INDEX "plans_active_slug_idx" ON "plans"("active", "slug");

INSERT INTO "plans" (
  "id", "name", "slug", "monthly_price", "annual_price", "monthly_credits", "active", "updated_at"
) VALUES
  ('00000000-0000-4000-8000-000000000001', 'Grátis', 'FREE', 0.00, NULL, 54, true, CURRENT_TIMESTAMP),
  ('00000000-0000-4000-8000-000000000002', 'Iniciante', 'STARTER', 48.00, 460.80, 1200, true, CURRENT_TIMESTAMP),
  ('00000000-0000-4000-8000-000000000003', 'Pró', 'PRO', 97.00, 931.20, 2700, true, CURRENT_TIMESTAMP);

ALTER TABLE "subscriptions"
  ADD COLUMN "plan_id" UUID,
  ADD COLUMN "billing_cycle" "BillingCycle" NOT NULL DEFAULT 'MONTHLY',
  ADD COLUMN "monthly_credit_limit" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "next_credit_reset_at" TIMESTAMPTZ(3);

UPDATE "subscriptions"
SET
  "plan_id" = CASE "plan"::text
    WHEN 'CREATOR' THEN '00000000-0000-4000-8000-000000000002'::uuid
    WHEN 'PRO' THEN '00000000-0000-4000-8000-000000000003'::uuid
    WHEN 'BUSINESS' THEN '00000000-0000-4000-8000-000000000003'::uuid
    ELSE '00000000-0000-4000-8000-000000000001'::uuid
  END,
  "monthly_credit_limit" = CASE "plan"::text
    WHEN 'CREATOR' THEN 1200
    WHEN 'PRO' THEN 2700
    WHEN 'BUSINESS' THEN 2700
    ELSE 54
  END,
  "next_credit_reset_at" = CASE
    WHEN "status" IN ('ACTIVE', 'TRIALING') AND "current_period_start" IS NOT NULL
      THEN "current_period_start" + INTERVAL '1 month'
    ELSE NULL
  END;

ALTER TABLE "subscriptions" ALTER COLUMN "plan_id" SET NOT NULL;
ALTER TABLE "subscriptions"
  ADD CONSTRAINT "subscriptions_monthly_credit_limit_check" CHECK ("monthly_credit_limit" >= 0);
ALTER TABLE "subscriptions" DROP COLUMN "plan";
ALTER TABLE "subscriptions" DROP COLUMN "monthly_minute_limit";
DROP TYPE "SubscriptionPlan_old";

CREATE INDEX "subscriptions_status_next_credit_reset_at_idx"
  ON "subscriptions"("status", "next_credit_reset_at");
CREATE INDEX "subscriptions_plan_id_status_idx" ON "subscriptions"("plan_id", "status");
ALTER TABLE "subscriptions"
  ADD CONSTRAINT "subscriptions_plan_id_fkey"
  FOREIGN KEY ("plan_id") REFERENCES "plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "credit_wallets" (
  "id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "balance" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "credit_wallets_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "credit_wallets_balance_check" CHECK ("balance" >= 0)
);

CREATE UNIQUE INDEX "credit_wallets_user_id_key" ON "credit_wallets"("user_id");
ALTER TABLE "credit_wallets"
  ADD CONSTRAINT "credit_wallets_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "credit_transactions" (
  "id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "video_id" UUID,
  "processing_job_id" UUID,
  "subscription_id" UUID,
  "amount" INTEGER NOT NULL,
  "balance_after" INTEGER NOT NULL,
  "type" "CreditTransactionType" NOT NULL,
  "description" VARCHAR(255) NOT NULL,
  "idempotency_key" VARCHAR(255) NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "credit_transactions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "credit_transactions_amount_check" CHECK ("amount" <> 0),
  CONSTRAINT "credit_transactions_balance_after_check" CHECK ("balance_after" >= 0)
);

CREATE UNIQUE INDEX "credit_transactions_idempotency_key_key"
  ON "credit_transactions"("idempotency_key");
CREATE INDEX "credit_transactions_user_id_created_at_idx"
  ON "credit_transactions"("user_id", "created_at");
CREATE INDEX "credit_transactions_video_id_created_at_idx"
  ON "credit_transactions"("video_id", "created_at");
CREATE INDEX "credit_transactions_processing_job_id_idx"
  ON "credit_transactions"("processing_job_id");
CREATE INDEX "credit_transactions_subscription_id_created_at_idx"
  ON "credit_transactions"("subscription_id", "created_at");

ALTER TABLE "credit_transactions"
  ADD CONSTRAINT "credit_transactions_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "credit_transactions"
  ADD CONSTRAINT "credit_transactions_video_id_fkey"
  FOREIGN KEY ("video_id") REFERENCES "videos"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "credit_transactions"
  ADD CONSTRAINT "credit_transactions_processing_job_id_fkey"
  FOREIGN KEY ("processing_job_id") REFERENCES "processing_jobs"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "credit_transactions"
  ADD CONSTRAINT "credit_transactions_subscription_id_fkey"
  FOREIGN KEY ("subscription_id") REFERENCES "subscriptions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "webhook_events" (
  "id" UUID NOT NULL,
  "provider" VARCHAR(32) NOT NULL,
  "event_id" VARCHAR(255) NOT NULL,
  "type" VARCHAR(120) NOT NULL,
  "processed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "webhook_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "webhook_events_provider_event_id_key"
  ON "webhook_events"("provider", "event_id");
CREATE INDEX "webhook_events_provider_processed_at_idx"
  ON "webhook_events"("provider", "processed_at");

-- Existing accounts receive exactly one initial allowance. Paid accounts are
-- reset to their migrated paid-plan allowance; free accounts receive 54 once.
INSERT INTO "credit_wallets" ("id", "user_id", "balance", "updated_at")
SELECT
  md5(u."id"::text || ':credit-wallet')::uuid,
  u."id",
  CASE
    WHEN s."id" IS NOT NULL
      AND s."status" IN ('ACTIVE', 'TRIALING')
      AND (s."current_period_end" IS NULL OR s."current_period_end" > CURRENT_TIMESTAMP)
      THEN p."monthly_credits"
    ELSE 54
  END,
  CURRENT_TIMESTAMP
FROM "users" u
LEFT JOIN "subscriptions" s ON s."user_id" = u."id"
LEFT JOIN "plans" p ON p."id" = s."plan_id";

INSERT INTO "credit_transactions" (
  "id", "user_id", "subscription_id", "amount", "balance_after", "type", "description", "idempotency_key"
)
SELECT
  md5(u."id"::text || ':initial-credit-transaction')::uuid,
  u."id",
  CASE WHEN s."id" IS NOT NULL AND s."status" IN ('ACTIVE', 'TRIALING') THEN s."id" ELSE NULL END,
  w."balance",
  w."balance",
  CASE
    WHEN s."id" IS NOT NULL AND s."status" IN ('ACTIVE', 'TRIALING')
      THEN 'SUBSCRIPTION_START'::"CreditTransactionType"
    ELSE 'FREE_SIGNUP'::"CreditTransactionType"
  END,
  CASE
    WHEN s."id" IS NOT NULL AND s."status" IN ('ACTIVE', 'TRIALING')
      THEN 'Créditos iniciais do plano migrado'
    ELSE 'Créditos gratuitos de boas-vindas'
  END,
  'account-initial-credit:' || u."id"::text
FROM "users" u
JOIN "credit_wallets" w ON w."user_id" = u."id"
LEFT JOIN "subscriptions" s ON s."user_id" = u."id";

-- The minute-based ledger is superseded by the atomic credit wallet.
DROP TABLE "usage_periods";
