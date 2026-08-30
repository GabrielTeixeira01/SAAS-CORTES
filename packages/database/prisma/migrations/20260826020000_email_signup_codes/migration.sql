CREATE TABLE "email_signup_codes" (
    "id" UUID NOT NULL,
    "email" VARCHAR(320) NOT NULL,
    "code_hash" CHAR(64) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_signup_codes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "email_signup_codes_attempts_check" CHECK ("attempts" >= 0 AND "attempts" <= 5)
);

CREATE INDEX "email_signup_codes_email_used_at_expires_at_created_at_idx"
ON "email_signup_codes"("email", "used_at", "expires_at", "created_at");

CREATE INDEX "email_signup_codes_expires_at_idx" ON "email_signup_codes"("expires_at");
