-- Launch pricing: preserve the credit allowances while updating the customer-facing
-- plan names and prices. Existing active subscriptions retain their current Stripe
-- price until the customer changes plan; only future checkouts use the new prices.
UPDATE "plans"
SET
  "name" = 'Lite',
  "monthly_price" = 39.90,
  "annual_price" = 383.04,
  "updated_at" = CURRENT_TIMESTAMP
WHERE "slug" = 'STARTER';

UPDATE "plans"
SET
  "name" = 'Creator',
  "monthly_price" = 69.90,
  "annual_price" = 671.04,
  "updated_at" = CURRENT_TIMESTAMP
WHERE "slug" = 'PRO';
