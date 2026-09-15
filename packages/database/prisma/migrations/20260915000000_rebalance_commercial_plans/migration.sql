-- Rebalance allowances so each credit (one processed minute) has sustainable
-- room for transcription, AI analysis, rendering and payment costs.
UPDATE "plans"
SET
  "monthly_price" = 0.00,
  "annual_price" = NULL,
  "monthly_credits" = 30,
  "updated_at" = CURRENT_TIMESTAMP
WHERE "slug" = 'FREE';

UPDATE "plans"
SET
  "monthly_price" = 59.00,
  "annual_price" = 566.40,
  "monthly_credits" = 120,
  "updated_at" = CURRENT_TIMESTAMP
WHERE "slug" = 'STARTER';

UPDATE "plans"
SET
  "monthly_price" = 119.00,
  "annual_price" = 1142.40,
  "monthly_credits" = 360,
  "updated_at" = CURRENT_TIMESTAMP
WHERE "slug" = 'PRO';

-- Active subscriptions adopt the new allowance on their next monthly reset.
-- Existing wallet balances remain available until then.
UPDATE "subscriptions" AS subscription
SET "monthly_credit_limit" = plan."monthly_credits"
FROM "plans" AS plan
WHERE subscription."plan_id" = plan."id";
