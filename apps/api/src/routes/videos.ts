import { randomUUID } from "node:crypto";
import { isIP } from "node:net";
import type { FastifyPluginAsync } from "fastify";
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
  lockUserAdmission,
} from "../lib/admission.js";
import { parseWith, requireCurrentUser } from "../lib/http.js";
import { findOwnedProject, findOwnedVideo } from "../lib/ownership.js";
import { presentJob, presentVideo } from "../lib/presenters.js";

const videoInProjectParamsSchema = projectParamsSchema.merge(videoParamsSchema);
const alreadyProcessingStatuses = new Set<VideoStatus>([
  VideoStatus.QUEUED,
  VideoStatus.PROCESSING,
  VideoStatus.COMPLETED,
]);

function normalizeEtag(value: string): string {
  return value.trim().replace(/^"|"$/g, "");
}

function isPrivateIpv4(hostname: string): boolean {
  const octets = hostname.split(".").map(Number);
  if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part))) return false;
  const [first, second] = octets as [number, number, number, number];
  return (
    first === 0 ||
    first === 10 ||
    first === 127 ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    first >= 224
  );
}

function assertSafeRemoteVideoUrl(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== "https:") {
    throw new AppError("VALIDATION_ERROR", "Only HTTPS video URLs are accepted", 400);
  }
  if (url.username || url.password) {
    throw new AppError("VALIDATION_ERROR", "URLs with embedded credentials are not accepted", 400);
  }
  const rawHostname = url.hostname.toLowerCase().replace(/\.$/, "");
  // WHATWG URL keeps brackets around IPv6 literals in some Node versions.
  const hostname =
    rawHostname.startsWith("[") && rawHostname.endsWith("]")
      ? rawHostname.slice(1, -1)
      : rawHostname;
  const blockedHostname =
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname === "metadata.google.internal";
  const ipVersion = isIP(hostname);
  const blockedIp =
    (ipVersion === 4 && isPrivateIpv4(hostname)) ||
    (ipVersion === 6 &&
      (hostname === "::" ||
        hostname === "::1" ||
        hostname.startsWith("fc") ||
        hostname.startsWith("fd") ||
        hostname.startsWith("fe8") ||
        hostname.startsWith("fe9") ||
        hostname.startsWith("fea") ||
        hostname.startsWith("feb") ||
        hostname.startsWith("ff") ||
        // IPv4-mapped literals are unnecessary for user-facing video URLs and
        // are blocked wholesale to avoid alternate encodings of private IPv4.
        hostname.startsWith("::ffff:")));
  if (blockedHostname || blockedIp) {
    throw new AppError("VALIDATION_ERROR", "Private network URLs are not accepted", 400);
  }
  return url;
}

async function markQueueFailure(input: {
  jobId: string;
  videoId: string;
  fallbackVideoStatus: VideoStatus;
  error: unknown;
}) {
  const message = input.error instanceof Error ? input.error.message : "Queue unavailable";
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
        failureMessage: "The processing job could not be queued. Please try again.",
      },
    }),
  ]);
}

export const videoRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.post("/projects/:projectId/videos/upload-url", async (request, reply) => {
    const env = getEnv();
    const user = requireCurrentUser(request);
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
        `Video exceeds the ${env.MAX_UPLOAD_BYTES} byte upload limit`,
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
    const upload = await storage.createPresignedUpload({
      key,
      contentType: input.mimeType,
      contentLength: input.sizeBytes,
      expiresInSeconds: env.UPLOAD_URL_TTL_SECONDS,
    });
    const video = await prisma.$transaction(async (transaction) => {
      await lockUserAdmission(transaction, user.id);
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
    return reply.code(201).send({
      video: presentVideo(video),
      upload: {
        method: "PUT",
        url: upload.url,
        headers: upload.headers ?? { "content-type": input.mimeType },
        expiresAt: upload.expiresAt,
      },
    });
  });

  fastify.post("/projects/:projectId/videos/:videoId/complete", async (request, reply) => {
    const user = requireCurrentUser(request);
    const { projectId, videoId } = parseWith(videoInProjectParamsSchema, request.params);
    const input = parseWith(completeVideoUploadSchema, request.body ?? {});
    const video = await findOwnedVideo(user.id, videoId);
    if (video.projectId !== projectId || video.sourceType !== VideoSourceType.UPLOAD) {
      throw new AppError("NOT_FOUND", "Uploaded video not found in this project", 404);
    }

    if (
      alreadyProcessingStatuses.has(video.status)
    ) {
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
      throw new AppError("INVALID_VIDEO_STATE", "Video has no upload storage key", 409);
    }
    await Promise.all([assertUsageAdmission(user.id), assertJobCapacity(user.id)]);
    const object = await storage.headObject(video.sourceStorageKey);
    if (!object.exists) {
      throw new AppError("UPLOAD_NOT_FOUND", "Uploaded object was not found", 409);
    }
    if (
      video.sourceSizeBytes !== null &&
      object.contentLength !== undefined &&
      BigInt(object.contentLength) !== video.sourceSizeBytes
    ) {
      throw new AppError("INVALID_VIDEO_STATE", "Uploaded object size does not match", 409);
    }
    if (
      video.sourceMimeType &&
      object.contentType &&
      object.contentType.split(";")[0]?.trim().toLowerCase() !== video.sourceMimeType.toLowerCase()
    ) {
      throw new AppError("INVALID_VIDEO_STATE", "Uploaded object content type does not match", 409);
    }
    if (input.etag && object.etag && normalizeEtag(input.etag) !== normalizeEtag(object.etag)) {
      throw new AppError("INVALID_VIDEO_STATE", "Uploaded object ETag does not match", 409);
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
      ...(input.trimStartSeconds !== undefined ? { trimStartSeconds: input.trimStartSeconds } : {}),
      ...(input.trimEndSeconds !== undefined ? { trimEndSeconds: input.trimEndSeconds } : {}),
    };
    let queued;
    try {
      queued = await prisma.$transaction(async (transaction) => {
        await lockUserAdmission(transaction, user.id);
        await assertUsageAdmission(user.id, transaction);
        await assertJobCapacity(user.id, transaction);
        const updated = await transaction.video.updateMany({
          where: {
            id: videoId,
            status: { in: [VideoStatus.UPLOADING, VideoStatus.READY, VideoStatus.FAILED] },
          },
          data: {
            status: VideoStatus.QUEUED,
            uploadedAt: video.uploadedAt ?? new Date(),
            failureCode: null,
            failureMessage: null,
          },
        });
        if (updated.count !== 1) {
          throw new AppError("CONFLICT", "Video processing was already queued", 409);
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
        const updatedVideo = await transaction.video.findUniqueOrThrow({ where: { id: videoId } });
        return { job, video: updatedVideo };
      });
    } catch (error) {
      if (error instanceof AppError && error.code === "CONFLICT") {
        const existingJob = await prisma.processingJob.findFirst({
          where: { videoId, type: ProcessingJobType.FULL_PIPELINE },
          orderBy: { createdAt: "desc" },
        });
        const currentVideo = await prisma.video.findUniqueOrThrow({ where: { id: videoId } });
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
      await enqueueProcessVideo(queueData);
    } catch (error) {
      request.log.error({ err: error, jobId, videoId }, "Failed to publish processing job");
      await markQueueFailure({
        jobId,
        videoId,
        fallbackVideoStatus: VideoStatus.READY,
        error,
      });
      throw new AppError("QUEUE_ERROR", "Processing queue is temporarily unavailable", 503);
    }
    return reply.code(202).send({
      video: presentVideo(queued.video),
      job: presentJob(queued.job),
      idempotent: false,
    });
  });

  fastify.post("/projects/:projectId/videos/from-url", async (request, reply) => {
    const user = requireCurrentUser(request);
    const { projectId } = parseWith(projectParamsSchema, request.params);
    const input = parseWith(ingestVideoFromUrlSchema, request.body);
    const url = assertSafeRemoteVideoUrl(input.url);
    await findOwnedProject(user.id, projectId);
    await Promise.all([assertUsageAdmission(user.id), assertJobCapacity(user.id)]);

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
      ...(input.trimStartSeconds !== undefined ? { trimStartSeconds: input.trimStartSeconds } : {}),
      ...(input.trimEndSeconds !== undefined ? { trimEndSeconds: input.trimEndSeconds } : {}),
    };
    const created = await prisma.$transaction(async (transaction) => {
      await lockUserAdmission(transaction, user.id);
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
      await enqueueProcessVideo(queueData);
    } catch (error) {
      request.log.error({ err: error, jobId, videoId }, "Failed to publish URL processing job");
      await markQueueFailure({
        jobId,
        videoId,
        fallbackVideoStatus: VideoStatus.FAILED,
        error,
      });
      throw new AppError("QUEUE_ERROR", "Processing queue is temporarily unavailable", 503);
    }
    return reply.code(202).send({
      video: presentVideo(created.video),
      job: presentJob(created.job),
    });
  });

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
      nextCursor: hasMore ? page.at(-1)?.id ?? null : null,
    };
  });

  fastify.get("/videos/:videoId", async (request) => {
    const user = requireCurrentUser(request);
    const { videoId } = parseWith(videoParamsSchema, request.params);
    const video = await findOwnedVideo(user.id, videoId);
    return { video: presentVideo(video) };
  });

  fastify.get("/videos/:videoId/source-url", async (request) => {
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
    return { url: signed.url, expiresAt: signed.expiresAt };
  });
};
