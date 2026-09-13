import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { envSchema } from "./env.js";

const validProductionEnvironment = {
  NODE_ENV: "production",
  API_URL: "https://api.clipforge.example",
  WEB_URL: "https://clipforge.example",
  CORS_ORIGINS: "https://clipforge.example",
  AUTH_MODE: "clerk",
  CLERK_SECRET_KEY: "sk_clerk_production",
  DATABASE_URL:
    "postgresql://clipforge:secret@database.example/clipforge?sslmode=require",
  REDIS_URL: "rediss://default:secret@redis.example:6379",
  R2_ACCOUNT_ID: "production-account",
  R2_ACCESS_KEY_ID: "production-access-key",
  R2_SECRET_ACCESS_KEY: "production-secret-key",
  R2_BUCKET: "clipforge-production",
  STRIPE_SECRET_KEY: "sk_live_example",
  STRIPE_WEBHOOK_SECRET: "whsec_example",
  STRIPE_PRICE_STARTER_MONTHLY: "price_starter_monthly",
  STRIPE_PRICE_STARTER_ANNUAL: "price_starter_annual",
  STRIPE_PRICE_PRO_MONTHLY: "price_pro_monthly",
  STRIPE_PRICE_PRO_ANNUAL: "price_pro_annual",
  STRIPE_PORTAL_CONFIGURATION_ID: "bpc_example",
} as const;

describe("production environment validation", () => {
  it("accepts complete TLS-enabled production dependencies and billing", () => {
    assert.equal(envSchema.safeParse(validProductionEnvironment).success, true);
  });

  it("accepts authenticated Railway private database and Redis URLs", () => {
    const result = envSchema.safeParse({
      ...validProductionEnvironment,
      DATABASE_URL:
        "postgresql://postgres:secret@postgres.railway.internal:5432/railway",
      REDIS_URL:
        "redis://default:secret@redis.railway.internal:6379",
    });
    assert.equal(result.success, true);
  });

  it("rejects missing infrastructure and billing configuration", () => {
    const result = envSchema.safeParse({
      NODE_ENV: "production",
      AUTH_MODE: "clerk",
      CLERK_SECRET_KEY: "sk_clerk_production",
      CORS_ORIGINS: "https://clipforge.example",
    });
    assert.equal(result.success, false);
    if (result.success) return;
    const paths = new Set(result.error.issues.map((issue) => issue.path[0]));
    for (const required of [
      "DATABASE_URL",
      "REDIS_URL",
      "R2_ACCESS_KEY_ID",
      "R2_SECRET_ACCESS_KEY",
      "R2_BUCKET",
      "STRIPE_SECRET_KEY",
      "STRIPE_WEBHOOK_SECRET",
      "STRIPE_PRICE_STARTER_MONTHLY",
      "STRIPE_PRICE_STARTER_ANNUAL",
      "STRIPE_PRICE_PRO_MONTHLY",
      "STRIPE_PRICE_PRO_ANNUAL",
      "STRIPE_PORTAL_CONFIGURATION_ID",
    ]) {
      assert.equal(paths.has(required), true, required);
    }
  });

  it("rejects plaintext infrastructure URLs and Stripe test mode", () => {
    const result = envSchema.safeParse({
      ...validProductionEnvironment,
      DATABASE_URL: "postgresql://clipforge:secret@localhost/clipforge?sslmode=disable",
      REDIS_URL: "redis://localhost:6379",
      R2_ENDPOINT: "http://r2.example",
      STRIPE_SECRET_KEY: "sk_test_example",
    });
    assert.equal(result.success, false);
    if (result.success) return;
    const paths = new Set(result.error.issues.map((issue) => issue.path[0]));
    assert.equal(paths.has("DATABASE_URL"), true);
    assert.equal(paths.has("REDIS_URL"), true);
    assert.equal(paths.has("R2_ENDPOINT"), true);
    assert.equal(paths.has("STRIPE_SECRET_KEY"), true);
  });

  it("requires Google OAuth credentials when cookie authentication is used in production", () => {
    const result = envSchema.safeParse({
      ...validProductionEnvironment,
      AUTH_MODE: "local",
      AUTH_JWT_SECRET: "a-production-secret-that-is-more-than-32-bytes",
      CLERK_SECRET_KEY: undefined,
    });
    assert.equal(result.success, false);
    if (result.success) return;
    const paths = new Set(result.error.issues.map((issue) => issue.path[0]));
    assert.equal(paths.has("GOOGLE_CLIENT_ID"), true);
    assert.equal(paths.has("GOOGLE_CLIENT_SECRET"), true);
  });

  it("accepts Google-only authentication without transactional email", () => {
    const result = envSchema.safeParse({
      ...validProductionEnvironment,
      AUTH_MODE: "local",
      AUTH_JWT_SECRET: "a-production-secret-that-is-more-than-32-bytes",
      CLERK_SECRET_KEY: undefined,
      GOOGLE_CLIENT_ID: "google-production-client-id",
      GOOGLE_CLIENT_SECRET: "google-production-client-secret",
    });
    assert.equal(result.success, true);
  });

  it("accepts Gmail transactional email for local authentication", () => {
    const result = envSchema.safeParse({
      ...validProductionEnvironment,
      AUTH_MODE: "local",
      AUTH_JWT_SECRET: "a-production-secret-that-is-more-than-32-bytes",
      CLERK_SECRET_KEY: undefined,
      GOOGLE_CLIENT_ID: "google-production-client-id",
      GOOGLE_CLIENT_SECRET: "google-production-client-secret",
      EMAIL_PROVIDER: "gmail",
      GMAIL_USER: "clipforge@gmail.com",
      GMAIL_APP_PASSWORD: "abcd efgh ijkl mnop",
      EMAIL_FROM: "ClipForge <clipforge@gmail.com>",
    });
    assert.equal(result.success, true);
    if (!result.success) return;
    assert.equal(result.data.GMAIL_APP_PASSWORD, "abcdefghijklmnop");
  });
});
