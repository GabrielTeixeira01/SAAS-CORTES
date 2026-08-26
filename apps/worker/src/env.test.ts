import { describe, expect, it } from "vitest";
import { loadWorkerEnv } from "./env.js";

describe("worker production environment", () => {
  it("rejects local URLs and missing infrastructure", () => {
    expect(() => loadWorkerEnv({
      NODE_ENV: "production",
      OLLAMA_API_KEY: "test-key",
      WEB_URL: "http://localhost:3000",
    })).toThrow();
  });

  it("accepts a complete production configuration", () => {
    expect(loadWorkerEnv({
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://user:password@db.example.com:5432/clipforge",
      REDIS_URL: "rediss://redis.example.com:6379",
      R2_ACCOUNT_ID: "account",
      R2_ACCESS_KEY_ID: "access",
      R2_SECRET_ACCESS_KEY: "secret",
      R2_BUCKET: "clipforge",
      OLLAMA_API_KEY: "ollama",
      WEB_URL: "https://app.example.com",
      EMAIL_NOTIFICATIONS_ENABLED: "false",
    }).NODE_ENV).toBe("production");
  });

  it("accepts Gmail app credentials in production", () => {
    expect(loadWorkerEnv({
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://user:password@db.example.com:5432/clipforge",
      REDIS_URL: "rediss://redis.example.com:6379",
      R2_ACCOUNT_ID: "account",
      R2_ACCESS_KEY_ID: "access",
      R2_SECRET_ACCESS_KEY: "secret",
      R2_BUCKET: "clipforge",
      OLLAMA_API_KEY: "ollama",
      WEB_URL: "https://app.example.com",
      EMAIL_NOTIFICATIONS_ENABLED: "true",
      EMAIL_PROVIDER: "gmail",
      EMAIL_FROM: "ClipForge <clipforge@gmail.com>",
      GMAIL_USER: "clipforge@gmail.com",
      GMAIL_APP_PASSWORD: "abcd efgh ijkl mnop",
    }).GMAIL_APP_PASSWORD).toBe("abcdefghijklmnop");
  });
});
