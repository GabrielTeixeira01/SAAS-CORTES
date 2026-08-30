import { describe, expect, it, vi } from "vitest";
import { projectReadyAnimationUrl, projectReadyEmailContent, projectReadyUrl, sendProjectReadyEmail } from "./notifications.js";

const configuredEnv = {
  EMAIL_FROM: "ClipForge <projetos@clipforge.test>",
  EMAIL_NOTIFICATIONS_ENABLED: true,
  EMAIL_PROVIDER: "resend" as const,
  EMAIL_REPLY_TO: "suporte@clipforge.test",
  RESEND_API_KEY: "re_test_key",
  WEB_URL: "https://app.clipforge.test",
};

describe("project-ready email", () => {
  it("builds a direct link to the completed project", () => {
    expect(projectReadyUrl(configuredEnv.WEB_URL, "project-123"))
      .toBe("https://app.clipforge.test/?view=project&project=project-123");
  });

  it("links to the hosted project-ready animation", () => {
    expect(projectReadyAnimationUrl(configuredEnv.WEB_URL))
      .toBe("https://app.clipforge.test/email/project-ready-animation.gif");
  });

  it("escapes user-controlled values in the HTML message", () => {
    const content = projectReadyEmailContent({
      projectName: '<Projeto "especial">',
      recipientName: "Ana & João",
      clipCount: 2,
      projectUrl: "https://app.clipforge.test/?project=1&view=project",
      animationUrl: "https://app.clipforge.test/email/project-ready-animation.gif",
    });
    expect(content.html).toContain("Ana &amp; João");
    expect(content.html).toContain("&lt;Projeto &quot;especial&quot;&gt;");
    expect(content.html).not.toContain('<Projeto "especial">');
    expect(content.html).toContain('project-ready-animation.gif');
    expect(content.html).toContain('alt="Seus clipes estão prontos"');
  });

  it("sends through Resend with an idempotency key", async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>(async (_input, _init) =>
      new Response(JSON.stringify({ id: "email_123" }), { status: 200 }));
    const result = await sendProjectReadyEmail({
      env: configuredEnv,
      processingJobId: "job-123",
      projectId: "project-123",
      projectName: "Podcast 42",
      recipientEmail: "usuario@example.com",
      recipientName: "Maria",
      clipCount: 4,
    }, { fetch: fetchMock });

    expect(result).toEqual({ status: "sent", emailId: "email_123" });
    expect(fetchMock).toHaveBeenCalledOnce();
    const request = fetchMock.mock.calls[0]?.[1];
    expect(request?.headers).toMatchObject({
      "Idempotency-Key": "clipforge-project-ready-job-123",
    });
    expect(request?.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(request?.body))).toMatchObject({
      from: configuredEnv.EMAIL_FROM,
      to: ["usuario@example.com"],
      reply_to: configuredEnv.EMAIL_REPLY_TO,
    });
  });

  it("does not call the provider before credentials are configured", async () => {
    const fetchMock = vi.fn();
    const result = await sendProjectReadyEmail({
      env: { ...configuredEnv, RESEND_API_KEY: undefined },
      processingJobId: "job-123",
      projectId: "project-123",
      projectName: "Projeto",
      recipientEmail: "usuario@example.com",
      clipCount: 1,
    }, { fetch: fetchMock });
    expect(result).toEqual({ status: "skipped", reason: "not_configured" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends through Gmail using the configured app password", async () => {
    const sendGmail = vi.fn(async () => ({ messageId: "gmail-message-123" }));
    const result = await sendProjectReadyEmail({
      env: {
        ...configuredEnv,
        EMAIL_PROVIDER: "gmail",
        GMAIL_USER: "clipforge@gmail.com",
        GMAIL_APP_PASSWORD: "app-password",
        RESEND_API_KEY: undefined,
      },
      processingJobId: "job-456",
      projectId: "project-456",
      projectName: "Projeto Gmail",
      recipientEmail: "usuario@example.com",
      recipientName: "Ana",
      clipCount: 3,
    }, { sendGmail });

    expect(result).toEqual({ status: "sent", emailId: "gmail-message-123" });
    expect(sendGmail).toHaveBeenCalledOnce();
    expect(sendGmail).toHaveBeenCalledWith(expect.objectContaining({
      from: configuredEnv.EMAIL_FROM,
      to: "usuario@example.com",
      replyTo: configuredEnv.EMAIL_REPLY_TO,
      messageId: "<clipforge-project-ready-job-456@clipforge.local>",
    }));
  });
});
