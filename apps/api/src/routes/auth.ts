import type { FastifyPluginAsync, FastifyReply } from "fastify";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  AuthProvider,
  ensureCreditWalletInTransaction,
  Prisma,
  prisma,
} from "@clipforge/database";
import { AppError } from "@clipforge/shared";
import { consumeGoogleHandoff, createGoogleHandoff } from "@clipforge/queue";
import { z } from "zod";
import { getEnv } from "../config/env.js";
import { normalizeAvatarDataUrl } from "../lib/avatar.js";
import {
  buildEmailVerificationUrl,
  createEmailVerificationToken,
  EMAIL_VERIFICATION_TTL_MS,
  emailVerificationTokenHash,
  sendEmailVerificationEmail,
} from "../lib/email-verification.js";
import {
  cookieValue,
  createOAuthState,
  createSessionToken,
  expiredSessionCookie,
  hashPassword,
  SESSION_COOKIE_NAME,
  sessionCookie,
  sessionTokenHash,
  verifyOAuthState,
  verifyPassword,
} from "../lib/local-auth.js";
import {
  existingPasswordSchema,
  newPasswordSchema,
} from "../lib/password-policy.js";
import {
  createEmailLoginCode,
  emailDomainAcceptsMail,
  EMAIL_LOGIN_CODE_MAX_ATTEMPTS,
  EMAIL_LOGIN_CODE_TTL_MS,
  emailLoginCodeHash,
  sendEmailLoginCode,
} from "../lib/email-login-code.js";
import { sendTransactionalEmail } from "../lib/transactional-email.js";
import { sendWelcomeEmailOnce } from "../lib/welcome-email.js";

const usernameSchema = z
  .string({ required_error: "O nome de usuário é obrigatório." })
  .trim()
  .min(3, "O nome de usuário deve ter pelo menos 3 caracteres.")
  .max(40, "O nome de usuário deve ter no máximo 40 caracteres.")
  .regex(
    /^[\p{L}\p{N}._-]+$/u,
    "Use apenas letras, números, ponto, hífen ou sublinhado no nome de usuário.",
  );

const emailSchema = z
  .string({ required_error: "O e-mail é obrigatório." })
  .trim()
  .min(1, "O e-mail é obrigatório.")
  .email("Informe um endereço de e-mail válido.")
  .max(320, "O e-mail informado é muito longo.")
  .transform((email) => email.toLowerCase());

const registerCredentialsSchema = z.object({
  username: usernameSchema,
  email: emailSchema,
  password: newPasswordSchema,
});

const loginCredentialsSchema = z.object({
  email: emailSchema,
  password: existingPasswordSchema,
});
const requestEmailLoginCodeSchema = z.object({ email: emailSchema });
const verifyEmailLoginCodeSchema = z.object({
  email: emailSchema,
  code: z.string().trim().regex(/^\d{6}$/, "Digite o código de 6 dígitos."),
});

const resetTokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
const fallbackPasswordHash = hashPassword(randomBytes(32).toString("base64url"));
const AUTH_TRANSACTION_OPTIONS = { maxWait: 15_000, timeout: 30_000 } as const;

function localAuthEnv() {
  const env = getEnv();
  if (env.AUTH_MODE !== "local") {
    throw new AppError(
      "BAD_REQUEST",
      "O login local não está habilitado neste ambiente.",
      400,
    );
  }
  return env;
}

function sessionUser(user: { id: string; email: string; name: string | null; username: string | null; avatarUrl: string | null; authProvider: AuthProvider; emailVerifiedAt: Date | null }) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    username: user.username,
    avatarUrl: user.avatarUrl,
    authProvider: user.authProvider,
    emailVerifiedAt: user.emailVerifiedAt?.toISOString() ?? null,
  };
}

async function issueEmailVerification(userId: string, env: ReturnType<typeof getEnv>) {
  const token = createEmailVerificationToken();
  const now = new Date();
  const record = await prisma.$transaction(async (transaction) => {
    await transaction.$queryRaw`
      SELECT "id" FROM "users" WHERE "id" = ${userId}::uuid FOR UPDATE
    `;
    const user = await transaction.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: { id: true, email: true, authProvider: true, emailVerifiedAt: true },
    });
    if (!user) throw new AppError("NOT_FOUND", "Conta não encontrada.", 404);
    if (user.authProvider !== AuthProvider.LOCAL) {
      throw new AppError("BAD_REQUEST", "Esta conta já usa um provedor com e-mail verificado.", 400);
    }
    if (user.emailVerifiedAt) return null;
    await transaction.emailVerificationToken.updateMany({
      where: { userId, usedAt: null },
      data: { usedAt: now },
    });
    const verification = await transaction.emailVerificationToken.create({
      data: {
        userId,
        tokenHash: emailVerificationTokenHash(token),
        expiresAt: new Date(now.getTime() + EMAIL_VERIFICATION_TTL_MS),
      },
    });
    return { verification, email: user.email };
  }, AUTH_TRANSACTION_OPTIONS);

  if (!record) return { alreadyVerified: true as const };
  const verificationUrl = buildEmailVerificationUrl(env.WEB_URL, token);
  const sent = await sendEmailVerificationEmail({
    provider: env.EMAIL_PROVIDER,
    ...(env.RESEND_API_KEY ? { apiKey: env.RESEND_API_KEY } : {}),
    ...(env.GMAIL_USER ? { gmailUser: env.GMAIL_USER } : {}),
    ...(env.GMAIL_APP_PASSWORD ? { gmailAppPassword: env.GMAIL_APP_PASSWORD } : {}),
    ...(env.EMAIL_FROM ? { from: env.EMAIL_FROM } : {}),
    ...(env.EMAIL_REPLY_TO ? { replyTo: env.EMAIL_REPLY_TO } : {}),
    email: record.email,
    verificationUrl,
    tokenId: record.verification.id,
  });
  return {
    alreadyVerified: false as const,
    sent,
    ...(env.NODE_ENV !== "production" ? { developmentVerificationUrl: verificationUrl } : {}),
  };
}

async function createUserSession(
  userId: string,
  authVersion: number,
  env: ReturnType<typeof getEnv>,
) {
  const token = createSessionToken();
  const now = new Date();
  const expiresAt = new Date(
    now.getTime() + env.AUTH_SESSION_TTL_HOURS * 60 * 60 * 1_000,
  );
  await prisma.$transaction(async (transaction) => {
    // Lock the user row and verify the credential version before creating the
    // session. Password changes use the same row lock, closing the race where
    // a login with the old password could finish after all sessions were revoked.
    const currentCredential = await transaction.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM "users"
      WHERE "id" = ${userId}::uuid
        AND "auth_version" = ${authVersion}
        AND "deleted_at" IS NULL
      FOR UPDATE
    `;
    if (currentCredential.length !== 1) {
      throw new AppError(
        "UNAUTHORIZED",
        "A conta foi alterada durante o login. Tente novamente.",
        401,
      );
    }
    await transaction.userSession.updateMany({
      where: { userId, revokedAt: null, expiresAt: { lte: now } },
      data: { revokedAt: now },
    });
    await transaction.userSession.create({
      data: {
        userId,
        tokenHash: sessionTokenHash(token),
        authVersion,
        expiresAt,
      },
    });
  }, AUTH_TRANSACTION_OPTIONS);
  return token;
}

async function authenticatedReply(
  reply: FastifyReply,
  user: { id: string; email: string; name: string | null; username: string | null; avatarUrl: string | null; authProvider: AuthProvider; authVersion: number; emailVerifiedAt: Date | null },
  env: ReturnType<typeof getEnv>,
  statusCode = 200,
  extra: Record<string, unknown> = {},
) {
  const token = await createUserSession(user.id, user.authVersion, env);
  return reply
    .header(
      "set-cookie",
      sessionCookie(
        token,
        env.AUTH_SESSION_TTL_HOURS,
        env.NODE_ENV === "production",
      ),
    )
    .code(statusCode)
    .send({ user: sessionUser(user), ...extra });
}

type RegistrationInput = z.infer<typeof registerCredentialsSchema>;

async function registrationConflict(input: Pick<RegistrationInput, "email" | "username">) {
  const [emailExists, usernameExists] = await Promise.all([
    prisma.user.findFirst({
      where: { email: { equals: input.email, mode: "insensitive" } },
      select: { id: true },
    }),
    prisma.user.findFirst({
      where: {
        username: { equals: input.username, mode: "insensitive" },
        deletedAt: null,
      },
      select: { id: true },
    }),
  ]);
  if (emailExists) return "email" as const;
  if (usernameExists) return "username" as const;
  return undefined;
}

function throwRegistrationConflict(field: "email" | "username"): never {
  if (field === "email") {
    throw new AppError(
      "CONFLICT",
      "Este e-mail já está cadastrado. Use outro e-mail ou entre na sua conta.",
      409,
      { field },
    );
  }
  throw new AppError(
    "CONFLICT",
    "Este nome de usuário já está em uso. Escolha outro.",
    409,
    { field },
  );
}

async function createLocalUser(input: RegistrationInput, passwordHash: string) {
  return prisma.$transaction(async (transaction) => {
    // Registration must be create-only. An upsert here would let a concurrent
    // request receive a session for an account created by somebody else.
    const createdUser = await transaction.user.create({
      data: {
        authProvider: AuthProvider.LOCAL,
        authProviderUserId: input.email,
        email: input.email,
        name: input.username,
        username: input.username,
        passwordHash,
      },
    });
    await ensureCreditWalletInTransaction(transaction, createdUser.id);
    return createdUser;
  }, AUTH_TRANSACTION_OPTIONS);
}

async function createOrUpdateUser(input: { provider: AuthProvider; providerUserId: string; email: string; name?: string; username?: string; avatarUrl?: string; passwordHash?: string; verified?: boolean }) {
  return prisma.$transaction(async (transaction) => {
    const existingByProvider = await transaction.user.findUnique({ where: { authProvider_authProviderUserId: { authProvider: input.provider, authProviderUserId: input.providerUserId } } });
    const existingByEmail = await transaction.user.findFirst({
      where: { email: { equals: input.email, mode: "insensitive" } },
    });
    if (existingByEmail && !existingByProvider) {
      const verifiedUser = existingByEmail.emailVerifiedAt
        ? existingByEmail
        : await transaction.user.update({
            where: { id: existingByEmail.id },
            data: { emailVerifiedAt: new Date() },
          });
      await ensureCreditWalletInTransaction(transaction, verifiedUser.id);
      return verifiedUser;
    }
    if (existingByEmail && !existingByProvider && existingByEmail.authProvider !== input.provider) throw new AppError("CONFLICT", "Já existe uma conta com este e-mail. Entre com o método usado no cadastro.", 409);
    const existingAvatarUrl = existingByProvider?.avatarUrl ?? existingByEmail?.avatarUrl;
    const providerAvatarUpdate = input.avatarUrl && !existingAvatarUrl?.startsWith("data:image/jpeg;base64,")
      ? { avatarUrl: input.avatarUrl }
      : {};
    const user = await transaction.user.upsert({
      where: { authProvider_authProviderUserId: { authProvider: input.provider, authProviderUserId: input.providerUserId } },
      create: { authProvider: input.provider, authProviderUserId: input.providerUserId, email: input.email, ...(input.name ? { name: input.name } : {}), ...(input.username ? { username: input.username } : {}), ...(input.avatarUrl ? { avatarUrl: input.avatarUrl } : {}), ...(input.passwordHash ? { passwordHash: input.passwordHash } : {}), ...(input.verified ? { emailVerifiedAt: new Date() } : {}) },
      update: { email: input.email, ...(input.name ? { name: input.name } : {}), ...providerAvatarUpdate, ...(input.verified ? { emailVerifiedAt: new Date() } : {}), deletedAt: null },
    });
    await ensureCreditWalletInTransaction(transaction, user.id);
    return user;
  }, AUTH_TRANSACTION_OPTIONS);
}

async function sendPasswordResetEmail(input: { email: string; resetUrl: string; tokenId: string }) {
  const env = getEnv();
  const delivery = await sendTransactionalEmail({
    env,
    to: input.email,
    subject: "Redefina sua senha do ClipForge",
    text: `Recebemos uma solicitação para redefinir sua senha. Use este link em até 30 minutos: ${input.resetUrl}\n\nSe não foi você, ignore este e-mail.`,
    html: `<div style="font-family:Arial,sans-serif;background:#111;color:#f5f5f5;padding:32px"><h1 style="color:#b8ff5a">ClipForge AI</h1><p>Recebemos uma solicitação para redefinir sua senha.</p><p><a href="${input.resetUrl}" style="display:inline-block;padding:12px 18px;border-radius:9px;background:#b8ff5a;color:#111;text-decoration:none;font-weight:700">Criar nova senha</a></p><p style="color:#999">O link expira em 30 minutos. Se não foi você, ignore este e-mail.</p></div>`,
    idempotencyKey: `clipforge-password-reset-${input.tokenId}`,
    tags: [{ name: "notification", value: "password_reset" }],
  });
  return delivery.status === "sent";
}

export const authRoutes: FastifyPluginAsync = async (app) => {
  app.addHook("onSend", async (_request, reply, payload) => {
    reply.header("cache-control", "no-store");
    return payload;
  });

  app.get("/me", async (request) => sessionUser(request.currentUser!));

  app.get("/account-export", async (request, reply) => {
    const userId = request.currentUser!.id;
    const account = await prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        emailVerifiedAt: true,
        name: true,
        username: true,
        authProvider: true,
        createdAt: true,
        updatedAt: true,
        projects: {
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            name: true,
            description: true,
            status: true,
            createdAt: true,
            updatedAt: true,
            archivedAt: true,
            videos: {
              orderBy: { createdAt: "asc" },
              select: {
                id: true,
                sourceType: true,
                status: true,
                originalFilename: true,
                sourceUrl: true,
                sourceMimeType: true,
                sourceSizeBytes: true,
                durationMs: true,
                width: true,
                height: true,
                audioLanguage: true,
                transcriptText: true,
                wordCount: true,
                failureCode: true,
                failureMessage: true,
                uploadedAt: true,
                processedAt: true,
                createdAt: true,
                updatedAt: true,
              },
            },
            jobs: {
              orderBy: { createdAt: "asc" },
              select: {
                id: true,
                videoId: true,
                type: true,
                status: true,
                stage: true,
                progress: true,
                progressDetail: true,
                attempt: true,
                maxAttempts: true,
                errorCode: true,
                errorMessage: true,
                enqueuedAt: true,
                startedAt: true,
                finishedAt: true,
                canceledAt: true,
              },
            },
            clips: {
              orderBy: [{ videoId: "asc" }, { ordinal: "asc" }],
              select: {
                id: true,
                videoId: true,
                ordinal: true,
                revision: true,
                title: true,
                hook: true,
                startMs: true,
                endMs: true,
                durationMs: true,
                viralScore: true,
                justification: true,
                status: true,
                cropMode: true,
                renderSettings: true,
                failureCode: true,
                failureMessage: true,
                renderedAt: true,
                createdAt: true,
                updatedAt: true,
              },
            },
            musicUploads: {
              orderBy: { createdAt: "asc" },
              select: {
                id: true,
                originalFilename: true,
                mimeType: true,
                sizeBytes: true,
                uploadedAt: true,
                createdAt: true,
              },
            },
          },
        },
        subscription: {
          select: {
            status: true,
            billingCycle: true,
            monthlyCreditLimit: true,
            cancelAtPeriodEnd: true,
            currentPeriodStart: true,
            currentPeriodEnd: true,
            endedAt: true,
            plan: { select: { slug: true, name: true } },
          },
        },
        creditWallet: { select: { balance: true, updatedAt: true } },
        creditTransactions: {
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            videoId: true,
            processingJobId: true,
            amount: true,
            balanceAfter: true,
            type: true,
            description: true,
            createdAt: true,
          },
        },
      },
    });
    const date = new Date().toISOString().slice(0, 10);
    reply.header("content-disposition", `attachment; filename="clipforge-account-${date}.json"`);
    return { exportedAt: new Date().toISOString(), account };
  });

  app.post(
    "/avatar",
    { config: { rateLimit: { max: 10, timeWindow: "1 hour" } } },
    async (request) => {
      const input = z.object({ avatarDataUrl: z.string().max(400_000) }).parse(request.body);
      const avatarUrl = normalizeAvatarDataUrl(input.avatarDataUrl);
      const user = await prisma.user.update({
        where: { id: request.currentUser!.id },
        data: { avatarUrl },
      });
      return { user: sessionUser(user) };
    },
  );

  app.post(
    "/register",
    {
      config: {
        auth: false,
        rateLimit: { max: 5, timeWindow: "1 hour" },
      },
    },
    async (request, reply) => {
      const env = localAuthEnv();
      const input = registerCredentialsSchema.parse(request.body);
      const conflict = await registrationConflict(input);
      if (conflict) throwRegistrationConflict(conflict);

      const passwordHash = await hashPassword(input.password);
      let user: Awaited<ReturnType<typeof createLocalUser>>;
      try {
        user = await createLocalUser(input, passwordHash);
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2002"
        ) {
          const concurrentConflict = await registrationConflict(input);
          if (concurrentConflict) throwRegistrationConflict(concurrentConflict);
          throw new AppError(
            "CONFLICT",
            "Não foi possível criar a conta porque este login já está em uso.",
            409,
          );
        }
        throw error;
      }
      let verification: Awaited<ReturnType<typeof issueEmailVerification>> | undefined;
      try {
        verification = await issueEmailVerification(user.id, env);
      } catch (error) {
        request.log.error({ err: error, userId: user.id }, "Verification email could not be sent");
      }
      return authenticatedReply(reply, user, env, 201, {
        verificationRequired: true,
        ...(verification && !verification.alreadyVerified && verification.developmentVerificationUrl
          ? { developmentVerificationUrl: verification.developmentVerificationUrl }
          : {}),
      });
    },
  );

  app.post(
    "/verify-email",
    { config: { auth: false, rateLimit: { max: 20, timeWindow: "15 minutes" } } },
    async (request) => {
      localAuthEnv();
      const input = z.object({ token: z.string().min(20).max(200) }).parse(request.body);
      const usedAt = new Date();
      const verifiedUser = await prisma.$transaction(async (transaction) => {
        const record = await transaction.emailVerificationToken.findUnique({
          where: { tokenHash: emailVerificationTokenHash(input.token) },
          include: { user: true },
        });
        if (
          !record ||
          record.usedAt ||
          record.expiresAt <= usedAt ||
          record.user.deletedAt ||
          record.user.authProvider !== AuthProvider.LOCAL
        ) {
          throw new AppError(
            "UNAUTHORIZED",
            "Este link de verificação é inválido ou expirou. Solicite um novo.",
            401,
          );
        }
        const consumed = await transaction.emailVerificationToken.updateMany({
          where: { id: record.id, usedAt: null, expiresAt: { gt: usedAt } },
          data: { usedAt },
        });
        if (consumed.count !== 1) {
          throw new AppError(
            "UNAUTHORIZED",
            "Este link de verificação é inválido ou expirou. Solicite um novo.",
            401,
          );
        }
        await transaction.user.update({
          where: { id: record.userId },
          data: { emailVerifiedAt: record.user.emailVerifiedAt ?? usedAt },
        });
        await transaction.emailVerificationToken.updateMany({
          where: { userId: record.userId, usedAt: null },
          data: { usedAt },
        });
        await ensureCreditWalletInTransaction(transaction, record.userId);
        return { id: record.user.id };
      }, AUTH_TRANSACTION_OPTIONS);
      try {
        const delivery = await sendWelcomeEmailOnce({
          env: getEnv(),
          userId: verifiedUser.id,
        });
        if (delivery.status === "skipped" && delivery.reason === "not_configured") {
          request.log.warn({ userId: verifiedUser.id }, "Welcome email skipped because email is not configured");
        }
      } catch (error) {
        request.log.error({ err: error, userId: verifiedUser.id }, "Welcome email could not be sent");
      }
      return {
        message: "E-mail confirmado. Uploads e processamentos estão liberados.",
      };
    },
  );

  app.post(
    "/resend-verification",
    { config: { rateLimit: { max: 3, timeWindow: "1 hour" } } },
    async (request) => {
      const env = localAuthEnv();
      const user = request.currentUser!;
      if (user.emailVerifiedAt) return { message: "Seu e-mail já está confirmado." };
      try {
        const verification = await issueEmailVerification(user.id, env);
        return {
          message: verification.alreadyVerified
            ? "Seu e-mail já está confirmado."
            : verification.sent
              ? "Enviamos um novo link de confirmação."
              : "Link de confirmação gerado para desenvolvimento.",
          ...(!verification.alreadyVerified && verification.developmentVerificationUrl
            ? { developmentVerificationUrl: verification.developmentVerificationUrl }
            : {}),
        };
      } catch (error) {
        request.log.error({ err: error, userId: user.id }, "Verification email could not be resent");
        throw new AppError(
          "EMAIL_DELIVERY_FAILED",
          "Não foi possível enviar o e-mail agora. Tente novamente em alguns minutos.",
          503,
        );
      }
    },
  );

  app.post(
    "/email-code/request",
    { config: { auth: false, rateLimit: { max: getEnv().NODE_ENV === "production" ? 5 : 30, timeWindow: "15 minutes" } } },
    async (request) => {
      const env = localAuthEnv();
      const input = requestEmailLoginCodeSchema.parse(request.body);
      const normalizedEmail = input.email.trim().toLowerCase();
      const user = await prisma.user.findFirst({
        where: { email: { equals: normalizedEmail, mode: "insensitive" }, deletedAt: null },
      });
      if (!user && !await emailDomainAcceptsMail(normalizedEmail)) {
        throw new AppError("BAD_REQUEST", "Este dom\u00ednio de e-mail n\u00e3o pode receber mensagens.", 400);
      }
      const principalId = user?.id ?? `signup:${normalizedEmail}`;
      const code = createEmailLoginCode();
      const now = new Date();
      const record = await prisma.$transaction(async (transaction) => {
        if (user) {
          await transaction.emailLoginCode.updateMany({
            where: { userId: user.id, usedAt: null },
            data: { usedAt: now },
          });
          return transaction.emailLoginCode.create({
            data: {
              userId: user.id,
              codeHash: emailLoginCodeHash(env.AUTH_JWT_SECRET!, principalId, code),
              expiresAt: new Date(now.getTime() + EMAIL_LOGIN_CODE_TTL_MS),
            },
          });
        }
        await transaction.emailSignupCode.updateMany({
          where: { email: { equals: normalizedEmail, mode: "insensitive" }, usedAt: null },
          data: { usedAt: now },
        });
        return transaction.emailSignupCode.create({
          data: {
            email: normalizedEmail,
            codeHash: emailLoginCodeHash(env.AUTH_JWT_SECRET!, principalId, code),
            expiresAt: new Date(now.getTime() + EMAIL_LOGIN_CODE_TTL_MS),
          },
        });
      }, AUTH_TRANSACTION_OPTIONS);

      try {
        const sent = await sendEmailLoginCode({
          env,
          email: user?.email ?? normalizedEmail,
          code,
          codeId: record.id,
        });
        if (!sent) throw new Error("Transactional email is not configured");
        return {
          accountExists: Boolean(user),
          message: user
            ? "Enviamos um c\u00f3digo de 6 d\u00edgitos para o seu e-mail."
            : "Enviamos um c\u00f3digo para confirmar seu e-mail e criar sua conta.",
        };
      } catch (error) {
        request.log.error({ err: error, accountExists: Boolean(user) }, "Email access code could not be sent");
        if (user) {
          await prisma.emailLoginCode.updateMany({
            where: { id: record.id, usedAt: null },
            data: { usedAt: new Date() },
          });
        } else {
          await prisma.emailSignupCode.updateMany({
            where: { id: record.id, usedAt: null },
            data: { usedAt: new Date() },
          });
        }
        throw new AppError(
          "EMAIL_DELIVERY_FAILED",
          "N\u00e3o foi poss\u00edvel enviar o c\u00f3digo agora. Tente novamente em alguns minutos.",
          503,
        );
      }
    },
  );

  app.post(
    "/email-code/verify",
    { config: { auth: false, rateLimit: { max: getEnv().NODE_ENV === "production" ? 10 : 50, timeWindow: "15 minutes" } } },
    async (request, reply) => {
      const env = localAuthEnv();
      const input = verifyEmailLoginCodeSchema.parse(request.body);
      const normalizedEmail = input.email.trim().toLowerCase();
      const user = await prisma.user.findFirst({
        where: { email: { equals: normalizedEmail, mode: "insensitive" }, deletedAt: null },
      });
      const principalId = user?.id ?? `signup:${normalizedEmail}`;
      const now = new Date();
      const record = user
        ? await prisma.emailLoginCode.findFirst({
            where: {
              userId: user.id,
              usedAt: null,
              expiresAt: { gt: now },
              attempts: { lt: EMAIL_LOGIN_CODE_MAX_ATTEMPTS },
            },
            orderBy: { createdAt: "desc" },
          })
        : await prisma.emailSignupCode.findFirst({
            where: {
              email: { equals: normalizedEmail, mode: "insensitive" },
              usedAt: null,
              expiresAt: { gt: now },
              attempts: { lt: EMAIL_LOGIN_CODE_MAX_ATTEMPTS },
            },
            orderBy: { createdAt: "desc" },
          });
      if (!record) throw new AppError("UNAUTHORIZED", "C\u00f3digo inv\u00e1lido ou expirado.", 401);

      const candidateHash = emailLoginCodeHash(env.AUTH_JWT_SECRET!, principalId, input.code);
      const matches = timingSafeEqual(Buffer.from(record.codeHash, "hex"), Buffer.from(candidateHash, "hex"));
      if (!matches) {
        if (user) {
          await prisma.emailLoginCode.updateMany({
            where: { id: record.id, usedAt: null, attempts: { lt: EMAIL_LOGIN_CODE_MAX_ATTEMPTS } },
            data: { attempts: { increment: 1 } },
          });
        } else {
          await prisma.emailSignupCode.updateMany({
            where: { id: record.id, usedAt: null, attempts: { lt: EMAIL_LOGIN_CODE_MAX_ATTEMPTS } },
            data: { attempts: { increment: 1 } },
          });
        }
        throw new AppError("UNAUTHORIZED", "C\u00f3digo inv\u00e1lido ou expirado.", 401);
      }

      const result = await prisma.$transaction(async (transaction) => {
        const consumed = user
          ? await transaction.emailLoginCode.updateMany({
              where: { id: record.id, usedAt: null, expiresAt: { gt: now }, attempts: { lt: EMAIL_LOGIN_CODE_MAX_ATTEMPTS } },
              data: { usedAt: now },
            })
          : await transaction.emailSignupCode.updateMany({
              where: { id: record.id, usedAt: null, expiresAt: { gt: now }, attempts: { lt: EMAIL_LOGIN_CODE_MAX_ATTEMPTS } },
              data: { usedAt: now },
            });
        if (consumed.count !== 1) {
          throw new AppError("UNAUTHORIZED", "C\u00f3digo inv\u00e1lido ou expirado.", 401);
        }
        if (user) {
          const updated = await transaction.user.update({
            where: { id: user.id },
            data: { emailVerifiedAt: user.emailVerifiedAt ?? now },
          });
          await transaction.emailLoginCode.updateMany({
            where: { userId: user.id, usedAt: null },
            data: { usedAt: now },
          });
          await ensureCreditWalletInTransaction(transaction, user.id);
          return { user: updated, createdAccount: false };
        }
        const created = await transaction.user.create({
          data: {
            authProvider: AuthProvider.LOCAL,
            email: normalizedEmail,
            emailVerifiedAt: now,
          },
        });
        await transaction.emailSignupCode.updateMany({
          where: { email: { equals: normalizedEmail, mode: "insensitive" }, usedAt: null },
          data: { usedAt: now },
        });
        await ensureCreditWalletInTransaction(transaction, created.id);
        return { user: created, createdAccount: true };
      }, AUTH_TRANSACTION_OPTIONS);

      if (result.createdAccount) {
        try {
          await sendWelcomeEmailOnce({ env, userId: result.user.id });
        } catch (error) {
          request.log.error({ err: error, userId: result.user.id }, "Welcome email could not be sent");
        }
      }
      return authenticatedReply(
        reply,
        result.user,
        env,
        result.createdAccount ? 201 : 200,
        { createdAccount: result.createdAccount },
      );
    },
  );
  app.post(
    "/login",
    {
      config: {
        auth: false,
        rateLimit: { max: 10, timeWindow: "15 minutes" },
      },
    },
    async (request, reply) => {
      const env = localAuthEnv();
      const input = loginCredentialsSchema.parse(request.body);
      const user = await prisma.user.findFirst({
        where: {
          email: { equals: input.email, mode: "insensitive" },
          authProvider: AuthProvider.LOCAL,
          deletedAt: null,
        },
      });
      const storedHash = user?.passwordHash ?? await fallbackPasswordHash;
      const passwordMatches = await verifyPassword(input.password, storedHash);
      if (!user?.passwordHash || !passwordMatches) {
        throw new AppError(
          "UNAUTHORIZED",
          "E-mail ou senha inválidos.",
          401,
        );
      }
      try {
        const delivery = await sendWelcomeEmailOnce({ env, userId: user.id });
        if (delivery.status === "skipped" && delivery.reason === "not_configured") {
          request.log.warn({ userId: user.id }, "Welcome email skipped because email is not configured");
        }
      } catch (error) {
        request.log.error({ err: error, userId: user.id }, "Welcome email could not be sent");
      }
      return authenticatedReply(reply, user, env);
    },
  );

  app.post(
    "/logout",
    { config: { auth: false } },
    async (request, reply) => {
      const env = getEnv();
      const token = cookieValue(request.headers.cookie, SESSION_COOKIE_NAME);
      if (token && env.AUTH_MODE === "local") {
        await prisma.userSession.updateMany({
          where: { tokenHash: sessionTokenHash(token), revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
      return reply
        .header(
          "set-cookie",
          expiredSessionCookie(env.NODE_ENV === "production"),
        )
        .code(204)
        .send();
    },
  );

  app.post("/forgot-password", { config: { auth: false, rateLimit: { max: 5, timeWindow: "15 minutes" } } }, async (request) => {
    localAuthEnv();
    const input = z.object({ email: emailSchema }).parse(request.body);
    const user = await prisma.user.findFirst({ where: { email: { equals: input.email, mode: "insensitive" }, authProvider: AuthProvider.LOCAL, deletedAt: null } });
    let developmentResetUrl: string | undefined;
    if (user?.passwordHash) {
      const token = randomBytes(32).toString("base64url");
      const expiresAt = new Date(Date.now() + 30 * 60_000);
      const resetRecord = await prisma.$transaction(async (transaction) => {
        await transaction.passwordResetToken.updateMany({ where: { userId: user.id, usedAt: null }, data: { usedAt: new Date() } });
        return transaction.passwordResetToken.create({ data: { userId: user.id, tokenHash: resetTokenHash(token), expiresAt } });
      });
      const resetUrl = new URL(getEnv().WEB_URL);
      const resetFragment = new URLSearchParams({ reset_token: token });
      resetUrl.hash = resetFragment.toString();
      const sent = await sendPasswordResetEmail({ email: user.email, resetUrl: resetUrl.toString(), tokenId: resetRecord.id });
      if (!sent && getEnv().NODE_ENV !== "production") developmentResetUrl = resetUrl.toString();
    }
    return { message: "Se existir uma conta local com este e-mail, enviaremos as instruções para redefinir a senha.", ...(developmentResetUrl ? { developmentResetUrl } : {}) };
  });

  app.post("/reset-password", { config: { auth: false, rateLimit: { max: 10, timeWindow: "15 minutes" } } }, async (request) => {
    localAuthEnv();
    const input = z.object({ token: z.string().min(20), password: newPasswordSchema }).parse(request.body);
    const reset = await prisma.passwordResetToken.findFirst({ where: { tokenHash: resetTokenHash(input.token), usedAt: null, expiresAt: { gt: new Date() } }, include: { user: true } });
    if (!reset || reset.user.authProvider !== AuthProvider.LOCAL || reset.user.deletedAt) throw new AppError("UNAUTHORIZED", "Este link é inválido ou expirou. Solicite um novo.", 401);
    const passwordHash = await hashPassword(input.password);
    const usedAt = new Date();
    await prisma.$transaction(async (transaction) => {
      const consumed = await transaction.passwordResetToken.updateMany({
        where: {
          id: reset.id,
          usedAt: null,
          expiresAt: { gt: usedAt },
        },
        data: { usedAt },
      });
      if (consumed.count !== 1) {
        throw new AppError(
          "UNAUTHORIZED",
          "Este link é inválido ou expirou. Solicite um novo.",
          401,
        );
      }
      await transaction.user.update({
        where: { id: reset.userId },
        data: { passwordHash, authVersion: { increment: 1 } },
      });
      await transaction.passwordResetToken.updateMany({
        where: { userId: reset.userId, usedAt: null },
        data: { usedAt },
      });
      await transaction.userSession.updateMany({
        where: { userId: reset.userId, revokedAt: null },
        data: { revokedAt: usedAt },
      });
    });
    return { message: "Senha alterada com sucesso." };
  });

  app.post("/change-password", async (request) => {
    localAuthEnv();
    const input = z.object({ currentPassword: existingPasswordSchema, newPassword: newPasswordSchema }).parse(request.body);
    const user = request.currentUser!;
    if (user.authProvider !== AuthProvider.LOCAL || !user.passwordHash) throw new AppError("BAD_REQUEST", "Contas do Google devem alterar a senha diretamente no Google.", 400);
    if (!(await verifyPassword(input.currentPassword, user.passwordHash))) throw new AppError("UNAUTHORIZED", "A senha atual está incorreta.", 401);
    if (input.currentPassword === input.newPassword) throw new AppError("VALIDATION_ERROR", "A nova senha deve ser diferente da senha atual.", 400);
    const passwordHash = await hashPassword(input.newPassword);
    const revokedAt = new Date();
    await prisma.$transaction([
      prisma.user.update({
        where: { id: user.id },
        data: { passwordHash, authVersion: { increment: 1 } },
      }),
      prisma.userSession.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt },
      }),
    ]);
    return { message: "Senha alterada com sucesso." };
  });

  app.get("/google", { config: { auth: false, rateLimit: { max: 20, timeWindow: "15 minutes" } } }, async (_request, reply) => {
    const env = localAuthEnv();
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) throw new AppError("BAD_REQUEST", "O login com Google ainda não foi configurado.", 400);
    const state = createOAuthState(env.AUTH_JWT_SECRET!);
    const callback = `${env.API_URL}/v1/auth/google/callback`;
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.searchParams.set("client_id", env.GOOGLE_CLIENT_ID); url.searchParams.set("redirect_uri", callback); url.searchParams.set("response_type", "code"); url.searchParams.set("scope", "openid email profile"); url.searchParams.set("state", state); url.searchParams.set("prompt", "select_account");
    reply.header("set-cookie", `clipforge_oauth_state=${encodeURIComponent(state)}; HttpOnly; SameSite=Lax; Path=/v1/auth/google; Max-Age=600; Priority=High${env.NODE_ENV === "production" ? "; Secure" : ""}`);
    return reply.redirect(url.toString());
  });

  app.get("/google/callback", { config: { auth: false, rateLimit: { max: 20, timeWindow: "15 minutes" } } }, async (request, reply) => {
    const env = localAuthEnv();
    const query = z.object({ code: z.string().min(1), state: z.string().min(1) }).parse(request.query);
    const stateCookie = cookieValue(request.headers.cookie, "clipforge_oauth_state");
    if (!stateCookie || stateCookie !== query.state || !verifyOAuthState(query.state, env.AUTH_JWT_SECRET!)) throw new AppError("UNAUTHORIZED", "A validação do login com Google expirou. Tente novamente.", 401);
    const callback = `${env.API_URL}/v1/auth/google/callback`;
    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ code: query.code, client_id: env.GOOGLE_CLIENT_ID!, client_secret: env.GOOGLE_CLIENT_SECRET!, redirect_uri: callback, grant_type: "authorization_code" }), signal: AbortSignal.timeout(10_000) });
    if (!tokenResponse.ok) throw new AppError("UNAUTHORIZED", "Não foi possível concluir o login com Google.", 401);
    const tokens = await tokenResponse.json() as { access_token?: string };
    if (!tokens.access_token) throw new AppError("UNAUTHORIZED", "Não foi possível concluir o login com Google.", 401);
    const profileResponse = await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: { authorization: `Bearer ${tokens.access_token}` }, signal: AbortSignal.timeout(10_000) });
    const profile = await profileResponse.json() as { sub?: string; email?: string; name?: string; picture?: string; email_verified?: boolean };
    if (!profileResponse.ok || !profile.sub || !profile.email || !profile.email_verified) throw new AppError("UNAUTHORIZED", "Sua conta do Google precisa ter um e-mail verificado.", 401);
    const existingGoogleUser = await prisma.user.findFirst({
      where: {
        OR: [
          { authProvider: AuthProvider.GOOGLE, authProviderUserId: profile.sub },
          { email: { equals: profile.email, mode: "insensitive" } },
        ],
      },
      select: { id: true },
    });
    const user = await createOrUpdateUser({ provider: AuthProvider.GOOGLE, providerUserId: profile.sub, email: profile.email.toLowerCase(), ...(profile.name ? { name: profile.name } : {}), ...(profile.picture ? { avatarUrl: profile.picture } : {}), verified: true });
    const ticket = await createGoogleHandoff(user.id);
    const destination = new URL(env.WEB_URL);
    destination.hash = new URLSearchParams({
      auth: "google",
      handoff: ticket,
      ...(!existingGoogleUser ? { signup: "1" } : {}),
    }).toString();
    reply.header("referrer-policy", "no-referrer");
    reply.header("set-cookie", `clipforge_oauth_state=; HttpOnly; SameSite=Lax; Path=/v1/auth/google; Max-Age=0; Priority=High${env.NODE_ENV === "production" ? "; Secure" : ""}`);
    return reply.redirect(destination.toString());
  });

  app.post("/google/exchange", { config: { auth: false, rateLimit: { max: 20, timeWindow: "15 minutes" } } }, async (request, reply) => {
    const env = localAuthEnv();
    const { ticket } = z.object({ ticket: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).parse(request.body);
    const userId = await consumeGoogleHandoff(ticket);
    if (!userId) throw new AppError("UNAUTHORIZED", "O login com Google expirou. Tente novamente.", 401);
    const user = await prisma.user.findFirst({ where: { id: userId, deletedAt: null } });
    if (!user) throw new AppError("UNAUTHORIZED", "Conta não encontrada.", 401);
    return authenticatedReply(reply, user, env);
  });
};
