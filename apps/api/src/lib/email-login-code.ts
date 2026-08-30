import { createHmac, randomInt } from "node:crypto";
import { lookup as lookupAddress, resolveMx } from "node:dns/promises";
import { sendTransactionalEmail, type TransactionalEmailDependencies, type TransactionalEmailEnv } from "./transactional-email.js";

export const EMAIL_LOGIN_CODE_TTL_MS = 10 * 60 * 1_000;
export const EMAIL_LOGIN_CODE_MAX_ATTEMPTS = 5;

export async function emailDomainAcceptsMail(
  email: string,
  mxLookup: (domain: string) => Promise<Array<{ exchange: string; priority: number }>> = resolveMx,
  fallbackLookup: (domain: string) => Promise<{ address: string }> = (domain) => lookupAddress(domain),
): Promise<boolean> {
  const separator = email.lastIndexOf("@");
  const domain = separator >= 0 ? email.slice(separator + 1).trim().toLowerCase() : "";
  if (!domain) return false;
  try {
    const records = await mxLookup(domain);
    return records.some((record) => record.exchange.trim().length > 0);
  } catch {
    try {
      const address = await fallbackLookup(domain);
      return address.address.trim().length > 0;
    } catch {
      return false;
    }
  }
}

export function createEmailLoginCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, "0");
}

export function emailLoginCodeHash(secret: string, userId: string, code: string): string {
  return createHmac("sha256", secret).update(`${userId}:${code}`).digest("hex");
}

export async function sendEmailLoginCode(
  input: {
    env: TransactionalEmailEnv;
    email: string;
    code: string;
    codeId: string;
  },
  dependencies: TransactionalEmailDependencies = {},
): Promise<boolean> {
  const result = await sendTransactionalEmail({
    env: input.env,
    to: input.email,
    subject: `${input.code} é seu código de acesso do ClipForge`,
    text: `Seu código de acesso ao ClipForge é ${input.code}. Ele expira em 10 minutos e pode ser usado apenas uma vez. Se você não solicitou este código, ignore esta mensagem.`,
    html: `<div style="font-family:Arial,sans-serif;background:#111;color:#f5f5f5;padding:32px"><h1 style="color:#b8ff5a">ClipForge AI</h1><p>Use o código abaixo para entrar na sua conta:</p><p style="margin:24px 0;font-size:34px;font-weight:800;letter-spacing:8px;color:#fff">${input.code}</p><p style="color:#aaa">O código expira em 10 minutos e pode ser usado apenas uma vez.</p><p style="color:#777;font-size:12px">Se você não solicitou este código, ignore esta mensagem.</p></div>`,
    idempotencyKey: `clipforge-email-login-${input.codeId}`,
    tags: [{ name: "notification", value: "email_login" }],
  }, dependencies);
  return result.status === "sent";
}
