ALTER TABLE "users"
  ADD COLUMN "welcome_email_sent_at" TIMESTAMPTZ(3),
  ADD COLUMN "welcome_email_claimed_at" TIMESTAMPTZ(3);

-- Existing accounts must not receive a first-login campaign when this feature
-- is deployed. Only accounts created after this migration start pending.
UPDATE "users"
SET "welcome_email_sent_at" = CURRENT_TIMESTAMP;

CREATE INDEX "users_welcome_email_sent_at_welcome_email_claimed_at_idx"
  ON "users"("welcome_email_sent_at", "welcome_email_claimed_at");
