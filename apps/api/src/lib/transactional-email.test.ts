import assert from "node:assert/strict";
import test from "node:test";
import { sendTransactionalEmail } from "./transactional-email.js";

const message = {
  to: "creator@example.test",
  subject: "Assunto",
  text: "Mensagem em texto",
  html: "<p>Mensagem</p>",
  idempotencyKey: "clipforge-test-123",
};

test("Resend receives the stable idempotency key", async () => {
  let request: RequestInit | undefined;
  const result = await sendTransactionalEmail({
    ...message,
    env: {
      EMAIL_PROVIDER: "resend",
      RESEND_API_KEY: "re_test",
      EMAIL_FROM: "ClipForge <no-reply@example.test>",
    },
  }, {
    fetchImpl: async (_url, init) => {
      request = init;
      return Response.json({ id: "email-123" });
    },
  });

  assert.deepEqual(result, { status: "sent", provider: "resend", emailId: "email-123" });
  assert.equal(
    (request?.headers as Record<string, string>)["idempotency-key"],
    message.idempotencyKey,
  );
});

test("Gmail receives a deterministic Message-ID and reply address", async () => {
  let sentMessage: Record<string, unknown> | undefined;
  const result = await sendTransactionalEmail({
    ...message,
    env: {
      EMAIL_PROVIDER: "gmail",
      GMAIL_USER: "clipforge@gmail.com",
      GMAIL_APP_PASSWORD: "abcdefghijklmnop",
      EMAIL_FROM: "ClipForge <clipforge@gmail.com>",
      EMAIL_REPLY_TO: "suporte@example.test",
    },
  }, {
    sendGmail: async (payload) => {
      sentMessage = payload;
      return { messageId: "gmail-123" };
    },
  });

  assert.deepEqual(result, { status: "sent", provider: "gmail", emailId: "gmail-123" });
  assert.equal(sentMessage?.replyTo, "suporte@example.test");
  assert.match(String(sentMessage?.messageId), /^<[a-f0-9]{64}@clipforge\.local>$/);
});

test("delivery is skipped when the selected provider is not configured", async () => {
  const result = await sendTransactionalEmail({
    ...message,
    env: { EMAIL_PROVIDER: "gmail", EMAIL_FROM: "ClipForge <clipforge@gmail.com>" },
  });
  assert.deepEqual(result, { status: "skipped", reason: "not_configured" });
});
