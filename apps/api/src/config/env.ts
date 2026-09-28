import { z } from "zod";

const optionalNonEmpty = z.preprocess(
  (value) =>
    typeof value === "string" && value.trim() === "" ? undefined : value,
  z.string().min(1).optional(),
);

const optionalGmailAppPassword = z.preprocess((value) => {
  if (typeof value !== "string") return value;
  const normalized = value.replace(/\s/g, "");
  return normalized === "" ? undefined : normalized;
}, z.string().length(16).optional());

export const envSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    HOST: z.string().default("0.0.0.0"),
    PORT: z.coerce.number().int().min(1).max(65_535).default(4000),
    API_URL: z.string().url().default("http://localhost:4000"),
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
      .default("info"),
    CORS_ORIGINS: z.string().default("http://localhost:3000"),
    WEB_URL: z.string().url().default("http://localhost:3000"),
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
    AUTH_MODE: z.enum(["dev", "clerk", "local"]).default("local"),
    CLERK_SECRET_KEY: optionalNonEmpty,
    CLERK_AUTHORIZED_PARTIES: optionalNonEmpty,
    AUTH_JWT_SECRET: optionalNonEmpty,
    AUTH_SESSION_TTL_HOURS: z.coerce
      .number()
      .int()
      .min(1)
      .max(24 * 90)
      .default(24 * 7),
    GOOGLE_CLIENT_ID: optionalNonEmpty,
    GOOGLE_CLIENT_SECRET: optionalNonEmpty,
    YOUTUBE_API_KEY: optionalNonEmpty,
    EMAIL_PROVIDER: z.enum(["resend", "gmail"]).default("resend"),
    RESEND_API_KEY: optionalNonEmpty,
    GMAIL_USER: optionalNonEmpty,
    GMAIL_APP_PASSWORD: optionalGmailAppPassword,
    EMAIL_FROM: optionalNonEmpty,
    EMAIL_REPLY_TO: optionalNonEmpty,
    DATABASE_URL: optionalNonEmpty,
    REDIS_URL: optionalNonEmpty,
    R2_ENDPOINT: optionalNonEmpty,
    R2_ACCOUNT_ID: optionalNonEmpty,
    R2_REGION: optionalNonEmpty,
    R2_ACCESS_KEY_ID: optionalNonEmpty,
    R2_SECRET_ACCESS_KEY: optionalNonEmpty,
    R2_BUCKET: optionalNonEmpty,
    DEV_USER_ID: z.string().trim().min(1).default("local-dev-user"),
    DEV_USER_EMAIL: z.string().email().default("dev@clipforge.local"),
    MAX_UPLOAD_BYTES: z.coerce
      .number()
      .int()
      .positive()
      .default(2 * 1024 * 1024 * 1024),
    UPLOAD_URL_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(60)
      .max(3_600)
      .default(900),
    DOWNLOAD_URL_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(60)
      .max(86_400)
      .default(900),
    RATE_LIMIT_MAX: z.coerce.number().int().positive().default(120),
    MAX_ACTIVE_JOBS_PER_USER: z.coerce.number().int().min(1).max(20).default(1),
    QUEUE_WORKER_CONCURRENCY: z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .default(1),
    QUEUE_ESTIMATED_JOB_SECONDS: z.coerce
      .number()
      .int()
      .min(60)
      .max(86_400)
      .default(900),
    MAX_VIDEO_JOBS_PER_DAY: z.coerce
      .number()
      .int()
      .min(0)
      .max(1_000_000)
      .default(0),
    ACTIVE_JOB_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(24),
    MAX_PENDING_UPLOADS_PER_USER: z.coerce
      .number()
      .int()
      .min(1)
      .max(20)
      .default(3),
    PENDING_UPLOAD_TTL_HOURS: z.coerce
      .number()
      .int()
      .min(1)
      .max(168)
      .default(24),
    MAX_STORED_BYTES_PER_USER: z.coerce
      .number()
      .int()
      .positive()
      .max(Number.MAX_SAFE_INTEGER)
      .default(20 * 1024 * 1024 * 1024),
    YTDLP_PATH: z.string().trim().min(1).default("yt-dlp"),
    YTDLP_METADATA_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(60_000)
      .default(15_000),
    YTDLP_METADATA_MAX_CONCURRENCY: z.coerce
      .number()
      .int()
      .min(1)
      .max(10)
      .default(2),
    MAX_SOURCE_DURATION_SECONDS: z.coerce.number().int().min(30).default(7_200),
    STRIPE_SECRET_KEY: optionalNonEmpty,
    STRIPE_WEBHOOK_SECRET: optionalNonEmpty,
    STRIPE_PRICE_STARTER_MONTHLY: optionalNonEmpty,
    STRIPE_PRICE_STARTER_ANNUAL: optionalNonEmpty,
    STRIPE_PRICE_PRO_MONTHLY: optionalNonEmpty,
    STRIPE_PRICE_PRO_ANNUAL: optionalNonEmpty,
    STRIPE_PORTAL_CONFIGURATION_ID: optionalNonEmpty,
  })
  .superRefine((env, context) => {
    const issue = (path: string, message: string) => {
      context.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
    };
    if (
      env.NODE_ENV === "production" &&
      !["clerk", "local"].includes(env.AUTH_MODE)
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["AUTH_MODE"],
        message: "AUTH_MODE must be clerk or local in production",
      });
    }
    if (env.AUTH_MODE === "clerk" && !env.CLERK_SECRET_KEY) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["CLERK_SECRET_KEY"],
        message: "CLERK_SECRET_KEY is required when AUTH_MODE=clerk",
      });
    }
    if (env.AUTH_MODE === "local" && !env.AUTH_JWT_SECRET) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["AUTH_JWT_SECRET"],
        message: "AUTH_JWT_SECRET is required when AUTH_MODE=local",
      });
    }
    if (
      env.NODE_ENV === "production" &&
      env.AUTH_MODE === "local" &&
      !env.GOOGLE_CLIENT_ID
    ) {
      issue(
        "GOOGLE_CLIENT_ID",
        "GOOGLE_CLIENT_ID is required for Google authentication in production",
      );
    }
    if (
      env.NODE_ENV === "production" &&
      env.AUTH_MODE === "local" &&
      !env.GOOGLE_CLIENT_SECRET
    ) {
      issue(
        "GOOGLE_CLIENT_SECRET",
        "GOOGLE_CLIENT_SECRET is required for Google authentication in production",
      );
    }
    if (
      env.NODE_ENV === "production" &&
      env.AUTH_MODE === "local" &&
      env.AUTH_JWT_SECRET &&
      Buffer.byteLength(env.AUTH_JWT_SECRET, "utf8") < 32
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["AUTH_JWT_SECRET"],
        message: "AUTH_JWT_SECRET must contain at least 32 bytes in production",
      });
    }
    if (
      env.NODE_ENV === "production" &&
      env.CORS_ORIGINS.split(",").some((origin) => origin.trim() === "*")
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["CORS_ORIGINS"],
        message:
          "CORS_ORIGINS cannot contain * when cookies are used in production",
      });
    }
    if (env.NODE_ENV !== "production") return;

    for (const [name, value] of [
      ["DATABASE_URL", env.DATABASE_URL],
      ["REDIS_URL", env.REDIS_URL],
      ["R2_ACCESS_KEY_ID", env.R2_ACCESS_KEY_ID],
      ["R2_SECRET_ACCESS_KEY", env.R2_SECRET_ACCESS_KEY],
      ["R2_BUCKET", env.R2_BUCKET],
      ["STRIPE_SECRET_KEY", env.STRIPE_SECRET_KEY],
      ["STRIPE_WEBHOOK_SECRET", env.STRIPE_WEBHOOK_SECRET],
      ["STRIPE_PRICE_STARTER_MONTHLY", env.STRIPE_PRICE_STARTER_MONTHLY],
      ["STRIPE_PRICE_STARTER_ANNUAL", env.STRIPE_PRICE_STARTER_ANNUAL],
      ["STRIPE_PRICE_PRO_MONTHLY", env.STRIPE_PRICE_PRO_MONTHLY],
      ["STRIPE_PRICE_PRO_ANNUAL", env.STRIPE_PRICE_PRO_ANNUAL],
      ["STRIPE_PORTAL_CONFIGURATION_ID", env.STRIPE_PORTAL_CONFIGURATION_ID],
    ] as const) {
      if (!value) issue(name, `${name} is required in production`);
    }
    if (!env.R2_ENDPOINT && !env.R2_ACCOUNT_ID) {
      issue(
        "R2_ACCOUNT_ID",
        "R2_ACCOUNT_ID is required when R2_ENDPOINT is not configured",
      );
    }

    for (const [name, value] of [
      ["API_URL", env.API_URL],
      ["WEB_URL", env.WEB_URL],
    ] as const) {
      const url = new URL(value);
      if (
        url.protocol !== "https:" ||
        ["localhost", "127.0.0.1", "::1"].includes(url.hostname)
      ) {
        issue(name, `${name} must be a public HTTPS URL in production`);
      }
    }
    for (const origin of env.CORS_ORIGINS.split(",")
      .map((value) => value.trim())
      .filter(Boolean)) {
      try {
        if (new URL(origin).protocol !== "https:") {
          issue(
            "CORS_ORIGINS",
            "CORS_ORIGINS must contain only HTTPS origins in production",
          );
          break;
        }
      } catch {
        issue("CORS_ORIGINS", "CORS_ORIGINS contains an invalid origin");
        break;
      }
    }
    if (env.DATABASE_URL) {
      try {
        const databaseUrl = new URL(env.DATABASE_URL);
        if (!["postgres:", "postgresql:"].includes(databaseUrl.protocol)) {
          issue("DATABASE_URL", "DATABASE_URL must use PostgreSQL");
        }
        if (["localhost", "127.0.0.1", "::1"].includes(databaseUrl.hostname)) {
          issue(
            "DATABASE_URL",
            "DATABASE_URL cannot target localhost in production",
          );
        }
        if (!databaseUrl.username || !databaseUrl.password) {
          issue(
            "DATABASE_URL",
            "DATABASE_URL must include database credentials",
          );
        }
        const railwayPrivateDatabase = databaseUrl.hostname.endsWith(
          ".railway.internal",
        );
        if (
          !railwayPrivateDatabase &&
          !["require", "verify-ca", "verify-full"].includes(
            databaseUrl.searchParams.get("sslmode") ?? "",
          )
        ) {
          issue("DATABASE_URL", "DATABASE_URL must require TLS in production");
        }
      } catch {
        issue("DATABASE_URL", "DATABASE_URL must be a valid PostgreSQL URL");
      }
    }
    if (env.REDIS_URL) {
      try {
        const redisUrl = new URL(env.REDIS_URL);
        const railwayPrivateRedis = redisUrl.hostname.endsWith(
          ".railway.internal",
        );
        if (
          redisUrl.protocol !== "rediss:" &&
          !(railwayPrivateRedis && redisUrl.protocol === "redis:")
        ) {
          issue(
            "REDIS_URL",
            "REDIS_URL must use TLS unless it targets Railway's private network",
          );
        }
        if (["localhost", "127.0.0.1", "::1"].includes(redisUrl.hostname)) {
          issue("REDIS_URL", "REDIS_URL cannot target localhost in production");
        }
        if (!redisUrl.password) {
          issue(
            "REDIS_URL",
            "REDIS_URL must include authentication credentials",
          );
        }
      } catch {
        issue("REDIS_URL", "REDIS_URL must be a valid Redis URL");
      }
    }
    if (env.R2_ENDPOINT) {
      try {
        if (new URL(env.R2_ENDPOINT).protocol !== "https:") {
          issue("R2_ENDPOINT", "R2_ENDPOINT must use HTTPS in production");
        }
      } catch {
        issue("R2_ENDPOINT", "R2_ENDPOINT must be a valid URL");
      }
    }
    if (env.R2_ACCESS_KEY_ID === "clipforge") {
      issue(
        "R2_ACCESS_KEY_ID",
        "R2_ACCESS_KEY_ID cannot use the development credential",
      );
    }
    if (env.R2_SECRET_ACCESS_KEY === "clipforge-secret") {
      issue(
        "R2_SECRET_ACCESS_KEY",
        "R2_SECRET_ACCESS_KEY cannot use the development credential",
      );
    }
    if (!env.R2_ENDPOINT && env.R2_ACCOUNT_ID === "local") {
      issue(
        "R2_ACCOUNT_ID",
        "R2_ACCOUNT_ID cannot use the development account",
      );
    }
    if (
      env.STRIPE_SECRET_KEY &&
      !env.STRIPE_SECRET_KEY.startsWith("sk_live_")
    ) {
      issue(
        "STRIPE_SECRET_KEY",
        "STRIPE_SECRET_KEY must be a live-mode key in production",
      );
    }
    if (
      env.STRIPE_WEBHOOK_SECRET &&
      !env.STRIPE_WEBHOOK_SECRET.startsWith("whsec_")
    ) {
      issue(
        "STRIPE_WEBHOOK_SECRET",
        "STRIPE_WEBHOOK_SECRET must be a Stripe signing secret",
      );
    }
    for (const [name, value] of [
      ["STRIPE_PRICE_STARTER_MONTHLY", env.STRIPE_PRICE_STARTER_MONTHLY],
      ["STRIPE_PRICE_STARTER_ANNUAL", env.STRIPE_PRICE_STARTER_ANNUAL],
      ["STRIPE_PRICE_PRO_MONTHLY", env.STRIPE_PRICE_PRO_MONTHLY],
      ["STRIPE_PRICE_PRO_ANNUAL", env.STRIPE_PRICE_PRO_ANNUAL],
    ] as const) {
      if (value && !value.startsWith("price_")) {
        issue(name, `${name} must be a Stripe price ID`);
      }
    }
    if (
      env.STRIPE_PORTAL_CONFIGURATION_ID &&
      !env.STRIPE_PORTAL_CONFIGURATION_ID.startsWith("bpc_")
    ) {
      issue(
        "STRIPE_PORTAL_CONFIGURATION_ID",
        "STRIPE_PORTAL_CONFIGURATION_ID must be a Stripe portal configuration ID",
      );
    }
  });

export type ApiEnv = z.infer<typeof envSchema> & {
  corsOrigins: string[];
  clerkAuthorizedParties: string[];
  stripePriceIds: Set<string>;
  stripePrices: Record<
    "STARTER" | "PRO",
    Partial<Record<"MONTHLY" | "ANNUAL", string>>
  >;
};

let cached: ApiEnv | undefined;

export function getEnv(): ApiEnv {
  if (cached) return cached;
  const parsed = envSchema.parse({
    ...process.env,
    UPLOAD_URL_TTL_SECONDS:
      process.env.UPLOAD_URL_TTL_SECONDS ?? process.env.SIGNED_URL_TTL_SECONDS,
    DOWNLOAD_URL_TTL_SECONDS:
      process.env.DOWNLOAD_URL_TTL_SECONDS ??
      process.env.SIGNED_URL_TTL_SECONDS,
  });
  const configuredPrices = [
    parsed.STRIPE_PRICE_STARTER_MONTHLY,
    parsed.STRIPE_PRICE_STARTER_ANNUAL,
    parsed.STRIPE_PRICE_PRO_MONTHLY,
    parsed.STRIPE_PRICE_PRO_ANNUAL,
  ];
  cached = {
    ...parsed,
    corsOrigins: parsed.CORS_ORIGINS.split(",")
      .map((value) => value.trim())
      .filter(Boolean),
    clerkAuthorizedParties: (parsed.CLERK_AUTHORIZED_PARTIES ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
    stripePriceIds: new Set(
      configuredPrices
        .filter((value): value is string => typeof value === "string")
        .map((value) => value.trim())
        .filter(Boolean),
    ),
    stripePrices: {
      STARTER: {
        ...(parsed.STRIPE_PRICE_STARTER_MONTHLY
          ? { MONTHLY: parsed.STRIPE_PRICE_STARTER_MONTHLY }
          : {}),
        ...(parsed.STRIPE_PRICE_STARTER_ANNUAL
          ? { ANNUAL: parsed.STRIPE_PRICE_STARTER_ANNUAL }
          : {}),
      },
      PRO: {
        ...(parsed.STRIPE_PRICE_PRO_MONTHLY
          ? { MONTHLY: parsed.STRIPE_PRICE_PRO_MONTHLY }
          : {}),
        ...(parsed.STRIPE_PRICE_PRO_ANNUAL
          ? { ANNUAL: parsed.STRIPE_PRICE_PRO_ANNUAL }
          : {}),
      },
    },
  };
  return cached;
}
