import { createHash } from "node:crypto";
import nodemailer from "nodemailer";

const RESEND_EMAILS_URL = "https://api.resend.com/emails";

export interface TransactionalEmailEnv {
  EMAIL_PROVIDER: "resend" | "gmail";
  RESEND_API_KEY?: string | undefined;
  GMAIL_USER?: string | undefined;
  GMAIL_APP_PASSWORD?: string | undefined;
  EMAIL_FROM?: string | undefined;
  EMAIL_REPLY_TO?: string | undefined;
}

export interface TransactionalEmailInput {
  env: TransactionalEmailEnv;
  to: string;
  subject: string;
  text: string;
  html: string;
  idempotencyKey: string;
  tags?: Array<{ name: string; value: string }>;
}

export interface TransactionalEmailDependencies {
  fetchImpl?: typeof fetch;
  sendGmail?: (message: {
    from: string;
    to: string;
    replyTo?: string;
    subject: string;
    text: string;
    html: string;
    messageId: string;
  }) => Promise<{ messageId?: string }>;
  timeoutMs?: number;
}

export type TransactionalEmailResult =
  | { status: "sent"; provider: "resend" | "gmail"; emailId: string | null }
  | { status: "skipped"; reason: "not_configured" };

function stableMessageId(idempotencyKey: string): string {
  const digest = createHash("sha256").update(idempotencyKey).digest("hex");
  return `<${digest}@clipforge.local>`;
}

export async function sendTransactionalEmail(
  input: TransactionalEmailInput,
  dependencies: TransactionalEmailDependencies = {},
): Promise<TransactionalEmailResult> {
  if (!input.env.EMAIL_FROM) return { status: "skipped", reason: "not_configured" };

  if (input.env.EMAIL_PROVIDER === "gmail") {
    if (!input.env.GMAIL_USER || !input.env.GMAIL_APP_PASSWORD) {
      return { status: "skipped", reason: "not_configured" };
    }
    const message = {
      from: input.env.EMAIL_FROM,
      to: input.to,
      ...(input.env.EMAIL_REPLY_TO ? { replyTo: input.env.EMAIL_REPLY_TO } : {}),
      subject: input.subject,
      text: input.text,
      html: input.html,
      messageId: stableMessageId(input.idempotencyKey),
    };
    if (dependencies.sendGmail) {
      const result = await dependencies.sendGmail(message);
      return { status: "sent", provider: "gmail", emailId: result.messageId ?? null };
    }

    const timeoutMs = dependencies.timeoutMs ?? 10_000;
    const transporter = nodemailer.createTransport({
      service: "gmail",
      auth: {
        user: input.env.GMAIL_USER,
        pass: input.env.GMAIL_APP_PASSWORD,
      },
      connectionTimeout: timeoutMs,
      greetingTimeout: timeoutMs,
      socketTimeout: timeoutMs,
    });
    try {
      const result = await transporter.sendMail(message);
      return { status: "sent", provider: "gmail", emailId: result.messageId || null };
    } finally {
      transporter.close();
    }
  }

  if (!input.env.RESEND_API_KEY) return { status: "skipped", reason: "not_configured" };
  const response = await (dependencies.fetchImpl ?? fetch)(RESEND_EMAILS_URL, {
    method: "POST",
    headers: {
      authorization: `Bearer ${input.env.RESEND_API_KEY}`,
      "content-type": "application/json",
      "idempotency-key": input.idempotencyKey,
    },
    body: JSON.stringify({
      from: input.env.EMAIL_FROM,
      to: [input.to],
      ...(input.env.EMAIL_REPLY_TO ? { reply_to: input.env.EMAIL_REPLY_TO } : {}),
      subject: input.subject,
      text: input.text,
      html: input.html,
      ...(input.tags ? { tags: input.tags } : {}),
    }),
    signal: AbortSignal.timeout(dependencies.timeoutMs ?? 10_000),
  });
  const responseText = await response.text();
  if (!response.ok) {
    throw new Error(`Resend rejected transactional email with HTTP ${response.status}`);
  }
  let emailId: string | null = null;
  try {
    const payload = JSON.parse(responseText) as { id?: unknown };
    if (typeof payload.id === "string") emailId = payload.id;
  } catch {
    // A successful non-JSON response still means the provider accepted the email.
  }
  return { status: "sent", provider: "resend", emailId };
}
