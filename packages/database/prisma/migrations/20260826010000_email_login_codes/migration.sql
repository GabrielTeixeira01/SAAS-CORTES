CREATE TABLE "email_login_codes" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "code_hash" CHAR(64) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_login_codes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "email_login_codes_attempts_check" CHECK ("attempts" >= 0 AND "attempts" <= 5)
);

CREATE INDEX "email_login_codes_user_id_used_at_expires_at_created_at_idx"
    ON "email_login_codes"("user_id", "used_at", "expires_at", "created_at");
CREATE INDEX "email_login_codes_expires_at_idx"
    ON "email_login_codes"("expires_at");

ALTER TABLE "email_login_codes"
    ADD CONSTRAINT "email_login_codes_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;