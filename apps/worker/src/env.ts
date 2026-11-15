import path from "node:path";
import { tmpdir } from "node:os";
import { z } from "zod";

const optionalNonemptyString = z.preprocess(
  (value) =>
    typeof value === "string" && value.trim() === "" ? undefined : value,
  z.string().trim().min(1).optional(),
);

const optionalGmailAppPassword = z.preprocess((value) => {
  if (typeof value !== "string") return value;
  const normalized = value.replace(/\s/g, "");
  return normalized === "" ? undefined : normalized;
}, z.string().length(16).optional());

const workerEnvSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    DATABASE_URL: optionalNonemptyString,
    REDIS_URL: optionalNonemptyString,
    R2_ENDPOINT: optionalNonemptyString,
    R2_ACCOUNT_ID: optionalNonemptyString,
    R2_ACCESS_KEY_ID: optionalNonemptyString,
    R2_SECRET_ACCESS_KEY: optionalNonemptyString,
    R2_BUCKET: optionalNonemptyString,
    WEB_URL: z.string().url().default("http://localhost:3000"),
    EMAIL_NOTIFICATIONS_ENABLED: z
      .enum(["true", "false"])
      .default("true")
      .transform((value) => value === "true"),
    EMAIL_PROVIDER: z.enum(["resend", "gmail"]).default("resend"),
    RESEND_API_KEY: optionalNonemptyString,
    GMAIL_USER: optionalNonemptyString,
    GMAIL_APP_PASSWORD: optionalGmailAppPassword,
    EMAIL_FROM: optionalNonemptyString,
    EMAIL_REPLY_TO: optionalNonemptyString,
    OLLAMA_API_KEY: z.string().trim().min(1),
    OLLAMA_API_URL: z.string().url().default("https://ollama.com/api"),
    OLLAMA_MODEL: z.string().trim().min(1).default("gpt-oss:120b"),
    OLLAMA_REQUEST_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .default(10 * 60_000),
    OLLAMA_MAX_RETRIES: z.coerce.number().int().min(0).max(10).default(3),
    AI_PROVIDER: z.enum(["ollama", "groq"] as const).default("ollama"),
    AI_FALLBACK_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    GROQ_API_KEY: optionalNonemptyString,
    GROQ_API_URL: z.string().url().default("https://api.groq.com/openai/v1"),
    GROQ_MODEL: z.string().trim().min(1).default("openai/gpt-oss-20b"),
    PYTHON_PATH: z.string().trim().min(1).default("python3"),
    WHISPER_SCRIPT_PATH: optionalNonemptyString,
    WHISPER_MODEL: z.string().trim().min(1).default("base"),
    WHISPER_DEVICE: z.enum(["auto", "cpu", "cuda"]).default("auto"),
    WHISPER_COMPUTE_TYPE: z
      .enum(["auto", "int8", "int8_float16", "float16", "float32"])
      .default("auto"),
    WHISPER_PROCESS_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(60_000)
      .default(6 * 60 * 60_000),
    FFMPEG_PATH: z.string().trim().min(1).default("ffmpeg"),
    FFPROBE_PATH: z.string().trim().min(1).default("ffprobe"),
    YTDLP_PATH: z.string().trim().min(1).default("yt-dlp"),
    YOUTUBE_DOWNLOAD_PROVIDER: z.enum(["ytdlp", "oxylabs"]).default("ytdlp"),
    OXYLABS_USERNAME: optionalNonemptyString,
    OXYLABS_PASSWORD: optionalNonemptyString,
    OXYLABS_STORAGE_URL: optionalNonemptyString,
    YTDLP_DOWNLOAD_TIMEOUT_MS: z.coerce.number().int().min(60_000).max(8 * 60 * 60_000).default(2 * 60 * 60_000),
    YTDLP_MAX_HEIGHT: z.coerce.number().int().min(360).max(1080).default(1080),
    // Optional authenticated HTTP(S)/SOCKS proxy used only by yt-dlp.
    YTDLP_PROXY_URL: z.string().url().refine(
      (value) => ["http:", "https:", "socks4:", "socks5:", "socks5h:"].includes(new URL(value).protocol),
      "YTDLP_PROXY_URL must use HTTP(S) or SOCKS",
    ).optional(),
    // Base64-encoded Netscape cookie file from a dedicated YouTube account.
    // This is optional: public sources continue to work without it.
    YTDLP_COOKIES_BASE64: optionalNonemptyString,
    // Private HTTP endpoint for a bgutil yt-dlp PO Token Provider.
    YTDLP_POT_PROVIDER_URL: z.string().url().optional(),
    // Local bgutil server directory for the lower-overhead single-service setup.
    YTDLP_POT_PROVIDER_HOME: optionalNonemptyString,
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(1),
    WORKER_COST_PER_HOUR_CENTS: z.coerce.number().nonnegative().default(0),
    RENDER_CONCURRENCY: z.coerce.number().int().min(1).max(4).default(2),
    WORKER_TEMP_DIR: optionalNonemptyString,
    VIDEO_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(7),
    VIDEO_RETENTION_CHECK_INTERVAL_HOURS: z.coerce
      .number()
      .int()
      .min(1)
      .max(24)
      .default(6),
    AUDIO_CHUNK_SECONDS: z.coerce
      .number()
      .int()
      .min(60)
      .max(1_800)
      .default(120),
    MAX_UPLOAD_BYTES: z.coerce.number().int().positive().default(2_147_483_648),
    MAX_STORED_BYTES_PER_USER: z.coerce
      .number()
      .int()
      .positive()
      .max(Number.MAX_SAFE_INTEGER)
      .default(20 * 1024 * 1024 * 1024),
    MAX_SOURCE_DURATION_SECONDS: z.coerce.number().int().min(30).default(7_200),
    OUTPUT_WIDTH: z.coerce.number().int().positive().max(2_160).default(1_080),
    OUTPUT_HEIGHT: z.coerce.number().int().positive().max(3_840).default(1_920),
    OUTPUT_CRF: z.coerce.number().int().min(0).max(51).default(20),
    OUTPUT_PRESET: z
      .enum([
        "ultrafast",
        "superfast",
        "veryfast",
        "faster",
        "fast",
        "medium",
        "slow",
      ])
      .default("veryfast"),
  })
  .superRefine((env, context) => {
    if (env.YOUTUBE_DOWNLOAD_PROVIDER === "oxylabs") {
      for (const key of ["OXYLABS_USERNAME", "OXYLABS_PASSWORD", "OXYLABS_STORAGE_URL", "REDIS_URL"] as const) {
        if (!env[key]) context.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: `${key} is required for Oxylabs downloads` });
      }
    }
    if (env.AI_PROVIDER === "groq" && !env.GROQ_API_KEY) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["GROQ_API_KEY"],
        message: "GROQ_API_KEY is required when AI_PROVIDER=groq",
      });
    }
    if (env.NODE_ENV !== "production") return;

    const required = [
      "DATABASE_URL",
      "REDIS_URL",
      "R2_ACCESS_KEY_ID",
      "R2_SECRET_ACCESS_KEY",
      "R2_BUCKET",
    ] as const;
    for (const key of required) {
      if (!env[key]) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: `${key} is required in production`,
        });
      }
    }
    if (!env.R2_ENDPOINT && !env.R2_ACCOUNT_ID) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["R2_ACCOUNT_ID"],
        message: "R2_ACCOUNT_ID is required when R2_ENDPOINT is not configured",
      });
    }
    if (new URL(env.WEB_URL).protocol !== "https:") {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["WEB_URL"],
        message: "WEB_URL must use HTTPS in production",
      });
    }
    if (new URL(env.OLLAMA_API_URL).protocol !== "https:") {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["OLLAMA_API_URL"],
        message: "OLLAMA_API_URL must use HTTPS in production",
      });
    }
    if (env.EMAIL_NOTIFICATIONS_ENABLED && !env.EMAIL_FROM) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["EMAIL_FROM"],
        message:
          "EMAIL_FROM is required when production email notifications are enabled",
      });
    }
    if (
      env.EMAIL_NOTIFICATIONS_ENABLED &&
      env.EMAIL_PROVIDER === "resend" &&
      !env.RESEND_API_KEY
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["RESEND_API_KEY"],
        message: "RESEND_API_KEY is required when EMAIL_PROVIDER=resend",
      });
    }
    if (
      env.EMAIL_NOTIFICATIONS_ENABLED &&
      env.EMAIL_PROVIDER === "gmail" &&
      (!env.GMAIL_USER || !env.GMAIL_APP_PASSWORD)
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: [!env.GMAIL_USER ? "GMAIL_USER" : "GMAIL_APP_PASSWORD"],
        message:
          "GMAIL_USER and GMAIL_APP_PASSWORD are required when EMAIL_PROVIDER=gmail",
      });
    }
  });

export type WorkerEnv = z.infer<typeof workerEnvSchema> & {
  tempDirectory: string;
};

export function loadWorkerEnv(
  source: NodeJS.ProcessEnv = process.env,
): WorkerEnv {
  const parsed = workerEnvSchema.parse(source);
  return {
    ...parsed,
    tempDirectory: path.resolve(parsed.WORKER_TEMP_DIR ?? tmpdir()),
  };
}
