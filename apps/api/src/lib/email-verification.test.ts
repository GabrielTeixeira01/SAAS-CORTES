import assert from "node:assert/strict";
import test from "node:test";
import {
  buildEmailVerificationUrl,
  createEmailVerificationToken,
  emailVerificationTokenHash,
  sendEmailVerificationEmail,
} from "./email-verification.js";

test("verification tokens are opaque, random and represented by a SHA-256 hash", () => {
  const first = createEmailVerificationToken();
  const second = createEmailVerificationToken();
  assert.notEqual(first, second);
  assert.match(first, /^[A-Za-z0-9_-]{43}$/);
  assert.match(emailVerificationTokenHash(first), /^[a-f0-9]{64}$/);
  assert.equal(emailVerificationTokenHash(first), emailVerificationTokenHash(first));
});

test("verification URL keeps the token in the fragment", () => {
  const url = new URL(buildEmailVerificationUrl("https://app.example.test/welcome", "opaque-token"));
  assert.equal(url.search, "");
  assert.equal(new URLSearchParams(url.hash.slice(1)).get("verify_email_token"), "opaque-token");
});

test("email delivery uses timeout and a stable per-record idempotency key", async () => {
  let request: RequestInit | undefined;
  const sent = await sendEmailVerificationEmail({
    apiKey: "re_test",
    from: "ClipForge <no-reply@example.test>",
    email: "creator@example.test",
    verificationUrl: "https://app.example.test/#verify_email_token=secret",
    tokenId: "record-123",
  }, {
    timeoutMs: 1234,
    fetchImpl: async (_url, init) => {
      request = init;
      return new Response(null, { status: 202 });
    },
  });

  assert.equal(sent, true);
  assert.equal((request?.headers as Record<string, string>)["idempotency-key"], "clipforge-email-verification-record-123");
  assert.ok(request?.signal instanceof AbortSignal);
});

test("email delivery is disabled without credentials", async () => {
  const sent = await sendEmailVerificationEmail({
    email: "creator@example.test",
    verificationUrl: "https://app.example.test/",
    tokenId: "record-123",
  });
  assert.equal(sent, false);
});
