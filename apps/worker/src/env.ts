import path from "node:path";
import { tmpdir } from "node:os";
import { z } from "zod";

const optionalNonemptyString = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().trim().min(1).optional(),
);

const workerEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  OLLAMA_API_KEY: z.string().trim().min(1),
  OLLAMA_API_URL: z.string().url().default("https://ollama.com/api"),
  OLLAMA_MODEL: z.string().trim().min(1).default("gpt-oss:120b"),
  OLLAMA_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1_000).default(10 * 60_000),
  OLLAMA_MAX_RETRIES: z.coerce.number().int().min(0).max(10).default(3),
  TRANSCRIPTION_LANGUAGE: optionalNonemptyString.default("pt"),
  PYTHON_PATH: z.string().trim().min(1).default("python3"),
  WHISPER_SCRIPT_PATH: optionalNonemptyString,
  WHISPER_MODEL: z.string().trim().min(1).default("small"),
  WHISPER_DEVICE: z.enum(["auto", "cpu", "cuda"]).default("auto"),
  WHISPER_COMPUTE_TYPE: z
    .enum(["auto", "int8", "int8_float16", "float16", "float32"])
    .default("auto"),
  WHISPER_PROCESS_TIMEOUT_MS: z.coerce.number().int().min(60_000).default(6 * 60 * 60_000),
  FFMPEG_PATH: z.string().trim().min(1).default("ffmpeg"),
  FFPROBE_PATH: z.string().trim().min(1).default("ffprobe"),
  YTDLP_PATH: z.string().trim().min(1).default("yt-dlp"),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(1),
  WORKER_TEMP_DIR: optionalNonemptyString,
  AUDIO_CHUNK_SECONDS: z.coerce.number().int().min(60).max(1_800).default(120),
  MAX_UPLOAD_BYTES: z.coerce.number().int().positive().default(5_368_709_120),
  MAX_STORED_BYTES_PER_USER: z.coerce
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER)
    .default(20 * 1024 * 1024 * 1024),
  MAX_SOURCE_DURATION_SECONDS: z.coerce.number().int().min(30).default(14_400),
  FREE_MONTHLY_MINUTES: z.coerce.number().int().min(0).max(100_000).default(30),
  OUTPUT_WIDTH: z.coerce.number().int().positive().max(2_160).default(1_080),
  OUTPUT_HEIGHT: z.coerce.number().int().positive().max(3_840).default(1_920),
  OUTPUT_CRF: z.coerce.number().int().min(0).max(51).default(20),
  OUTPUT_PRESET: z
    .enum(["ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow"])
    .default("medium"),
});

export type WorkerEnv = z.infer<typeof workerEnvSchema> & { tempDirectory: string };

export function loadWorkerEnv(source: NodeJS.ProcessEnv = process.env): WorkerEnv {
  const parsed = workerEnvSchema.parse(source);
  return {
    ...parsed,
    tempDirectory: path.resolve(parsed.WORKER_TEMP_DIR ?? tmpdir()),
  };
}
