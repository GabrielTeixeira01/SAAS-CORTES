import type { WorkerEnv } from "./env.js";
import nodemailer from "nodemailer";

const RESEND_EMAILS_URL = "https://api.resend.com/emails";

type EmailNotificationEnv = Pick<
  WorkerEnv,
  | "EMAIL_FROM"
  | "EMAIL_NOTIFICATIONS_ENABLED"
  | "EMAIL_PROVIDER"
  | "EMAIL_REPLY_TO"
  | "GMAIL_APP_PASSWORD"
  | "GMAIL_USER"
  | "RESEND_API_KEY"
  | "WEB_URL"
>;

interface ProjectReadyEmailInput {
  env: EmailNotificationEnv;
  processingJobId: string;
  projectId: string;
  projectName: string;
  recipientEmail: string;
  recipientName?: string | null;
  clipCount: number;
}

interface NotificationDependencies {
  fetch?: typeof globalThis.fetch;
  sendGmail?: (message: {
    from: string;
    to: string;
    replyTo?: string;
    subject: string;
    html: string;
    text: string;
    messageId: string;
  }) => Promise<{ messageId?: string }>;
  timeoutMs?: number;
}

export type ProjectReadyEmailResult =
  | { status: "sent"; emailId: string | null }
  | { status: "skipped"; reason: "disabled" | "not_configured" };

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

export function projectReadyUrl(webUrl: string, projectId: string): string {
  const url = new URL(webUrl);
  url.searchParams.set("view", "project");
  url.searchParams.set("project", projectId);
  return url.toString();
}

export function projectReadyAnimationUrl(webUrl: string): string {
  const url = new URL(webUrl);
  url.pathname = `${url.pathname.replace(/\/$/, "")}/email/project-ready-animation.gif`;
  url.search = "";
  url.hash = "";
  return url.toString();
}

export function projectReadyEmailContent(input: {
  projectName: string;
  recipientName?: string | null;
  clipCount: number;
  projectUrl: string;
  animationUrl?: string;
}): { subject: string; html: string; text: string } {
  const projectName = input.projectName.trim() || "Seu projeto";
  const greetingName = input.recipientName?.trim();
  const greeting = greetingName ? `Olá, ${greetingName}!` : "Olá!";
  const clipLabel = input.clipCount === 1 ? "1 clipe foi criado" : `${input.clipCount} clipes foram criados`;
  const safeProjectName = escapeHtml(projectName);
  const safeGreeting = escapeHtml(greeting);
  const safeClipLabel = escapeHtml(clipLabel);
  const safeProjectUrl = escapeHtml(input.projectUrl);
  const safeAnimationUrl = input.animationUrl ? escapeHtml(input.animationUrl) : null;

  return {
    subject: `Seu projeto “${projectName}” está pronto`,
    text: `${greeting}\n\nSeu projeto “${projectName}” terminou de ser processado e ${clipLabel}.\n\nAcesse o ClipForge: ${input.projectUrl}\n\n— Equipe ClipForge`,
    html: `<!doctype html>
<html lang="pt-BR">
  <body style="margin:0;background:#0b0d10;color:#f7f7f8;font-family:Arial,sans-serif;padding:32px 16px">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#14171c;border:1px solid #292e36;border-radius:18px;padding:36px">
        <tr><td style="font-size:22px;font-weight:700;color:#b8ff5a;padding-bottom:28px">ClipForge</td></tr>
        ${safeAnimationUrl ? `<tr><td align="center" style="padding:0 0 28px"><img src="${safeAnimationUrl}" width="266" height="200" alt="Seus clipes estão prontos" style="display:block;width:100%;max-width:266px;height:auto;border:0;border-radius:10px" /></td></tr>` : ""}
        <tr><td style="font-size:18px;font-weight:700;padding-bottom:14px">${safeGreeting}</td></tr>
        <tr><td style="font-size:15px;line-height:1.65;color:#c9cdd4;padding-bottom:26px">Seu projeto <strong style="color:#fff">“${safeProjectName}”</strong> terminou de ser processado e ${safeClipLabel}.</td></tr>
        <tr><td style="padding-bottom:30px"><a href="${safeProjectUrl}" style="display:inline-block;background:#b8ff5a;color:#10130d;text-decoration:none;font-weight:700;padding:13px 22px;border-radius:10px">Ver meu projeto</a></td></tr>
        <tr><td style="font-size:12px;line-height:1.5;color:#7f8792;border-top:1px solid #292e36;padding-top:22px">Você recebeu este aviso porque iniciou um processamento no ClipForge.</td></tr>
      </table>
    </td></tr></table>
  </body>
</html>`,
  };
}

export async function sendProjectReadyEmail(
  input: ProjectReadyEmailInput,
  dependencies: NotificationDependencies = { fetch: globalThis.fetch },
): Promise<ProjectReadyEmailResult> {
  if (!input.env.EMAIL_NOTIFICATIONS_ENABLED) {
    return { status: "skipped", reason: "disabled" };
  }
  if (!input.env.EMAIL_FROM) {
    return { status: "skipped", reason: "not_configured" };
  }
  if (
    input.env.EMAIL_PROVIDER === "gmail" &&
    (!input.env.GMAIL_USER || !input.env.GMAIL_APP_PASSWORD)
  ) {
    return { status: "skipped", reason: "not_configured" };
  }
  if (input.env.EMAIL_PROVIDER === "resend" && !input.env.RESEND_API_KEY) {
    return { status: "skipped", reason: "not_configured" };
  }

  const projectUrl = projectReadyUrl(input.env.WEB_URL, input.projectId);
  const content = projectReadyEmailContent({
    projectName: input.projectName,
    ...(input.recipientName !== undefined ? { recipientName: input.recipientName } : {}),
    clipCount: input.clipCount,
    projectUrl,
    animationUrl: projectReadyAnimationUrl(input.env.WEB_URL),
  });

  if (input.env.EMAIL_PROVIDER === "gmail") {
    const message = {
      from: input.env.EMAIL_FROM,
      to: input.recipientEmail,
      ...(input.env.EMAIL_REPLY_TO ? { replyTo: input.env.EMAIL_REPLY_TO } : {}),
      subject: content.subject,
      html: content.html,
      text: content.text,
      messageId: `<clipforge-project-ready-${input.processingJobId}@clipforge.local>`,
    };
    if (dependencies.sendGmail) {
      const result = await dependencies.sendGmail(message);
      return { status: "sent", emailId: result.messageId ?? null };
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
      return { status: "sent", emailId: result.messageId || null };
    } finally {
      transporter.close();
    }
  }

  const response = await (dependencies.fetch ?? globalThis.fetch)(RESEND_EMAILS_URL, {
    method: "POST",
    signal: AbortSignal.timeout(dependencies.timeoutMs ?? 10_000),
    headers: {
      Authorization: `Bearer ${input.env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
      "Idempotency-Key": `clipforge-project-ready-${input.processingJobId}`,
    },
    body: JSON.stringify({
      from: input.env.EMAIL_FROM,
      to: [input.recipientEmail],
      ...(input.env.EMAIL_REPLY_TO ? { reply_to: input.env.EMAIL_REPLY_TO } : {}),
      subject: content.subject,
      html: content.html,
      text: content.text,
      tags: [{ name: "notification", value: "project_ready" }],
    }),
  });

  const responseText = await response.text();
  if (!response.ok) {
    throw new Error(`Resend rejected the project-ready email with HTTP ${response.status}: ${responseText.slice(0, 500)}`);
  }
  let emailId: string | null = null;
  try {
    const payload = JSON.parse(responseText) as { id?: unknown };
    if (typeof payload.id === "string") emailId = payload.id;
  } catch {
    // A successful response without JSON still means Resend accepted the email.
  }
  return { status: "sent", emailId };
}
