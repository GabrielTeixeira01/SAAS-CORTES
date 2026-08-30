import assert from "node:assert/strict";
import test from "node:test";
import { createEmailLoginCode, emailDomainAcceptsMail, emailLoginCodeHash, sendEmailLoginCode } from "./email-login-code.js";

test("email login codes contain exactly six digits", () => {
  for (let index = 0; index < 50; index += 1) {
    assert.match(createEmailLoginCode(), /^\d{6}$/);
  }
});

test("email login code hashes are scoped to the application secret and user", () => {
  const first = emailLoginCodeHash("a-secure-secret", "user-a", "123456");
  assert.match(first, /^[a-f0-9]{64}$/);
  assert.equal(first, emailLoginCodeHash("a-secure-secret", "user-a", "123456"));
  assert.notEqual(first, emailLoginCodeHash("another-secret", "user-a", "123456"));
  assert.notEqual(first, emailLoginCodeHash("a-secure-secret", "user-b", "123456"));
});

test("email login sends the code through the configured provider", async () => {
  let deliveredText = "";
  const sent = await sendEmailLoginCode({
    env: { EMAIL_PROVIDER: "resend", RESEND_API_KEY: "re_test", EMAIL_FROM: "ClipForge <login@example.com>" },
    email: "creator@example.com",
    code: "654321",
    codeId: "code-id",
  }, {
    fetchImpl: async (_url, init) => {
      deliveredText = String(init?.body);
      return new Response(JSON.stringify({ id: "email-id" }), { status: 200 });
    },
  });
  assert.equal(sent, true);
  assert.match(deliveredText, /654321/);
});
test("email domain validation requires at least one mail exchanger", async () => {
  assert.equal(await emailDomainAcceptsMail("creator@example.com", async (domain) => {
    assert.equal(domain, "example.com");
    return [{ exchange: "mail.example.com", priority: 10 }];
  }), true);
  assert.equal(await emailDomainAcceptsMail("creator@example.com", async () => []), false);
});

test("email domain validation rejects lookup failures", async () => {
  assert.equal(await emailDomainAcceptsMail(
    "creator@missing.invalid",
    async () => { throw new Error("ENOTFOUND"); },
    async () => { throw new Error("ENOTFOUND"); },
  ), false);
  assert.equal(await emailDomainAcceptsMail("not-an-email", async () => []), false);
});

test("email domain validation falls back to the system resolver when MX lookup is unavailable", async () => {
  assert.equal(await emailDomainAcceptsMail(
    "creator@gmail.com",
    async () => { throw new Error("ECONNREFUSED"); },
    async (domain) => {
      assert.equal(domain, "gmail.com");
      return { address: "142.250.79.5" };
    },
  ), true);
});
