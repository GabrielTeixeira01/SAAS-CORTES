import { Queue, type JobsOptions } from "bullmq";
import { Redis } from "ioredis";
import { createHash, randomBytes } from "node:crypto";
import {
  VIDEO_PROCESSING_QUEUE,
  type ExportClipJobData,
  type DeleteProjectJobData,
  type ProcessVideoJobData,
  type VideoJobName as VideoJobNameType,
} from "@clipforge/shared";

export {
  VIDEO_PROCESSING_QUEUE,
  exportClipJobDataSchema,
  deleteProjectJobDataSchema,
  jobProgressSchema,
  processVideoJobDataSchema,
  processingFailureSchema,
  videoJobNameSchema,
} from "@clipforge/shared";
export type {
  ExportClipJobData,
  DeleteProjectJobData,
  ExportClipJobResult,
  JobProgress,
  ProcessVideoJobData,
  ProcessVideoJobResult,
  ProcessingFailure,
} from "@clipforge/shared";
export type { VideoJobName as VideoJobNameType } from "@clipforge/shared";

export const VideoJobNames = {
  PROCESS_VIDEO: "process-video",
  EXPORT_CLIP: "export-clip",
  DELETE_PROJECT: "delete-project",
} as const satisfies Record<string, VideoJobNameType>;

// Singular alias keeps worker call sites terse (`VideoJobName.PROCESS_VIDEO`).
export const VideoJobName = VideoJobNames;

export type VideoQueueJobData = ProcessVideoJobData | ExportClipJobData | DeleteProjectJobData;

let producerConnection: Redis | undefined;
let videoQueue: Queue<VideoQueueJobData, unknown, VideoJobNameType> | undefined;

function redisUrl(): string {
  const value = process.env.REDIS_URL;
  if (!value)
    throw new Error("REDIS_URL is required to use the processing queue");
  return value;
}

/** Workers must own a distinct connection because BullMQ uses blocking commands. */
export function createQueueConnection(): Redis {
  return new Redis(redisUrl(), {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    lazyConnect: true,
  });
}

function getProducerConnection(): Redis {
  producerConnection ??= new Redis(redisUrl(), {
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
    lazyConnect: true,
  });
  return producerConnection;
}

const googleHandoffKey = (ticket: string) =>
  `auth:google-handoff:${createHash("sha256").update(ticket).digest("hex")}`;

/** Single-use, short-lived bridge from Google's API callback to the web origin. */
export async function createGoogleHandoff(userId: string): Promise<string> {
  const ticket = randomBytes(32).toString("base64url");
  await getProducerConnection().set(googleHandoffKey(ticket), userId, "EX", 300, "NX");
  return ticket;
}

export async function consumeGoogleHandoff(ticket: string): Promise<string | null> {
  return getProducerConnection().getdel(googleHandoffKey(ticket));
}

/** Shared provider cooldown survives worker restarts; keys contain only hashes. */
export async function getAiCooldown(key: string): Promise<number> {
  return Number(await getProducerConnection().get(`ai:cooldown:${key}`)) || 0;
}

export async function setAiCooldown(key: string, until: number): Promise<void> {
  await getProducerConnection().eval(
    "local old = tonumber(redis.call('GET', KEYS[1]) or '0'); local next = tonumber(ARGV[1]); if next > old then redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2]); end; return 1",
    1, `ai:cooldown:${key}`, String(until), String(Math.max(1, until - Date.now())),
  );
}

export function getVideoQueue(): Queue<
  VideoQueueJobData,
  unknown,
  VideoJobNameType
> {
  videoQueue ??= new Queue<VideoQueueJobData, unknown, VideoJobNameType>(
    VIDEO_PROCESSING_QUEUE,
    {
      connection: getProducerConnection(),
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: "exponential", delay: 5_000 },
        removeOnComplete: { age: 86_400, count: 5_000 },
        removeOnFail: { age: 604_800, count: 10_000 },
      },
    },
  );
  return videoQueue;
}

export async function checkQueueConnection(): Promise<void> {
  const connection = getProducerConnection();
  if (connection.status === "wait") await connection.connect();
  const response = await connection.ping();
  if (response !== "PONG")
    throw new Error("Redis readiness check returned an unexpected response");
}

const durableJobOptions = (jobId: string, priority?: number): JobsOptions => ({
  jobId,
  ...(priority === undefined ? {} : { priority }),
  attempts: 3,
  backoff: { type: "exponential", delay: 5_000 },
  removeOnComplete: { age: 86_400, count: 5_000 },
  removeOnFail: { age: 604_800, count: 10_000 },
});

export async function enqueueProcessVideo(
  data: ProcessVideoJobData,
  options: { priority?: number } = {},
): Promise<void> {
  await getVideoQueue().add(
    VideoJobNames.PROCESS_VIDEO,
    data,
    durableJobOptions(data.jobId, options.priority),
  );
}

export async function enqueueExportClip(
  data: ExportClipJobData,
): Promise<void> {
  await getVideoQueue().add(
    VideoJobNames.EXPORT_CLIP,
    data,
    durableJobOptions(data.jobId),
  );
}

export async function enqueueDeleteProject(data: DeleteProjectJobData): Promise<void> {
  await getVideoQueue().add(
    VideoJobNames.DELETE_PROJECT,
    data,
    {
      ...durableJobOptions(data.jobId),
      attempts: 8,
      backoff: { type: "exponential", delay: 10_000 },
    },
  );
}

export async function closeQueueConnections(): Promise<void> {
  const queue = videoQueue;
  const connection = producerConnection;
  videoQueue = undefined;
  producerConnection = undefined;
  await queue?.close();
  if (connection?.status !== "end") await connection?.quit();
}
