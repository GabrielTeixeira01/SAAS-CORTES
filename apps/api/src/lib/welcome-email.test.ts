import assert from "node:assert/strict";
import test from "node:test";
import {
  sendWelcomeEmail,
  sendWelcomeEmailOnce,
  welcomeEmailContent,
} from "./welcome-email.js";

function inMemoryPersistence() {
  let claimed = false;
  let sent = false;
  return {
    persistence: {
      async claim() {
        if (claimed || sent) return false;
        claimed = true;
        return true;
      },
      async recipient() {
        return { email: "ana@example.test", name: "Ana", username: "ana" };
      },
      async markSent() {
        claimed = false;
        sent = true;
      },
      async release() {
        claimed = false;
      },
    },
    wasSent: () => sent,
  };
}

const gmailEnv = {
  EMAIL_PROVIDER: "gmail" as const,
  GMAIL_USER: "clipforge@gmail.com",
  GMAIL_APP_PASSWORD: "abcdefghijklmnop",
  EMAIL_FROM: "ClipForge <clipforge@gmail.com>",
  WEB_URL: "https://app.example.test",
};

test("welcome content includes and safely escapes the user's name", () => {
  const content = welcomeEmailContent({
    name: '<Ana & João>',
    webUrl: "https://app.example.test",
  });
  assert.match(content.subject, /Ana & João/);
  assert.match(content.text, /Olá, <Ana & João>!/);
  assert.match(content.html, /Bem-vindo\(a\), &lt;Ana &amp; João&gt;!/);
  assert.doesNotMatch(content.html, /Bem-vindo\(a\), <Ana & João>!/);
});

test("welcome delivery is tied to a stable user id", async () => {
  let messageId: string | undefined;
  const result = await sendWelcomeEmail({
    env: {
      EMAIL_PROVIDER: "gmail",
      GMAIL_USER: "clipforge@gmail.com",
      GMAIL_APP_PASSWORD: "abcdefghijklmnop",
      EMAIL_FROM: "ClipForge <clipforge@gmail.com>",
      WEB_URL: "https://app.example.test",
    },
    userId: "user-123",
    email: "ana@example.test",
    name: "Ana",
  }, {
    sendGmail: async (message) => {
      messageId = message.messageId;
      return { messageId: "gmail-welcome-123" };
    },
  });

  assert.deepEqual(result, {
    status: "sent",
    provider: "gmail",
    emailId: "gmail-welcome-123",
  });
  assert.match(messageId ?? "", /^<[a-f0-9]{64}@clipforge\.local>$/);
});

test("persistent claim sends welcome only once", async () => {
  const memory = inMemoryPersistence();
  let sendCount = 0;
  const dependencies = {
    persistence: memory.persistence,
    sendGmail: async () => {
      sendCount += 1;
      return { messageId: "gmail-once" };
    },
  };

  const first = await sendWelcomeEmailOnce({ env: gmailEnv, userId: "user-123" }, dependencies);
  const second = await sendWelcomeEmailOnce({ env: gmailEnv, userId: "user-123" }, dependencies);

  assert.equal(first.status, "sent");
  assert.deepEqual(second, { status: "skipped", reason: "already_sent_or_ineligible" });
  assert.equal(sendCount, 1);
  assert.equal(memory.wasSent(), true);
});

test("a failed welcome delivery releases the claim for a later retry", async () => {
  const memory = inMemoryPersistence();
  await assert.rejects(
    sendWelcomeEmailOnce({ env: gmailEnv, userId: "user-456" }, {
      persistence: memory.persistence,
      sendGmail: async () => { throw new Error("temporary SMTP failure"); },
    }),
    /temporary SMTP failure/,
  );

  const retried = await sendWelcomeEmailOnce({ env: gmailEnv, userId: "user-456" }, {
    persistence: memory.persistence,
    sendGmail: async () => ({ messageId: "gmail-retry" }),
  });
  assert.equal(retried.status, "sent");
  assert.equal(memory.wasSent(), true);
});
