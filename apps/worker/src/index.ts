import {
  disconnectDatabase,
  parseCreditReservation,
  prisma,
  VideoStatus,
} from "@clipforge/database";
import {
  closeQueueConnections,
  checkQueueConnection,
  createQueueConnection,
  exportClipJobDataSchema,
  deleteProjectJobDataSchema,
  getVideoQueue,
  processVideoJobDataSchema,
  VIDEO_PROCESSING_QUEUE,
  VideoJobName,
  type VideoJobNameType,
  type VideoQueueJobData,
} from "@clipforge/queue";
import {
  exportClipJobResultSchema,
  processVideoJobResultSchema,
} from "@clipforge/shared";
import { closeStorageConnection, storage } from "@clipforge/storage";
import { VideoTools } from "@clipforge/video";
import { Worker, type Job } from "bullmq";
import pino from "pino";
import { AiServices } from "./ai.js";
import { cleanupArchivedProject } from "./services/project-cleanup.js";
import { loadWorkerEnv } from "./env.js";
import { errorStack, normalizePipelineError, PipelineError, ProcessingCanceledError } from "./errors.js";
import { sendProjectReadyEmail } from "./notifications.js";
import { VideoPipeline } from "./pipeline.js";
import {
  bullFailureIsFinal,
  completeProcessingJobConditionally,
  queueStateHasExecutionPath,
} from "./job-state.js";
import { consumeCreditReservation, releaseCreditReservation } from "./usage.js";

const logger = pino({
  level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === "development" ? "debug" : "info"),
  base: { service: "clipforge-worker" },
});

const liveProcessingStatuses = ["QUEUED", "ACTIVE", "RETRYING"] as const;
const refundAttempts = new Map<string, Promise<void>>();

async function retryDelay(milliseconds: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
}

async function refundReservationWithRetry(processingJobId: string): Promise<void> {
  const existing = refundAttempts.get(processingJobId);
  if (existing) return await existing;

  const pending = (async () => {
    let lastError: unknown;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        await releaseCreditReservation(processingJobId);
        return;
      } catch (error) {
        lastError = error;
        logger.warn(
          { error, processingJobId, attempt },
          "credit refund attempt failed",
        );
        if (attempt < 3) await retryDelay(250 * (2 ** (attempt - 1)));
      }
    }
    throw lastError;
  })();
  refundAttempts.set(processingJobId, pending);
  try {
    await pending;
  } finally {
    refundAttempts.delete(processingJobId);
  }
}

async function refundIfTerminal(processingJobId: string): Promise<void> {
  const job = await prisma.processingJob.findUnique({
    where: { id: processingJobId },
    select: { status: true, payload: true },
  });
  if (!job || (job.status !== "FAILED" && job.status !== "CANCELED")) return;
  const reservation = parseCreditReservation(job.payload);
  if (!reservation || reservation.state === "REFUNDED") return;
  await refundReservationWithRetry(processingJobId);
}

async function recordFailure(
  queueJob: Job<VideoQueueJobData, unknown, VideoJobNameType>,
  error: unknown,
  options: { attemptAlreadyCounted?: boolean } = {},
): Promise<void> {
  const failure = normalizePipelineError(error);
  if (error instanceof ProcessingCanceledError || failure.code === "PROCESSING_CANCELED") {
    queueJob.discard();
    await refundIfTerminal(queueJob.data.jobId).catch((releaseError) =>
      logger.error({ error: releaseError, processingJobId: queueJob.data.jobId }, "credit refund remains pending"),
    );
    return;
  }

  const finalFailure = bullFailureIsFinal({
    attemptsMade: queueJob.attemptsMade,
    ...(queueJob.opts.attempts === undefined ? {} : { attempts: queueJob.opts.attempts }),
    attemptAlreadyCounted: options.attemptAlreadyCounted ?? false,
    retryable: failure.retryable,
    message: failure.message,
  });
  const expectedAttempt = options.attemptAlreadyCounted
    ? Math.max(1, queueJob.attemptsMade)
    : queueJob.attemptsMade + 1;
  const stack = errorStack(error);
  if (!failure.retryable) queueJob.discard();
  const transitioned = await prisma.processingJob.updateMany({
    where: {
      id: queueJob.data.jobId,
      status: { in: [...liveProcessingStatuses] },
      canceledAt: null,
      attempt: expectedAttempt,
    },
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
  if (finalFailure && transitioned.count === 1 && queueJob.name === VideoJobName.PROCESS_VIDEO) {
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
      where: {
        id: queueJob.data.videoId,
        status: { in: ["QUEUED", "PROCESSING"] },
      },
      data: {
        status: "FAILED",
        failureCode: failure.code.slice(0, 80),
        failureMessage: failure.message.slice(0, 8_000),
      },
    });
  }
  if (
    finalFailure &&
    transitioned.count === 1 &&
    queueJob.name === VideoJobName.EXPORT_CLIP &&
    "clipId" in queueJob.data
  ) {
    await prisma.clip.updateMany({
      where: {
        id: queueJob.data.clipId,
        processingJobId: queueJob.data.jobId,
        status: { in: ["QUEUED", "RENDERING"] },
      },
      data: {
        status: "FAILED",
        failureCode: failure.code.slice(0, 80),
        failureMessage: failure.message.slice(0, 8_000),
      },
    });
  }
  if (finalFailure) {
    await refundIfTerminal(queueJob.data.jobId).catch((releaseError) =>
      logger.error(
        { error: releaseError, processingJobId: queueJob.data.jobId },
        "credit refund remains pending reconciliation",
      ),
    );
  }

  if (finalFailure) {
    await queueJob
      .updateProgress({
        percent: 100,
        stage: "FAILED",
        message: failure.message.slice(0, 500),
      })
      .catch(() => undefined);
  }
}

interface ReconciliationJob {
  id: string;
  videoId: string;
  type: "FULL_PIPELINE" | "TRANSCRIPTION" | "VIRAL_ANALYSIS" | "CLIP_RENDER";
  queueJobId: string | null;
}

async function failReconciledJob(input: {
  job: ReconciliationJob;
  code: string;
  message: string;
}): Promise<boolean> {
  const code = input.code.slice(0, 80);
  const message = input.message.slice(0, 8_000);
  const now = new Date();
  return await prisma.$transaction(async (transaction) => {
    const failed = await transaction.processingJob.updateMany({
      where: {
        id: input.job.id,
        status: { in: [...liveProcessingStatuses] },
        canceledAt: null,
      },
      data: {
        status: "FAILED",
        progressDetail: "Job interrompido reconciliado pelo worker",
        errorCode: code,
        errorMessage: message,
        heartbeatAt: now,
        finishedAt: now,
      },
    });
    if (failed.count !== 1) return false;

    if (input.job.type === "FULL_PIPELINE") {
      await transaction.clip.updateMany({
        where: {
          processingJobId: input.job.id,
          status: { in: ["SUGGESTED", "QUEUED", "RENDERING"] },
        },
        data: {
          status: "FAILED",
          failureCode: code,
          failureMessage: message,
        },
      });
      await transaction.video.updateMany({
        where: {
          id: input.job.videoId,
          status: { in: ["QUEUED", "PROCESSING"] },
        },
        data: {
          status: "FAILED",
          failureCode: code,
          failureMessage: message,
        },
      });
    } else if (input.job.type === "CLIP_RENDER") {
      await transaction.clip.updateMany({
        where: {
          processingJobId: input.job.id,
          status: { in: ["QUEUED", "RENDERING"] },
        },
        data: {
          status: "FAILED",
          failureCode: code,
          failureMessage: message,
        },
      });
    }
    return true;
  });
}

async function recoverCompletedQueueJob(
  record: ReconciliationJob,
  queueJob: Job<VideoQueueJobData, unknown, VideoJobNameType>,
): Promise<boolean> {
  try {
    if (record.type === "FULL_PIPELINE" && queueJob.name === VideoJobName.PROCESS_VIDEO) {
      const result = processVideoJobResultSchema.safeParse(queueJob.returnvalue);
      if (
        !result.success ||
        result.data.videoId !== record.videoId ||
        queueJob.data.jobId !== record.id
      ) {
        return false;
      }
      await consumeCreditReservation(record.id);
      return await completeProcessingJobConditionally({
        processingJobId: record.id,
        videoId: record.videoId,
        progressDetail: "Processamento concluído recuperado da fila",
        result: result.data,
        allowRecoveryFromNonActive: true,
      });
    }

    if (record.type === "CLIP_RENDER" && queueJob.name === VideoJobName.EXPORT_CLIP) {
      const result = exportClipJobResultSchema.safeParse(queueJob.returnvalue);
      if (
        !result.success ||
        result.data.videoId !== record.videoId ||
        queueJob.data.jobId !== record.id
      ) {
        return false;
      }
      return await completeProcessingJobConditionally({
        processingJobId: record.id,
        progressDetail: "Exportação concluída recuperada da fila",
        result: result.data,
        allowRecoveryFromNonActive: true,
      });
    }
  } catch (error) {
    logger.warn(
      { error, processingJobId: record.id },
      "could not recover completed queue job",
    );
  }
  return false;
}

async function reconcileCreditReservations(): Promise<void> {
  const refundable = await prisma.processingJob.findMany({
    where: {
      status: { in: ["FAILED", "CANCELED"] },
      OR: [
        { payload: { path: ["creditReservation", "state"], equals: "RESERVED" } },
        { payload: { path: ["creditReservation", "state"], equals: "CONSUMED" } },
      ],
    },
    select: { id: true, payload: true },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    take: 250,
  });
  for (const job of refundable) {
    const reservation = parseCreditReservation(job.payload);
    if (!reservation || reservation.state === "REFUNDED") continue;
    await refundReservationWithRetry(job.id).catch((error) =>
      logger.error(
        { error, processingJobId: job.id },
        "credit refund remains pending next reconciliation",
      ),
    );
  }

  const completedReservations = await prisma.processingJob.findMany({
    where: {
      status: "COMPLETED",
      payload: { path: ["creditReservation", "state"], equals: "RESERVED" },
    },
    select: { id: true },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    take: 250,
  });
  for (const job of completedReservations) {
    await consumeCreditReservation(job.id).catch((error) =>
      logger.error(
        { error, processingJobId: job.id },
        "completed job credit consumption remains pending reconciliation",
      ),
    );
  }
}

async function reconcileProcessingState(): Promise<void> {
  const now = Date.now();
  const queuedCutoff = new Date(now - 10 * 60_000);
  const activeCutoff = new Date(now - 5 * 60_000);
  const staleJobs = await prisma.processingJob.findMany({
    where: {
      OR: [
        {
          status: { in: ["QUEUED", "RETRYING"] },
          updatedAt: { lt: queuedCutoff },
        },
        {
          status: "ACTIVE",
          OR: [
            { heartbeatAt: { lt: activeCutoff } },
            { heartbeatAt: null, updatedAt: { lt: activeCutoff } },
          ],
        },
      ],
    },
    select: {
      id: true,
      videoId: true,
      type: true,
      queueJobId: true,
    },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    take: 250,
  });

  const queue = getVideoQueue();
  for (const record of staleJobs) {
    try {
      const queueJob = await queue.getJob(record.queueJobId ?? record.id);
      const queueState = queueJob ? await queueJob.getState() : "unknown";
      if (queueStateHasExecutionPath(queueState)) continue;

      if (
        queueState === "completed" &&
        queueJob &&
        await recoverCompletedQueueJob(record, queueJob)
      ) {
        logger.info(
          { processingJobId: record.id, queueJobId: queueJob.id },
          "recovered completed queue job",
        );
        continue;
      }

      const queueFailure = queueState === "failed";
      const transitioned = await failReconciledJob({
        job: record,
        code: queueFailure ? "QUEUE_JOB_FAILED" : "ORPHANED_QUEUE_JOB",
        message: queueFailure
          ? queueJob?.failedReason || "BullMQ reports the job as failed"
          : `No executable BullMQ job exists (state: ${queueState})`,
      });
      if (transitioned) {
        logger.warn(
          { processingJobId: record.id, queueJobId: queueJob?.id, queueState },
          "reconciled orphaned processing job",
        );
      }
      await refundIfTerminal(record.id);
    } catch (error) {
      logger.error(
        { error, processingJobId: record.id },
        "processing job reconciliation failed",
      );
    }
  }

  await reconcileCreditReservations();
}

async function purgeExpiredCompletedVideos(retentionDays: number): Promise<void> {
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1_000);
  const videos = await prisma.video.findMany({
    where: {
      status: VideoStatus.COMPLETED,
      processedAt: { not: null, lte: cutoff },
    },
    select: {
      id: true,
      sourceStorageKey: true,
      transcriptStorageKey: true,
      clips: {
        select: {
          outputStorageKey: true,
          subtitleStorageKey: true,
          thumbnailStorageKey: true,
        },
      },
    },
    orderBy: { processedAt: "asc" },
    take: 50,
  });

  let deleted = 0;
  for (const video of videos) {
    const keys = [...new Set([
      video.sourceStorageKey,
      video.transcriptStorageKey,
      ...video.clips.flatMap((clip) => [
        clip.outputStorageKey,
        clip.subtitleStorageKey,
        clip.thumbnailStorageKey,
      ]),
    ].filter((key): key is string => Boolean(key)))];
    const storageResults = await Promise.allSettled(keys.map((key) => storage.deleteObject(key)));
    const failure = storageResults.find((result) => result.status === "rejected");
    if (failure) {
      logger.error({ error: failure.reason, videoId: video.id }, "expired video storage cleanup failed");
      continue;
    }
    const result = await prisma.video.deleteMany({
      where: {
        id: video.id,
        status: VideoStatus.COMPLETED,
        processedAt: { lte: cutoff },
      },
    });
    deleted += result.count;
  }
  if (deleted > 0) logger.info({ deleted, retentionDays }, "expired videos purged");
}
async function main(): Promise<void> {
  const env = loadWorkerEnv();
  const videoTools = new VideoTools({
    ffmpegPath: env.FFMPEG_PATH,
    ffprobePath: env.FFPROBE_PATH,
  });
  await videoTools.assertAvailable();
  const connection = createQueueConnection();
  let readinessTimer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      Promise.all([
        prisma.$queryRawUnsafe("SELECT 1"),
        checkQueueConnection(),
        storage.checkConnection(),
        connection.connect(),
      ]),
      new Promise<never>((_resolve, reject) => {
        readinessTimer = setTimeout(
          () => reject(new Error("Worker dependency readiness timed out")),
          15_000,
        );
      }),
    ]);
  } catch (error) {
    await Promise.allSettled([
      closeQueueConnections(),
      disconnectDatabase(),
      connection.quit(),
    ]);
    closeStorageConnection();
    throw error;
  } finally {
    if (readinessTimer) clearTimeout(readinessTimer);
  }
  const ai = new AiServices(env);
  const pipeline = new VideoPipeline({ env, videoTools, ai });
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
          const data = processVideoJobDataSchema.parse(job.data);
          const result = await pipeline.processVideo(job, data);
          await (async () => {
            const project = await prisma.project.findFirst({
              where: { id: data.projectId, userId: data.userId },
              select: {
                id: true,
                name: true,
                user: { select: { email: true, emailVerifiedAt: true, name: true } },
              },
            });
            if (!project) {
              logger.warn({ projectId: data.projectId }, "project-ready email skipped because project was not found");
              return;
            }
            if (!project.user.emailVerifiedAt && env.NODE_ENV === "production") {
              logger.warn(
                { projectId: data.projectId, processingJobId: data.jobId },
                "project-ready email skipped because the user email is not verified",
              );
              return;
            }
            const notification = await sendProjectReadyEmail({
              env,
              processingJobId: data.jobId,
              projectId: project.id,
              projectName: project.name,
              recipientEmail: project.user.email,
              recipientName: project.user.name,
              clipCount: result.clipIds.length,
            });
            logger.info(
              {
                processingJobId: data.jobId,
                projectId: project.id,
                notificationStatus: notification.status,
                ...(notification.status === "skipped" ? { reason: notification.reason } : {}),
              },
              notification.status === "sent"
                ? "project-ready email accepted by provider"
                : "project-ready email skipped",
            );
          })().catch((notificationError) => {
            logger.error(
              { error: notificationError, processingJobId: data.jobId, projectId: data.projectId },
              "project completed, but the project-ready email could not be sent",
            );
          });
          return result;
        }
        if (job.name === VideoJobName.EXPORT_CLIP) {
          return await pipeline.exportClip(job, exportClipJobDataSchema.parse(job.data));
        }
        if (job.name === VideoJobName.DELETE_PROJECT) {
          const data = deleteProjectJobDataSchema.parse(job.data);
          try {
            await cleanupArchivedProject(data);
          } catch (error) {
            throw new PipelineError(
              "PROJECT_CLEANUP_FAILED",
              error instanceof Error ? error.message : "Project cleanup failed",
              true,
              error,
            );
          }
          return { projectId: data.projectId };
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
  const eventPersistence = new Set<Promise<unknown>>();
  const trackEventPersistence = (operation: Promise<unknown>) => {
    eventPersistence.add(operation);
    void operation.finally(() => eventPersistence.delete(operation));
  };

  worker.on("completed", (job) => {
    logger.info({ queueJobId: job.id, name: job.name }, "processing job completed");
  });
  worker.on("failed", (job, error) => {
    logger.warn(
      { queueJobId: job?.id, name: job?.name, error: error.message },
      "BullMQ marked processing job as failed",
    );
    if (job) {
      trackEventPersistence(recordFailure(job, error, { attemptAlreadyCounted: true }).catch((persistenceError) =>
        logger.error(
          {
            error: persistenceError,
            queueJobId: job.id,
            processingJobId: job.data.jobId,
          },
          "failed BullMQ event could not be persisted",
        ),
      ));
    }
  });
  worker.on("stalled", (jobId, previousState) => {
    logger.warn({ queueJobId: jobId, previousState }, "BullMQ detected a stalled job");
    trackEventPersistence(prisma.processingJob.updateMany({
      where: {
        id: jobId,
        status: "ACTIVE",
        canceledAt: null,
      },
      data: {
        status: "RETRYING",
        progressDetail: "Worker stalled; BullMQ will retry",
        errorCode: "WORKER_STALLED",
        errorMessage: "The worker lost its BullMQ lock while processing this job",
        heartbeatAt: new Date(),
      },
    }).catch((error: unknown) =>
      logger.error(
        { error, queueJobId: jobId },
        "stalled BullMQ event could not be persisted",
      ),
    ));
  });
  worker.on("error", (error) => logger.error({ error }, "worker connection error"));

  let reconciliationInFlight: Promise<void> | undefined;
  const triggerReconciliation = () => {
    if (reconciliationInFlight) return;
    reconciliationInFlight = reconcileProcessingState()
      .catch((error) => logger.error({ error }, "processing state reconciliation failed"))
      .finally(() => {
        reconciliationInFlight = undefined;
      });
  };
  const reconciliationTimer = setInterval(triggerReconciliation, 60_000);
  reconciliationTimer.unref();
  triggerReconciliation();

  let retentionInFlight: Promise<void> | undefined;
  const triggerRetentionCleanup = () => {
    if (retentionInFlight) return;
    retentionInFlight = purgeExpiredCompletedVideos(env.VIDEO_RETENTION_DAYS)
      .catch((error) => logger.error({ error }, "expired video cleanup failed"))
      .finally(() => {
        retentionInFlight = undefined;
      });
  };
  const retentionTimer = setInterval(
    triggerRetentionCleanup,
    env.VIDEO_RETENTION_CHECK_INTERVAL_HOURS * 60 * 60 * 1_000,
  );
  retentionTimer.unref();
  triggerRetentionCleanup();

  let shuttingDown = false;
  const shutdown = async (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "shutting down worker");
    const forcedExit = setTimeout(() => { ai.close(); process.exit(1); }, 30_000);
    forcedExit.unref();
    clearInterval(reconciliationTimer);
    clearInterval(retentionTimer);
    await worker.close(false).catch((error) => logger.error({ error }, "failed to close worker"));
    ai.close();
    await Promise.allSettled([...eventPersistence]);
    await reconciliationInFlight;
    await retentionInFlight;
    await closeQueueConnections().catch((error) =>
      logger.error({ error }, "failed to close queue producer connections"),
    );
    if (connection.status !== "end") {
      await connection.quit().catch((error) => logger.error({ error }, "failed to close Redis"));
    }
    try {
      closeStorageConnection();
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
