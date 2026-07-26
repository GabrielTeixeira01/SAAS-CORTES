import { z } from "zod";

const optionalNonEmpty = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().min(1).optional(),
);

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    HOST: z.string().default("0.0.0.0"),
    PORT: z.coerce.number().int().min(1).max(65_535).default(4000),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
    CORS_ORIGINS: z.string().default("http://localhost:3000"),
    WEB_URL: z.string().url().default("http://localhost:3000"),
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
    AUTH_MODE: z.enum(["dev", "clerk"]).default("dev"),
    CLERK_SECRET_KEY: optionalNonEmpty,
    CLERK_AUTHORIZED_PARTIES: optionalNonEmpty,
    DEV_USER_ID: z.string().trim().min(1).default("local-dev-user"),
    DEV_USER_EMAIL: z.string().email().default("dev@clipforge.local"),
    MAX_UPLOAD_BYTES: z.coerce
      .number()
      .int()
      .positive()
      .default(5 * 1024 * 1024 * 1024),
    UPLOAD_URL_TTL_SECONDS: z.coerce.number().int().min(60).max(3_600).default(900),
    DOWNLOAD_URL_TTL_SECONDS: z.coerce.number().int().min(60).max(86_400).default(900),
    RATE_LIMIT_MAX: z.coerce.number().int().positive().default(120),
    MAX_ACTIVE_JOBS_PER_USER: z.coerce.number().int().min(1).max(20).default(2),
    MAX_VIDEO_JOBS_PER_DAY: z.coerce.number().int().min(0).max(1_000_000).default(0),
    ACTIVE_JOB_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(24),
    MAX_PENDING_UPLOADS_PER_USER: z.coerce.number().int().min(1).max(20).default(3),
    PENDING_UPLOAD_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(24),
    MAX_STORED_BYTES_PER_USER: z.coerce
      .number()
      .int()
      .positive()
      .max(Number.MAX_SAFE_INTEGER)
      .default(20 * 1024 * 1024 * 1024),
    STRIPE_SECRET_KEY: optionalNonEmpty,
    STRIPE_WEBHOOK_SECRET: optionalNonEmpty,
    STRIPE_PRICE_CREATOR: optionalNonEmpty,
    STRIPE_PRICE_PRO: optionalNonEmpty,
    STRIPE_PRICE_BUSINESS: optionalNonEmpty,
    FREE_MONTHLY_MINUTES: z.coerce.number().int().min(0).default(30),
    PLAN_CREATOR_MINUTES: z.coerce.number().int().positive().default(600),
    PLAN_PRO_MINUTES: z.coerce.number().int().positive().default(1_800),
    PLAN_BUSINESS_MINUTES: z.coerce.number().int().positive().default(6_000),
  })
  .superRefine((env, context) => {
    if (env.NODE_ENV === "production" && env.AUTH_MODE !== "clerk") {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["AUTH_MODE"],
        message: "AUTH_MODE must be clerk in production",
      });
    }
    if (env.AUTH_MODE === "clerk" && !env.CLERK_SECRET_KEY) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["CLERK_SECRET_KEY"],
        message: "CLERK_SECRET_KEY is required when AUTH_MODE=clerk",
      });
    }
  });

export type ApiEnv = z.infer<typeof envSchema> & {
  corsOrigins: string[];
  clerkAuthorizedParties: string[];
  stripePriceIds: Set<string>;
};

let cached: ApiEnv | undefined;

export function getEnv(): ApiEnv {
  if (cached) return cached;
  const parsed = envSchema.parse({
    ...process.env,
    UPLOAD_URL_TTL_SECONDS:
      process.env.UPLOAD_URL_TTL_SECONDS ?? process.env.SIGNED_URL_TTL_SECONDS,
    DOWNLOAD_URL_TTL_SECONDS:
      process.env.DOWNLOAD_URL_TTL_SECONDS ?? process.env.SIGNED_URL_TTL_SECONDS,
  });
  const configuredPrices = [
    parsed.STRIPE_PRICE_CREATOR,
    parsed.STRIPE_PRICE_PRO,
    parsed.STRIPE_PRICE_BUSINESS,
  ];
  cached = {
    ...parsed,
    corsOrigins: parsed.CORS_ORIGINS.split(",").map((value) => value.trim()).filter(Boolean),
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
  };
  return cached;
}
