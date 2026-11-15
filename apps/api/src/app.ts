import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import rawBody from "fastify-raw-body";
import {
  Prisma,
  expireEndedCreditWallets,
  prisma,
  renewDueCreditWallets,
} from "@clipforge/database";
import { checkQueueConnection } from "@clipforge/queue";
import { AppError } from "@clipforge/shared";
import { storage } from "@clipforge/storage";
import { ZodError } from "zod";
import { getEnv } from "./config/env.js";
import { jsonStringify } from "./lib/http.js";
import { assertDependenciesReady } from "./lib/readiness.js";
import { cleanupCanceledArtifacts } from "./lib/canceled-cleanup.js";
import { authPlugin } from "./plugins/auth.js";
import { authRoutes } from "./routes/auth.js";
import { billingRoutes } from "./routes/billing.js";
import { clipRoutes } from "./routes/clips.js";
import { jobRoutes } from "./routes/jobs.js";
import { musicRoutes } from "./routes/music.js";
import { projectRoutes } from "./routes/projects.js";
import { videoRoutes } from "./routes/videos.js";

export async function buildApp(): Promise<FastifyInstance> {
  const env = getEnv();
  const app = Fastify({
    logger: {
      level: env.LOG_LEVEL,
      redact: [
        // OAuth authorization codes and state are query parameters. Redacting
        // the logged URL prevents those short-lived credentials from reaching
        // local or centralized logs.
        "req.url",
        "req.headers.authorization",
        "req.headers.cookie",
        "req.headers['stripe-signature']",
      ],
    },
    trustProxy:
      env.TRUST_PROXY_HOPS > 0
        ? (_address: string, hop: number) => hop < env.TRUST_PROXY_HOPS
        : false,
    bodyLimit: 1_048_576,
    requestIdHeader: "x-request-id",
  });

  app.setReplySerializer(jsonStringify);
  // Fastify plugins inherit the error handler that exists when they are
  // registered, so configure it before registering any route plugin.
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      if (error.statusCode >= 500) request.log.error({ err: error }, error.message);
      return reply.code(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message,
          requestId: request.id,
          ...(error.details === undefined ? {} : { details: error.details }),
        },
      });
    }
    if (error instanceof ZodError) {
      return reply.code(400).send({
        error: {
          code: "VALIDATION_ERROR",
          message: error.issues[0]?.message ?? "Dados da requisição inválidos.",
          requestId: request.id,
          details: error.flatten(),
        },
      });
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === "P2002") {
        return reply.code(409).send({
          error: { code: "CONFLICT", message: "Resource already exists", requestId: request.id },
        });
      }
      if (error.code === "P2025") {
        return reply.code(404).send({
          error: { code: "NOT_FOUND", message: "Resource not found", requestId: request.id },
        });
      }
    }
    const unknownError =
      typeof error === "object" && error !== null
        ? (error as { statusCode?: unknown; message?: unknown })
        : {};
    const statusCode =
      typeof unknownError.statusCode === "number" && unknownError.statusCode < 500
        ? unknownError.statusCode
        : 500;
    request.log.error({ err: error }, "Unhandled request error");
    return reply.code(statusCode).send({
      error: {
        code: statusCode === 429 ? "RATE_LIMITED" : statusCode < 500 ? "BAD_REQUEST" : "INTERNAL_ERROR",
        message:
          statusCode === 429
            ? "Muitas tentativas. Aguarde alguns minutos e tente novamente."
            : statusCode < 500 && typeof unknownError.message === "string"
            ? unknownError.message
            : "An unexpected error occurred",
        requestId: request.id,
      },
    });
  });

  await app.register(helmet, { contentSecurityPolicy: false });
  await app.register(cors, {
    credentials: true,
    origin(origin, callback) {
      if (!origin || env.corsOrigins.includes("*") || env.corsOrigins.includes(origin)) {
        callback(null, true);
      } else {
        callback(new Error("Origin is not allowed"), false);
      }
    },
  });
  // First barrier: IP-based and executed before token verification.
  await app.register(rateLimit, {
    max: env.RATE_LIMIT_MAX,
    timeWindow: "1 minute",
    allowList: (request) => ["/health", "/ready"].includes(request.url.split("?", 1)[0] ?? ""),
  });
  await app.register(rawBody, {
    field: "rawBody",
    global: false,
    encoding: false,
    runFirst: true,
  });
  await app.register(authPlugin);
  // Second barrier: authenticated identity plus IP, after auth and before handlers.
  app.addHook("preHandler", app.rateLimit({
    max: env.RATE_LIMIT_MAX,
    timeWindow: "1 minute",
    groupId: "authenticated-user",
    allowList: (request) => request.routeOptions.config.auth === false,
    keyGenerator: (request) =>
      request.currentUser ? `${request.currentUser.id}:${request.ip}` : request.ip,
  }));

  app.get("/health", { config: { auth: false } }, async () => ({
    status: "ok",
    service: "clipforge-api",
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
  }));
  let readinessInFlight: Promise<void> | undefined;
  const checkReadiness = (): Promise<void> => {
    if (readinessInFlight) return readinessInFlight;
    const current = assertDependenciesReady({
      database: () => prisma.$queryRaw`SELECT 1`,
      redis: checkQueueConnection,
      storage: () => storage.checkConnection(),
    });
    readinessInFlight = current;
    void current.then(
      () => {
        if (readinessInFlight === current) readinessInFlight = undefined;
      },
      () => {
        if (readinessInFlight === current) readinessInFlight = undefined;
      },
    );
    return current;
  };
  app.get(
    "/ready",
    { config: { auth: false, rateLimit: false } },
    async (request, reply) => {
      try {
        await checkReadiness();
        return reply.send({ status: "ready" });
      } catch (error) {
        request.log.warn({ err: error }, "API dependencies are not ready");
        return reply.code(503).send({ status: "unavailable" });
      }
    },
  );
  await app.register(authRoutes, { prefix: "/v1/auth" });
  await app.register(projectRoutes, { prefix: "/v1/projects" });
  await app.register(videoRoutes, { prefix: "/v1" });
  await app.register(jobRoutes, { prefix: "/v1" });
  await app.register(musicRoutes, { prefix: "/v1" });
  await app.register(clipRoutes, { prefix: "/v1" });
  await app.register(billingRoutes, { prefix: "/v1" });

  let creditRenewalTimer: NodeJS.Timeout | undefined;
  let discardedMediaTimer: NodeJS.Timeout | undefined;
  let discardedMediaCleanup: Promise<void> | undefined;
  app.addHook("onReady", async () => {
    const runDiscardedMediaCleanup = () => {
      if (discardedMediaCleanup) return;
      discardedMediaCleanup = (async () => {
        const owners = await prisma.project.findMany({
          where: { videos: { some: { status: { in: ["FAILED", "CANCELED"] }, OR: [
            { project: { archivedAt: null } }, { sourceStorageKey: { not: null } },
            { transcriptStorageKey: { not: null } }, { clips: { some: {} } },
          ] } } },
          select: { userId: true }, distinct: ["userId"],
        });
        for (const owner of owners) await cleanupCanceledArtifacts(owner.userId);
      })().catch((error) => app.log.error({ err: error }, "Discarded media cleanup deferred"))
        .finally(() => { discardedMediaCleanup = undefined; });
    };
    discardedMediaTimer = setInterval(runDiscardedMediaCleanup, 60_000);
    discardedMediaTimer.unref();
    runDiscardedMediaCleanup();
    const runCreditMaintenance = async () => {
      try {
        await renewDueCreditWallets();
        await expireEndedCreditWallets();
      } catch (error) {
        app.log.error({ err: error }, "Credit maintenance failed");
      }
    };
    await runCreditMaintenance();
    creditRenewalTimer = setInterval(() => void runCreditMaintenance(), 15 * 60_000);
    creditRenewalTimer.unref();
  });
  app.addHook("onClose", async () => {
    if (creditRenewalTimer) clearInterval(creditRenewalTimer);
    if (discardedMediaTimer) clearInterval(discardedMediaTimer);
    await discardedMediaCleanup;
  });

  app.setNotFoundHandler((request, reply) => {
    void reply.code(404).send({
      error: { code: "NOT_FOUND", message: "Route not found", requestId: request.id },
    });
  });

  return app;
}
