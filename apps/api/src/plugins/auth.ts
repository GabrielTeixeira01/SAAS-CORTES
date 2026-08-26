import fp from "fastify-plugin";
import { createClerkClient, verifyToken } from "@clerk/backend";
import { AuthProvider, ensureCreditWalletInTransaction, prisma } from "@clipforge/database";
import { AppError } from "@clipforge/shared";
import { getEnv } from "../config/env.js";
import {
  cookieValue,
  SESSION_COOKIE_NAME,
  sessionTokenHash,
} from "../lib/local-auth.js";

function bearerToken(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match?.[1];
}

function claimString(payload: unknown, key: string): string | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

let clerkClient: ReturnType<typeof createClerkClient> | undefined;

function clerk(secretKey: string) {
  clerkClient ??= createClerkClient({ secretKey });
  return clerkClient;
}

export const authPlugin = fp(async (fastify) => {
  fastify.decorateRequest("currentUser");

  fastify.addHook("onRequest", async (request) => {
    if (request.routeOptions.config.auth === false) return;
    const env = getEnv();

    let provider: AuthProvider;
    let providerUserId: string;
    let email!: string;
    let name: string | undefined;
    let emailVerifiedAt: Date | undefined;

    if (env.AUTH_MODE === "dev") {
      provider = AuthProvider.NEXTAUTH;
      const headerUserId =
        typeof request.headers["x-dev-user-id"] === "string"
          ? request.headers["x-dev-user-id"].trim()
          : "";
      const headerEmail =
        typeof request.headers["x-dev-user-email"] === "string"
          ? request.headers["x-dev-user-email"].trim()
          : "";
      providerUserId = headerUserId || env.DEV_USER_ID;
      email =
        headerEmail ||
        (headerUserId && headerUserId !== env.DEV_USER_ID
          ? `${headerUserId.replace(/[^A-Za-z0-9._-]/g, "-")}@dev.clipforge.local`
          : env.DEV_USER_EMAIL);
      name =
        typeof request.headers["x-dev-user-name"] === "string"
          ? request.headers["x-dev-user-name"].trim()
          : undefined;
    } else if (env.AUTH_MODE === "clerk") {
      const token = bearerToken(request.headers.authorization);
      if (!token) throw new AppError("UNAUTHORIZED", "Missing bearer token", 401);
      try {
        const payload = await verifyToken(token, {
          secretKey: env.CLERK_SECRET_KEY!,
          ...(env.clerkAuthorizedParties.length > 0
            ? { authorizedParties: env.clerkAuthorizedParties }
            : {}),
        });
        provider = AuthProvider.CLERK;
        providerUserId = payload.sub;
        const claimedEmail =
          claimString(payload, "primaryEmail") ??
          claimString(payload, "email") ??
          claimString(payload, "email_address");
        name = claimString(payload, "name");

        if (claimedEmail) {
          email = claimedEmail;
        } else {
          const persistedUser = await prisma.user.findUnique({
            where: {
              authProvider_authProviderUserId: {
                authProvider: provider,
                authProviderUserId: providerUserId,
              },
            },
          });
          if (persistedUser && !persistedUser.email.endsWith("@users.clerk.invalid")) {
            email = persistedUser.email;
            name ??= persistedUser.name ?? undefined;
          } else {
            const clerkUser = await clerk(env.CLERK_SECRET_KEY!).users.getUser(providerUserId);
            const primaryEmail = clerkUser.emailAddresses.find(
              (candidate) => candidate.id === clerkUser.primaryEmailAddressId,
            ) ?? clerkUser.emailAddresses[0];
            if (!primaryEmail?.emailAddress) {
              throw new AppError("UNAUTHORIZED", "Your account does not have an email address", 401);
            }
            email = primaryEmail.emailAddress;
            name ??= clerkUser.fullName ?? clerkUser.firstName ?? undefined;
            if (primaryEmail.verification?.status === "verified") {
              emailVerifiedAt = new Date();
            }
          }
        }
      } catch (error) {
        if (error instanceof AppError) throw error;
        request.log.debug({ err: error }, "Clerk token verification failed");
        throw new AppError("UNAUTHORIZED", "Invalid or expired bearer token", 401);
      }
    } else if (env.AUTH_MODE === "local") {
      if (
        env.NODE_ENV === "production" &&
        !["GET", "HEAD", "OPTIONS"].includes(request.method)
      ) {
        const origin = request.headers.origin;
        const allowedOrigins = new Set([
          ...env.corsOrigins,
          new URL(env.API_URL).origin,
          new URL(env.WEB_URL).origin,
        ]);
        if (!origin || !allowedOrigins.has(origin)) {
          throw new AppError("FORBIDDEN", "Origem da requisição não permitida.", 403);
        }
      }
      const token = cookieValue(request.headers.cookie, SESSION_COOKIE_NAME);
      if (!token) throw new AppError("UNAUTHORIZED", "Sessão não encontrada.", 401);
      const session = await prisma.userSession.findUnique({
        where: { tokenHash: sessionTokenHash(token) },
        include: { user: true },
      });
      if (
        !session ||
        session.revokedAt ||
        session.expiresAt <= new Date() ||
        session.user.deletedAt ||
        session.authVersion !== session.user.authVersion
      ) {
        throw new AppError("UNAUTHORIZED", "Invalid or expired session", 401);
      }
      request.currentUser = session.user;
      return;
    }

    email = email.trim().toLowerCase();

    const currentUser = await prisma.$transaction(async (transaction) => {
      const user = await transaction.user.upsert({
        where: {
          authProvider_authProviderUserId: {
            authProvider: provider,
            authProviderUserId: providerUserId,
          },
        },
        create: {
          authProvider: provider,
          authProviderUserId: providerUserId,
          email,
          ...(emailVerifiedAt ? { emailVerifiedAt } : {}),
          ...(name ? { name } : {}),
        },
        update: {
          email,
          ...(emailVerifiedAt ? { emailVerifiedAt } : {}),
          ...(name ? { name } : {}),
          deletedAt: null,
        },
      });
      await ensureCreditWalletInTransaction(transaction, user.id);
      return user;
    });
    request.currentUser = currentUser;
  });
});
