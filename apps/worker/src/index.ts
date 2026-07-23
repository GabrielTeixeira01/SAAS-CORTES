import { disconnectDatabase, prisma } from "@clipforge/database";
import {
  createQueueConnection,
  exportClipJobDataSchema,
  processVideoJobDataSchema,
  VIDEO_PROCESSING_QUEUE,
  VideoJobName,
  type VideoJobNameType,
  type VideoQueueJobData,
} from "@clipforge/queue";
import { getStorage } from "@clipforge/storage";
import { VideoTools } from "@clipforge/video";
import { Worker, type Job } from "bullmq";
import pino from "pino";
import { AiServices } from "./ai.js";
import { loadWorkerEnv } from "./env.js";
import { errorStack, normalizePipelineError, ProcessingCanceledError } from "./errors.js";
import { VideoPipeline } from "./pipeline.js";
import { releaseUsageReservation } from "./usage.js";

const logger = pino({
  level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === "development" ? "debug" : "info"),
  base: { service: "clipforge-worker" },
});

async function recordFailure(
  queueJob: Job<VideoQueueJobData, unknown, VideoJobNameType>,
  error: unknown,
): Promise<void> {
  const failure = normalizePipelineError(error);
  if (error instanceof ProcessingCanceledError || failure.code === "PROCESSING_CANCELED") {
    queueJob.discard();
    await releaseUsageReservation(queueJob.data.jobId).catch((releaseError) =>
      logger.error({ error: releaseError, processingJobId: queueJob.data.jobId }, "failed to release usage"),
    );
    return;
  }

  const attempts = queueJob.opts.attempts ?? 1;
  const exhausted = queueJob.attemptsMade + 1 >= attempts;
  const finalFailure = !failure.retryable || exhausted;
  const stack = errorStack(error);
  if (!failure.retryable) queueJob.discard();
  if (finalFailure) {
    await releaseUsageReservation(queueJob.data.jobId).catch((releaseError) =>
      logger.error({ error: releaseError, processingJobId: queueJob.data.jobId }, "failed to release usage"),
    );
  }

  await prisma.processingJob.updateMany({
    where: { id: queueJob.data.jobId, status: { not: "CANCELED" } },
    data: {
      status: finalFailure ? "FAILED" : "RETRYING",
      progressDetail: finalFailure ? "Processamento falhou" : "Falha temporária; nova tentativa agendada",
      errorCode: failure.code.slice(0, 80),
      errorMessage: failure.message.slice(0, 8_000),
      ...(stack ? { errorStack: stack } : {}),
      heartbeatAt: new Date(),
      ...(finalFailure ? { finishedAt: new Date() } : {}),
    },
  });
  if (finalFailure && queueJob.name === VideoJobName.PROCESS_VIDEO) {
    await prisma.clip.updateMany({
      where: {
        processingJobId: queueJob.data.jobId,
        status: { in: ["SUGGESTED", "QUEUED", "RENDERING"] },
      },
      data: {
        status: "FAILED",
        failureCode: failure.code.slice(0, 80),
        failureMessage: failure.message.slice(0, 8_000),
      },
    });
    await prisma.video.updateMany({
      where: { id: queueJob.data.videoId, status: { not: "CANCELED" } },
      data: {
        status: "FAILED",
        failureCode: failure.code.slice(0, 80),
        failureMessage: failure.message.slice(0, 8_000),
      },
    });
  }
  if (finalFailure && queueJob.name === VideoJobName.EXPORT_CLIP && "clipId" in queueJob.data) {
    await prisma.clip.updateMany({
      where: {
        id: queueJob.data.clipId,
        processingJobId: queueJob.data.jobId,
        status: { not: "CANCELED" },
      },
      data: {
        status: "FAILED",
        failureCode: failure.code.slice(0, 80),
        failureMessage: failure.message.slice(0, 8_000),
      },
    });
  }
  await queueJob
    .updateProgress({
      percent: 100,
      stage: "FAILED",
      message: failure.message.slice(0, 500),
    })
    .catch(() => undefined);
}

async function main(): Promise<void> {
  const env = loadWorkerEnv();
  const videoTools = new VideoTools({
    ffmpegPath: env.FFMPEG_PATH,
    ffprobePath: env.FFPROBE_PATH,
  });
  await videoTools.assertAvailable();
  const pipeline = new VideoPipeline({ env, videoTools, ai: new AiServices(env) });
  const connection = createQueueConnection();
  const worker = new Worker<VideoQueueJobData, unknown, VideoJobNameType>(
    VIDEO_PROCESSING_QUEUE,
    async (job) => {
      const sourceHost =
        "source" in job.data && job.data.source.kind === "URL"
          ? (() => {
              try {
                return new URL(job.data.source.url).hostname;
              } catch {
                return "invalid";
              }
            })()
          : undefined;
      logger.info(
        {
          queueJobId: job.id,
          name: job.name,
          processingJobId: job.data.jobId,
          videoId: job.data.videoId,
          projectId: job.data.projectId,
          ...(sourceHost ? { sourceHost } : {}),
          ...(job.name === VideoJobName.EXPORT_CLIP && "clipId" in job.data
            ? { clipId: job.data.clipId }
            : {}),
        },
        "processing job started",
      );
      try {
        if (job.name === VideoJobName.PROCESS_VIDEO) {
          return await pipeline.processVideo(job, processVideoJobDataSchema.parse(job.data));
        }
        if (job.name === VideoJobName.EXPORT_CLIP) {
          return await pipeline.exportClip(job, exportClipJobDataSchema.parse(job.data));
        }
        job.discard();
        throw new Error(`Unsupported video job name: ${job.name}`);
      } catch (error) {
        await recordFailure(job, error);
        logger.error(
          {
            queueJobId: job.id,
            name: job.name,
            error: error instanceof Error ? error.message : String(error),
          },
          "processing job failed",
        );
        throw error;
      }
    },
    {
      connection,
      concurrency: env.WORKER_CONCURRENCY,
      lockDuration: 10 * 60_000,
      stalledInterval: 60_000,
      maxStalledCount: 1,
      autorun: false,
    },
  );

  worker.on("completed", (job) => {
    logger.info({ queueJobId: job.id, name: job.name }, "processing job completed");
  });
  worker.on("failed", (job, error) => {
    logger.warn(
      { queueJobId: job?.id, name: job?.name, error: error.message },
      "BullMQ marked processing job as failed",
    );
  });
  worker.on("error", (error) => logger.error({ error }, "worker connection error"));

  let shuttingDown = false;
  const shutdown = async (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "shutting down worker");
    const forcedExit = setTimeout(() => process.exit(1), 30_000);
    forcedExit.unref();
    await worker.close(false).catch((error) => logger.error({ error }, "failed to close worker"));
    if (connection.status !== "end") {
      await connection.quit().catch((error) => logger.error({ error }, "failed to close Redis"));
    }
    try {
      getStorage().destroy();
    } catch (error) {
      logger.warn({ error }, "storage client was not initialized during shutdown");
    }
    await disconnectDatabase().catch((error) => logger.error({ error }, "failed to close database"));
    clearTimeout(forcedExit);
  };
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("SIGINT", () => void shutdown("SIGINT"));

  logger.info(
    { queue: VIDEO_PROCESSING_QUEUE, concurrency: env.WORKER_CONCURRENCY },
    "video worker ready",
  );
  await worker.run();
}

main().catch((error) => {
  logger.fatal({ error }, "worker failed to start");
  process.exitCode = 1;
});
