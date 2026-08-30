import { createHash, randomBytes } from "node:crypto";
import { sendTransactionalEmail } from "./transactional-email.js";

export const EMAIL_VERIFICATION_TTL_MS = 24 * 60 * 60 * 1_000;

export function createEmailVerificationToken(): string {
  return randomBytes(32).toString("base64url");
}

export function emailVerificationTokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function buildEmailVerificationUrl(webUrl: string, token: string): string {
  const url = new URL(webUrl);
  url.hash = new URLSearchParams({ verify_email_token: token }).toString();
  return url.toString();
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export async function sendEmailVerificationEmail(
  input: {
    apiKey?: string;
    provider?: "resend" | "gmail";
    gmailUser?: string;
    gmailAppPassword?: string;
    from?: string;
    replyTo?: string;
    email: string;
    verificationUrl: string;
    tokenId: string;
  },
  dependencies: {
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
  } = {},
): Promise<boolean> {
  const safeUrl = escapeHtml(input.verificationUrl);
  const result = await sendTransactionalEmail({
    env: {
      EMAIL_PROVIDER: input.provider ?? "resend",
      ...(input.apiKey ? { RESEND_API_KEY: input.apiKey } : {}),
      ...(input.gmailUser ? { GMAIL_USER: input.gmailUser } : {}),
      ...(input.gmailAppPassword ? { GMAIL_APP_PASSWORD: input.gmailAppPassword } : {}),
      ...(input.from ? { EMAIL_FROM: input.from } : {}),
      ...(input.replyTo ? { EMAIL_REPLY_TO: input.replyTo } : {}),
    },
    to: input.email,
    subject: "Confirme seu e-mail no ClipForge",
    text: `Confirme seu e-mail para liberar uploads e processamentos no ClipForge. O link expira em 24 horas: ${input.verificationUrl}`,
    html: `<div style="font-family:Arial,sans-serif;background:#111;color:#f5f5f5;padding:32px"><h1 style="color:#b8ff5a">ClipForge AI</h1><p>Confirme seu e-mail para liberar uploads e processamentos.</p><p><a href="${safeUrl}" style="display:inline-block;padding:12px 18px;border-radius:9px;background:#b8ff5a;color:#111;text-decoration:none;font-weight:700">Confirmar e-mail</a></p><p style="color:#999">O link expira em 24 horas e só pode ser usado uma vez.</p></div>`,
    idempotencyKey: `clipforge-email-verification-${input.tokenId}`,
    tags: [{ name: "notification", value: "email_verification" }],
  }, dependencies);
  return result.status === "sent";
}
