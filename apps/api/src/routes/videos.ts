import { randomUUID } from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import {
  ProcessingJobStatus,
  ProcessingJobType,
  ProcessingStage,
  VideoSourceType,
  VideoStatus,
  prisma,
} from "@clipforge/database";
import { enqueueProcessVideo } from "@clipforge/queue";
import {
  AppError,
  completeVideoUploadSchema,
  ingestVideoFromUrlSchema,
  videoUrlMetadataSchema,
  paginationQuerySchema,
  projectParamsSchema,
  requestVideoUploadSchema,
  signedUrlQuerySchema,
  videoParamsSchema,
  type ProcessVideoJobData,
} from "@clipforge/shared";
import { buildOriginalKey, storage } from "@clipforge/storage";
import { getEnv } from "../config/env.js";
import {
  assertJobCapacity,
  assertStorageCapacity,
  assertUploadCapacity,
  assertUsageAdmission,
  getUserQueuePriority,
  lockUserAdmission,
} from "../lib/admission.js";
import {
  parseWith,
  requireCurrentUser,
  requireVerifiedUser,
} from "../lib/http.js";
import { assertBackgroundMusicAvailable } from "../lib/music.js";
import { findOwnedProject, findOwnedVideo } from "../lib/ownership.js";
import { presentJob, presentVideo } from "../lib/presenters.js";
import {
  canonicalizeYouTubeVideoUrl,
  resolvePublicRemoteVideoUrl,
} from "../lib/remote-video-url.js";
import {
  inspectRemoteVideo,
  MetadataInspectionBusyError,
  YouTubeApiError,
  YouTubeVideoUnavailableError,
} from "../lib/video-metadata.js";

const videoInProjectParamsSchema = projectParamsSchema.merge(videoParamsSchema);
const alreadyProcessingStatuses = new Set<VideoStatus>([
  VideoStatus.QUEUED,
  VideoStatus.PROCESSING,
  VideoStatus.COMPLETED,
]);
// Backblaze multipart uploads require the browser to read an ETag for every
// part and are more sensitive to intermediary/CORS failures. A regular
// presigned PUT is supported for files in this range and is more compatible
// across mobile browsers, so reserve multipart for genuinely large sources.
const multipartThresholdBytes = 256 * 1024 * 1024;
const multipartPartSizeBytes = 10 * 1024 * 1024;
const multipartCompleteSchema = z.object({
  uploadId: z.string().min(1).max(1_000),
  parts: z.array(z.object({ partNumber: z.number().int().positive().max(10_000), etag: z.string().min(1).max(500) })).min(1).max(10_000),
});

function normalizeEtag(value: string): string {
  return value.trim().replace(/^"|"$/g, "");
}

async function markQueueFailure(input: {
  jobId: string;
  videoId: string;
  fallbackVideoStatus: VideoStatus;
  error: unknown;
}) {
  const message =
    input.error instanceof Error ? input.error.message : "Queue unavailable";
  await prisma.$transaction([
    prisma.processingJob.updateMany({
      where: { id: input.jobId, status: ProcessingJobStatus.QUEUED },
      data: {
        status: ProcessingJobStatus.FAILED,
        errorCode: "QUEUE_PUBLISH_FAILED",
        errorMessage: message.slice(0, 2_000),
        finishedAt: new Date(),
      },
    }),
    prisma.video.updateMany({
      where: { id: input.videoId, status: VideoStatus.QUEUED },
      data: {
        status: input.fallbackVideoStatus,
        failureCode: "QUEUE_PUBLISH_FAILED",
        failureMessage:
          "The processing job could not be queued. Please try again.",
      },
    }),
  ]);
}

export const videoRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get("/videos/upload-limits", async (request) => {
    requireCurrentUser(request);
    const env = getEnv();
    return { maxBytes: env.MAX_UPLOAD_BYTES, maxDurationSeconds: env.MAX_SOURCE_DURATION_SECONDS };
  });
  fastify.post("/videos/url-metadata", async (request) => {
    const env = getEnv();
    requireVerifiedUser(request);
    const input = parseWith(videoUrlMetadataSchema, request.body);

    try {
      const metadata = await inspectRemoteVideo(input.url, {
        executable: env.YTDLP_PATH,
        ...(env.YOUTUBE_API_KEY
          ? { youtubeApiKey: env.YOUTUBE_API_KEY }
          : {}),
        timeoutMs: env.YTDLP_METADATA_TIMEOUT_MS,
        maxConcurrency: env.YTDLP_METADATA_MAX_CONCURRENCY,
      });
      if (metadata.durationSeconds > env.MAX_SOURCE_DURATION_SECONDS) {
        throw new AppError(
          "USAGE_LIMIT_EXCEEDED",
          `O vídeo deve ter no máximo ${Math.floor(env.MAX_SOURCE_DURATION_SECONDS / 60)} minutos.`,
          422,
        );
      }
      return metadata;
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (error instanceof MetadataInspectionBusyError) {
        throw new AppError(
          "RATE_LIMITED",
          "Video metadata inspection is busy. Please retry shortly.",
          429,
        );
      }
      if (error instanceof YouTubeVideoUnavailableError) {
        throw new AppError("VALIDATION_ERROR", error.message, 422);
      }
      if (error instanceof YouTubeApiError) {
        request.log.warn({ err: error }, "YouTube Data API request failed");
        throw new AppError(
          "INTERNAL_ERROR",
          "Não foi possível consultar o YouTube agora. Tente novamente em instantes.",
          503,
        );
      }
      request.log.info(
        { err: error, hostname: new URL(input.url).hostname },
        "Remote video metadata was unavailable",
      );
      throw new AppError(
        "VALIDATION_ERROR",
        "Não foi possível identificar a duração desse vídeo.",
        422,
      );
    }
  });

  fastify.post(
    "/projects/:projectId/videos/upload-url",
    async (request, reply) => {
      const env = getEnv();
      const user = requireVerifiedUser(request);
      const { projectId } = parseWith(projectParamsSchema, request.params);
      const input = parseWith(requestVideoUploadSchema, request.body);
      await findOwnedProject(user.id, projectId);
      await Promise.all([
        assertUsageAdmission(user.id),
        assertUploadCapacity(user.id),
        assertStorageCapacity(user.id, input.sizeBytes),
      ]);
      if (input.sizeBytes > env.MAX_UPLOAD_BYTES) {
        throw new AppError(
          "VALIDATION_ERROR",
          `O arquivo excede o limite de ${(env.MAX_UPLOAD_BYTES / 1024 ** 3).toFixed(1)} GB configurado no servidor.`,
          413,
        );
      }

      const videoId = randomUUID();
      const key = buildOriginalKey({
        userId: user.id,
        projectId,
        videoId,
        filename: input.filename,
      });
      const video = await prisma.$transaction(async (transaction) => {
        await lockUserAdmission(transaction, user.id);
        const activeProject = await transaction.project.findFirst({
          where: { id: projectId, userId: user.id, archivedAt: null },
          select: { id: true },
        });
        if (!activeProject)
          throw new AppError("NOT_FOUND", "Project not found", 404);
        await assertUsageAdmission(user.id, transaction);
        await assertUploadCapacity(user.id, transaction);
        await assertStorageCapacity(user.id, input.sizeBytes, transaction);
        return transaction.video.create({
          data: {
            id: videoId,
            projectId,
            sourceType: VideoSourceType.UPLOAD,
            status: VideoStatus.UPLOADING,
            originalFilename: input.filename,
            sourceStorageKey: key,
            sourceMimeType: input.mimeType,
            sourceSizeBytes: BigInt(input.sizeBytes),
          },
        });
      });
      if (input.sizeBytes >= multipartThresholdBytes) {
        try {
          const uploadId = await storage.createMultipartUpload({ key, contentType: input.mimeType });
          const partCount = Math.ceil(input.sizeBytes / multipartPartSizeBytes);
          const parts = await Promise.all(Array.from({ length: partCount }, async (_, index) => ({
            partNumber: index + 1,
            url: await storage.createPresignedUploadPart({
              key,
              uploadId,
              partNumber: index + 1,
              expiresInSeconds: env.UPLOAD_URL_TTL_SECONDS,
            }),
          })));
          return reply.code(201).send({
            video: presentVideo(video),
            upload: { method: "MULTIPART", uploadId, partSize: multipartPartSizeBytes, parts },
          });
        } catch (error) {
          await prisma.video.deleteMany({ where: { id: videoId, status: VideoStatus.UPLOADING } });
          throw error;
        }
      }
      const upload = await storage.createPresignedUpload({
        key,
        contentType: input.mimeType,
        contentLength: input.sizeBytes,
        expiresInSeconds: env.UPLOAD_URL_TTL_SECONDS,
      });
      return reply.code(201).send({
        video: presentVideo(video),
        upload: {
          method: "PUT",
          url: upload.url,
          headers: upload.headers ?? { "content-type": input.mimeType },
          expiresAt: upload.expiresAt,
        },
      });
    },
  );

  fastify.post(
    "/projects/:projectId/videos/:videoId/multipart-part-url",
    async (request) => {
      const user = requireVerifiedUser(request);
      const { projectId, videoId } = parseWith(videoInProjectParamsSchema, request.params);
      const input = parseWith(z.object({
        uploadId: z.string().min(1).max(1_000),
        partNumber: z.number().int().positive().max(10_000),
      }), request.body);
      const video = await findOwnedVideo(user.id, videoId);
      if (video.projectId !== projectId || video.sourceType !== VideoSourceType.UPLOAD ||
          video.status !== VideoStatus.UPLOADING || !video.sourceStorageKey ||
          input.partNumber > Math.ceil(Number(video.sourceSizeBytes ?? 0) / multipartPartSizeBytes)) {
        throw new AppError("INVALID_VIDEO_STATE", "Este upload não pode ser retomado.", 409);
      }
      return { url: await storage.createPresignedUploadPart({
        key: video.sourceStorageKey,
        uploadId: input.uploadId,
        partNumber: input.partNumber,
        expiresInSeconds: getEnv().UPLOAD_URL_TTL_SECONDS,
      }) };
    },
  );

  fastify.post(
    "/projects/:projectId/videos/:videoId/multipart-complete",
    async (request) => {
      const user = requireVerifiedUser(request);
      const { projectId, videoId } = parseWith(videoInProjectParamsSchema, request.params);
      const input = parseWith(multipartCompleteSchema, request.body);
      const video = await findOwnedVideo(user.id, videoId);
      if (video.projectId !== projectId || video.status !== VideoStatus.UPLOADING || !video.sourceStorageKey) {
        throw new AppError("INVALID_VIDEO_STATE", "Este upload não pode mais ser concluído.", 409);
      }
      await storage.completeMultipartUpload({
        key: video.sourceStorageKey,
        uploadId: input.uploadId,
        parts: input.parts.map((part) => ({ partNumber: part.partNumber, etag: normalizeEtag(part.etag) })),
      });
      return { completed: true };
    },
  );

  fastify.post(
    "/projects/:projectId/videos/:videoId/complete",
    async (request, reply) => {
      const user = requireVerifiedUser(request);
      const { projectId, videoId } = parseWith(
        videoInProjectParamsSchema,
        request.params,
      );
      const input = parseWith(completeVideoUploadSchema, request.body ?? {});
      const video = await findOwnedVideo(user.id, videoId);
      await assertBackgroundMusicAvailable({
        music: input.backgroundMusic,
        userId: user.id,
        projectId,
      });
      if (
        video.projectId !== projectId ||
        video.sourceType !== VideoSourceType.UPLOAD
      ) {
        throw new AppError(
          "NOT_FOUND",
          "Uploaded video not found in this project",
          404,
        );
      }

      if (alreadyProcessingStatuses.has(video.status)) {
        const existingJob = await prisma.processingJob.findFirst({
          where: { videoId, type: ProcessingJobType.FULL_PIPELINE },
          orderBy: { createdAt: "desc" },
        });
        if (existingJob) {
          return reply.send({
            video: presentVideo(video),
            job: presentJob(existingJob),
            idempotent: true,
          });
        }
      }

      if (!video.sourceStorageKey) {
        throw new AppError(
          "INVALID_VIDEO_STATE",
          "Video has no upload storage key",
          409,
        );
      }
      await Promise.all([
        assertUsageAdmission(user.id),
        assertJobCapacity(user.id),
      ]);
      const object = await storage.headObject(video.sourceStorageKey);
      if (!object.exists) {
        throw new AppError(
          "UPLOAD_NOT_FOUND",
          "Uploaded object was not found",
          409,
        );
      }
      if (
        video.sourceSizeBytes !== null &&
        object.contentLength !== undefined &&
        BigInt(object.contentLength) !== video.sourceSizeBytes
      ) {
        throw new AppError(
          "INVALID_VIDEO_STATE",
          "Uploaded object size does not match",
          409,
        );
      }
      if (
        video.sourceMimeType &&
        object.contentType &&
        object.contentType.split(";")[0]?.trim().toLowerCase() !==
          video.sourceMimeType.toLowerCase()
      ) {
        throw new AppError(
          "INVALID_VIDEO_STATE",
          "Uploaded object content type does not match",
          409,
        );
      }
      if (
        input.etag &&
        object.etag &&
        normalizeEtag(input.etag) !== normalizeEtag(object.etag)
      ) {
        throw new AppError(
          "INVALID_VIDEO_STATE",
          "Uploaded object ETag does not match",
          409,
        );
      }

      const jobId = randomUUID();
      const queueData: ProcessVideoJobData = {
        jobId,
        videoId,
        projectId,
        userId: user.id,
        source: { kind: "UPLOAD", storageKey: video.sourceStorageKey },
        requestedClipCount: input.requestedClipCount,
        ...(input.outputWidth ? { outputWidth: input.outputWidth } : {}),
        ...(input.outputHeight ? { outputHeight: input.outputHeight } : {}),
        ...(input.trimStartSeconds !== undefined
          ? { trimStartSeconds: input.trimStartSeconds }
          : {}),
        ...(input.trimEndSeconds !== undefined
          ? { trimEndSeconds: input.trimEndSeconds }
          : {}),
        ...(input.backgroundMusic !== undefined
          ? { backgroundMusic: input.backgroundMusic }
          : {}),
        ...(input.captions !== undefined ? { captions: input.captions } : {}),
        captionLanguage: input.captionLanguage,
        ...(input.captionFontSize !== undefined
          ? { captionFontSize: input.captionFontSize }
          : {}),
        ...(input.captionPosition !== undefined
          ? { captionPosition: input.captionPosition }
          : {}),
      };
      let queued;
      try {
        queued = await prisma.$transaction(async (transaction) => {
          await lockUserAdmission(transaction, user.id);
          const activeProject = await transaction.project.findFirst({
            where: { id: projectId, userId: user.id, archivedAt: null },
            select: { id: true },
          });
          if (!activeProject)
            throw new AppError("NOT_FOUND", "Project not found", 404);
          await assertUsageAdmission(user.id, transaction);
          await assertJobCapacity(user.id, transaction);
          const updated = await transaction.video.updateMany({
            where: {
              id: videoId,
              status: {
                in: [
                  VideoStatus.UPLOADING,
                  VideoStatus.READY,
                  VideoStatus.FAILED,
                ],
              },
            },
            data: {
              status: VideoStatus.QUEUED,
              uploadedAt: video.uploadedAt ?? new Date(),
              failureCode: null,
              failureMessage: null,
            },
          });
          if (updated.count !== 1) {
            throw new AppError(
              "CONFLICT",
              "Video processing was already queued",
              409,
            );
          }
          const job = await transaction.processingJob.create({
            data: {
              id: jobId,
              projectId,
              videoId,
              type: ProcessingJobType.FULL_PIPELINE,
              status: ProcessingJobStatus.QUEUED,
              stage: ProcessingStage.QUEUED,
              progress: 0,
              queueJobId: jobId,
              payload: queueData,
            },
          });
          const updatedVideo = await transaction.video.findUniqueOrThrow({
            where: { id: videoId },
          });
          return { job, video: updatedVideo };
        });
      } catch (error) {
        if (error instanceof AppError && error.code === "CONFLICT") {
          const existingJob = await prisma.processingJob.findFirst({
            where: { videoId, type: ProcessingJobType.FULL_PIPELINE },
            orderBy: { createdAt: "desc" },
          });
          const currentVideo = await prisma.video.findUniqueOrThrow({
            where: { id: videoId },
          });
          if (existingJob) {
            return reply.send({
              video: presentVideo(currentVideo),
              job: presentJob(existingJob),
              idempotent: true,
            });
          }
        }
        throw error;
      }

      try {
        const priority = await getUserQueuePriority(user.id);
        await enqueueProcessVideo(queueData, { priority });
      } catch (error) {
        request.log.error(
          { err: error, jobId, videoId },
          "Failed to publish processing job",
        );
        await markQueueFailure({
          jobId,
          videoId,
          fallbackVideoStatus: VideoStatus.READY,
          error,
        });
        throw new AppError(
          "QUEUE_ERROR",
          "Processing queue is temporarily unavailable",
          503,
        );
      }
      return reply.code(202).send({
        video: presentVideo(queued.video),
        job: presentJob(queued.job),
        idempotent: false,
      });
    },
  );

  fastify.post(
    "/projects/:projectId/videos/from-url",
    async (request, reply) => {
      const user = requireVerifiedUser(request);
      const { projectId } = parseWith(projectParamsSchema, request.params);
      const input = parseWith(ingestVideoFromUrlSchema, request.body);
      const canonicalYouTubeUrl = canonicalizeYouTubeVideoUrl(input.url);
      const url = await resolvePublicRemoteVideoUrl(
        (canonicalYouTubeUrl ?? new URL(input.url)).href,
      );
      const env = getEnv();
      if (env.YOUTUBE_API_KEY) {
        let metadata;
        try {
          metadata = await inspectRemoteVideo(url.href, {
            youtubeApiKey: env.YOUTUBE_API_KEY,
            timeoutMs: env.YTDLP_METADATA_TIMEOUT_MS,
            maxConcurrency: env.YTDLP_METADATA_MAX_CONCURRENCY,
          });
        } catch (error) {
          if (error instanceof YouTubeVideoUnavailableError) {
            throw new AppError("VALIDATION_ERROR", error.message, 422);
          }
          if (error instanceof MetadataInspectionBusyError) {
            throw new AppError(
              "RATE_LIMITED",
              "A validação do vídeo está ocupada. Tente novamente.",
              429,
            );
          }
          request.log.warn({ err: error }, "YouTube URL validation failed");
          throw new AppError(
            "INTERNAL_ERROR",
            "Não foi possível validar esse vídeo no YouTube agora.",
            503,
          );
        }
        if (metadata.durationSeconds > env.MAX_SOURCE_DURATION_SECONDS) {
          throw new AppError(
            "USAGE_LIMIT_EXCEEDED",
            `O vídeo deve ter no máximo ${Math.floor(env.MAX_SOURCE_DURATION_SECONDS / 60)} minutos.`,
            422,
          );
        }
        if (!input.title && metadata.title) input.title = metadata.title;
      }
      await findOwnedProject(user.id, projectId);
      await assertBackgroundMusicAvailable({
        music: input.backgroundMusic,
        userId: user.id,
        projectId,
      });
      await Promise.all([
        assertUsageAdmission(user.id),
        assertJobCapacity(user.id),
      ]);

      const videoId = randomUUID();
      const jobId = randomUUID();
      const queueData: ProcessVideoJobData = {
        jobId,
        videoId,
        projectId,
        userId: user.id,
        source: { kind: "URL", url: url.toString() },
        requestedClipCount: input.requestedClipCount,
        ...(input.outputWidth ? { outputWidth: input.outputWidth } : {}),
        ...(input.outputHeight ? { outputHeight: input.outputHeight } : {}),
        ...(input.trimStartSeconds !== undefined
          ? { trimStartSeconds: input.trimStartSeconds }
          : {}),
        ...(input.trimEndSeconds !== undefined
          ? { trimEndSeconds: input.trimEndSeconds }
          : {}),
        ...(input.backgroundMusic !== undefined
          ? { backgroundMusic: input.backgroundMusic }
          : {}),
        ...(input.captions !== undefined ? { captions: input.captions } : {}),
        captionLanguage: input.captionLanguage,
        ...(input.captionFontSize !== undefined
          ? { captionFontSize: input.captionFontSize }
          : {}),
        ...(input.captionPosition !== undefined
          ? { captionPosition: input.captionPosition }
          : {}),
      };
      const created = await prisma.$transaction(async (transaction) => {
        await lockUserAdmission(transaction, user.id);
        const activeProject = await transaction.project.findFirst({
          where: { id: projectId, userId: user.id, archivedAt: null },
          select: { id: true },
        });
        if (!activeProject)
          throw new AppError("NOT_FOUND", "Project not found", 404);
        await assertUsageAdmission(user.id, transaction);
        await assertJobCapacity(user.id, transaction);
        const video = await transaction.video.create({
          data: {
            id: videoId,
            projectId,
            sourceType: VideoSourceType.URL,
            sourceUrl: url.toString(),
            originalFilename: input.title ?? url.hostname,
            status: VideoStatus.QUEUED,
          },
        });
        const job = await transaction.processingJob.create({
          data: {
            id: jobId,
            projectId,
            videoId,
            type: ProcessingJobType.FULL_PIPELINE,
            status: ProcessingJobStatus.QUEUED,
            stage: ProcessingStage.QUEUED,
            progress: 0,
            queueJobId: jobId,
            payload: queueData,
          },
        });
        return { video, job };
      });
      try {
        const priority = await getUserQueuePriority(user.id);
        await enqueueProcessVideo(queueData, { priority });
      } catch (error) {
        request.log.error(
          { err: error, jobId, videoId },
          "Failed to publish URL processing job",
        );
        await markQueueFailure({
          jobId,
          videoId,
          fallbackVideoStatus: VideoStatus.FAILED,
          error,
        });
        throw new AppError(
          "QUEUE_ERROR",
          "Processing queue is temporarily unavailable",
          503,
        );
      }
      return reply.code(202).send({
        video: presentVideo(created.video),
        job: presentJob(created.job),
      });
    },
  );

  fastify.get("/projects/:projectId/videos", async (request) => {
    const user = requireCurrentUser(request);
    const { projectId } = parseWith(projectParamsSchema, request.params);
    const query = parseWith(paginationQuerySchema, request.query);
    await findOwnedProject(user.id, projectId);
    const videos = await prisma.video.findMany({
      where: { projectId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
    const hasMore = videos.length > query.limit;
    const page = hasMore ? videos.slice(0, query.limit) : videos;
    return {
      videos: page.map(presentVideo),
      nextCursor: hasMore ? (page.at(-1)?.id ?? null) : null,
    };
  });

  fastify.get("/videos/:videoId", async (request) => {
    const user = requireCurrentUser(request);
    const { videoId } = parseWith(videoParamsSchema, request.params);
    const video = await findOwnedVideo(user.id, videoId);
    return { video: presentVideo(video) };
  });

  fastify.get("/videos/:videoId/source-url", async (request, reply) => {
    const env = getEnv();
    const user = requireCurrentUser(request);
    const { videoId } = parseWith(videoParamsSchema, request.params);
    const query = parseWith(signedUrlQuerySchema, request.query);
    const video = await findOwnedVideo(user.id, videoId);
    if (!video.sourceStorageKey) {
      throw new AppError(
        "INVALID_VIDEO_STATE",
        "A stored source file is not available for this video yet",
        409,
      );
    }
    const signed = await storage.createPresignedDownload({
      key: video.sourceStorageKey,
      expiresInSeconds: Math.min(
        query.expiresIn ?? env.DOWNLOAD_URL_TTL_SECONDS,
        env.DOWNLOAD_URL_TTL_SECONDS,
      ),
      disposition: "inline",
      downloadFilename: video.originalFilename ?? "source.mp4",
    });
    reply.header("cache-control", "private, no-store");
    return { url: signed.url, expiresAt: signed.expiresAt };
  });
};
