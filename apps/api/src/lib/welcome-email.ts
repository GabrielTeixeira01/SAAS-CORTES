import { prisma } from "@clipforge/database";
import {
  sendTransactionalEmail,
  type TransactionalEmailDependencies,
  type TransactionalEmailEnv,
  type TransactionalEmailResult,
} from "./transactional-email.js";

const WELCOME_EMAIL_CLAIM_TTL_MS = 5 * 60_000;

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("'", "&#039;");
}

function displayName(value: string | null | undefined): string {
  return value?.trim().replace(/[\r\n]+/g, " ").slice(0, 160) || "Criador";
}

export function welcomeEmailContent(input: {
  name?: string | null | undefined;
  webUrl: string;
}): { subject: string; text: string; html: string } {
  const name = displayName(input.name);
  const safeName = escapeHtml(name);
  const safeWebUrl = escapeHtml(input.webUrl);
  return {
    subject: `Bem-vindo(a) ao ClipForge, ${name}!`,
    text: `Olá, ${name}!\n\nSua conta no ClipForge está pronta. Envie seu primeiro vídeo e transforme os melhores momentos em clipes curtos.\n\nAbrir meu estúdio: ${input.webUrl}\n\n— Equipe ClipForge`,
    html: `<!doctype html>
<html lang="pt-BR">
  <body style="margin:0;background:#0b0d10;color:#f7f7f8;font-family:Arial,sans-serif;padding:32px 16px">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#14171c;border:1px solid #292e36;border-radius:18px;padding:36px">
        <tr><td style="font-size:22px;font-weight:700;color:#b8ff5a;padding-bottom:28px">ClipForge</td></tr>
        <tr><td style="font-size:22px;font-weight:700;padding-bottom:14px">Bem-vindo(a), ${safeName}!</td></tr>
        <tr><td style="font-size:15px;line-height:1.65;color:#c9cdd4;padding-bottom:26px">Sua conta está pronta. Envie seu primeiro vídeo e deixe a IA encontrar e transformar os melhores momentos em clipes curtos.</td></tr>
        <tr><td style="padding-bottom:30px"><a href="${safeWebUrl}" style="display:inline-block;background:#b8ff5a;color:#10130d;text-decoration:none;font-weight:700;padding:13px 22px;border-radius:10px">Abrir meu estúdio</a></td></tr>
        <tr><td style="font-size:12px;line-height:1.5;color:#7f8792;border-top:1px solid #292e36;padding-top:22px">Você recebeu este e-mail porque criou uma conta no ClipForge.</td></tr>
      </table>
    </td></tr></table>
  </body>
</html>`,
  };
}

export async function sendWelcomeEmail(input: {
  env: TransactionalEmailEnv & { WEB_URL: string };
  userId: string;
  email: string;
  name?: string | null | undefined;
}, dependencies: TransactionalEmailDependencies = {}): Promise<TransactionalEmailResult> {
  const content = welcomeEmailContent({ name: input.name, webUrl: input.env.WEB_URL });
  return sendTransactionalEmail({
    env: input.env,
    to: input.email,
    subject: content.subject,
    text: content.text,
    html: content.html,
    idempotencyKey: `clipforge-welcome-${input.userId}`,
    tags: [{ name: "notification", value: "welcome" }],
  }, dependencies);
}

export type WelcomeEmailOnceResult =
  | TransactionalEmailResult
  | { status: "skipped"; reason: "already_sent_or_ineligible" };

interface WelcomeEmailPersistence {
  claim(input: { userId: string; claimedAt: Date; staleBefore: Date }): Promise<boolean>;
  recipient(userId: string): Promise<{
    email: string;
    name: string | null;
    username: string | null;
  } | null>;
  markSent(input: { userId: string; claimedAt: Date; sentAt: Date }): Promise<void>;
  release(input: { userId: string; claimedAt: Date }): Promise<void>;
}

interface WelcomeEmailOnceDependencies extends TransactionalEmailDependencies {
  now?: () => Date;
  persistence?: WelcomeEmailPersistence;
}

const prismaWelcomeEmailPersistence: WelcomeEmailPersistence = {
  async claim(input) {
    const result = await prisma.user.updateMany({
      where: {
        id: input.userId,
        deletedAt: null,
        emailVerifiedAt: { not: null },
        welcomeEmailSentAt: null,
        OR: [
          { welcomeEmailClaimedAt: null },
          { welcomeEmailClaimedAt: { lt: input.staleBefore } },
        ],
      },
      data: { welcomeEmailClaimedAt: input.claimedAt },
    });
    return result.count === 1;
  },
  async recipient(userId) {
    return prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, name: true, username: true },
    });
  },
  async markSent(input) {
    await prisma.user.updateMany({
      where: {
        id: input.userId,
        welcomeEmailClaimedAt: input.claimedAt,
        welcomeEmailSentAt: null,
      },
      data: {
        welcomeEmailSentAt: input.sentAt,
        welcomeEmailClaimedAt: null,
      },
    });
  },
  async release(input) {
    await prisma.user.updateMany({
      where: {
        id: input.userId,
        welcomeEmailClaimedAt: input.claimedAt,
        welcomeEmailSentAt: null,
      },
      data: { welcomeEmailClaimedAt: null },
    });
  },
};

export async function sendWelcomeEmailOnce(input: {
  env: TransactionalEmailEnv & { WEB_URL: string };
  userId: string;
}, dependencies: WelcomeEmailOnceDependencies = {}): Promise<WelcomeEmailOnceResult> {
  const persistence = dependencies.persistence ?? prismaWelcomeEmailPersistence;
  const claimedAt = dependencies.now?.() ?? new Date();
  const staleBefore = new Date(claimedAt.getTime() - WELCOME_EMAIL_CLAIM_TTL_MS);
  const claimed = await persistence.claim({ userId: input.userId, claimedAt, staleBefore });
  if (!claimed) {
    return { status: "skipped", reason: "already_sent_or_ineligible" };
  }

  try {
    const user = await persistence.recipient(input.userId);
    if (!user) {
      await persistence.release({ userId: input.userId, claimedAt });
      return { status: "skipped", reason: "already_sent_or_ineligible" };
    }

    const delivery = await sendWelcomeEmail({
      env: input.env,
      userId: input.userId,
      email: user.email,
      name: user.name ?? user.username,
    }, dependencies);
    if (delivery.status === "skipped") {
      await persistence.release({ userId: input.userId, claimedAt });
      return delivery;
    }

    await persistence.markSent({
      userId: input.userId,
      claimedAt,
      sentAt: dependencies.now?.() ?? new Date(),
    });
    return delivery;
  } catch (error) {
    await persistence.release({ userId: input.userId, claimedAt }).catch(() => undefined);
    throw error;
  }
}
