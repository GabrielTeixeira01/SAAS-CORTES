import fp from "fastify-plugin";
import { verifyToken } from "@clerk/backend";
import { AuthProvider, prisma } from "@clipforge/database";
import { AppError } from "@clipforge/shared";
import { getEnv } from "../config/env.js";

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

export const authPlugin = fp(async (fastify) => {
  fastify.decorateRequest("currentUser");

  fastify.addHook("onRequest", async (request) => {
    if (request.routeOptions.config.auth === false) return;
    const env = getEnv();

    let provider: AuthProvider;
    let providerUserId: string;
    let email: string;
    let name: string | undefined;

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
    } else {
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
        email =
          claimString(payload, "email") ??
          claimString(payload, "email_address") ??
          `${payload.sub}@users.clerk.invalid`;
        name = claimString(payload, "name");
      } catch (error) {
        request.log.debug({ err: error }, "Clerk token verification failed");
        throw new AppError("UNAUTHORIZED", "Invalid or expired bearer token", 401);
      }
    }

    const currentUser = await prisma.user.upsert({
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
        ...(name ? { name } : {}),
      },
      update: {
        email,
        ...(name ? { name } : {}),
        deletedAt: null,
      },
    });
    request.currentUser = currentUser;
  });
});
