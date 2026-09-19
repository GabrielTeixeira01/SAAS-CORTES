-- Raise the free allowance for new sign-ups and future plan checks.
UPDATE "plans"
SET
  "monthly_credits" = 54,
  "updated_at" = CURRENT_TIMESTAMP
WHERE "slug" = 'FREE';

-- Keep the allowance recorded for free subscriptions in sync. Existing wallet
-- balances are intentionally left untouched; the signup bonus is one-time.
UPDATE "subscriptions" AS subscription
SET "monthly_credit_limit" = plan."monthly_credits"
FROM "plans" AS plan
WHERE subscription."plan_id" = plan."id"
  AND plan."slug" = 'FREE';