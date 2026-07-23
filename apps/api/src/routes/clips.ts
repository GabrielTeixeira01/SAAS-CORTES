import { randomUUID } from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import {
  ClipStatus,
  ProcessingJobStatus,
  ProcessingJobType,
  ProcessingStage,
  Prisma,
  prisma,
} from "@clipforge/database";
import { enqueueExportClip } from "@clipforge/queue";
import {
  adjustClipSchema,
  AppError,
  clipParamsSchema,
  entityIdSchema,
  paginationQuerySchema,
  projectParamsSchema,
  signedUrlQuerySchema,
  type ExportClipJobData,
} from "@clipforge/shared";
import { storage } from "@clipforge/storage";
import { getEnv } from "../config/env.js";
import { parseWith, requireCurrentUser } from "../lib/http.js";
import { findOwnedClip, findOwnedProject } from "../lib/ownership.js";
import { presentClip, presentJob } from "../lib/presenters.js";

const clipsQuerySchema = paginationQuerySchema.extend({
  videoId: entityIdSchema.optional(),
  status: z.nativeEnum(ClipStatus).optional(),
});

function mergedRenderSettings(
  current: Prisma.JsonValue,
  outlineWidth: number | undefined,
): Prisma.InputJsonValue | typeof Prisma.JsonNull | undefined {
  if (outlineWidth === undefined) return undefined;
  const base =
    current && typeof current === "object" && !Array.isArray(current)
      ? (current as Prisma.JsonObject)
      : {};
  return { ...base, outlineWidth };
}

export const clipRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get("/projects/:projectId/clips", async (request) => {
    const user = requireCurrentUser(request);
    const { projectId } = parseWith(projectParamsSchema, request.params);
    const query = parseWith(clipsQuerySchema, request.query);
    await findOwnedProject(user.id, projectId);
    const clips = await prisma.clip.findMany({
      where: {
        projectId,
        ...(query.videoId ? { videoId: query.videoId } : {}),
        ...(query.status ? { status: query.status } : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
    const hasMore = clips.length > query.limit;
    const page = hasMore ? clips.slice(0, query.limit) : clips;
    return {
      clips: page.map(presentClip),
      nextCursor: hasMore ? page.at(-1)?.id ?? null : null,
    };
  });

  fastify.get("/clips/:clipId", async (request) => {
    const user = requireCurrentUser(request);
    const { clipId } = parseWith(clipParamsSchema, request.params);
    const clip = await findOwnedClip(user.id, clipId);
    return { clip: presentClip(clip) };
  });

  fastify.patch("/clips/:clipId", async (request) => {
    const user = requireCurrentUser(request);
    const { clipId } = parseWith(clipParamsSchema, request.params);
    const input = parseWith(adjustClipSchema, request.body);
    const clip = await findOwnedClip(user.id, clipId);
    if (clip.status === ClipStatus.QUEUED || clip.status === ClipStatus.RENDERING) {
      throw new AppError("CONFLICT", "A clip being rendered cannot be edited", 409);
    }

    const startMs = Math.round((input.startSeconds ?? clip.startMs / 1_000) * 1_000);
    const endMs = Math.round((input.endSeconds ?? clip.endMs / 1_000) * 1_000);
    const durationMs = endMs - startMs;
    if (durationMs < 5_000 || durationMs > 180_000) {
      throw new AppError(
        "VALIDATION_ERROR",
        "Adjusted clips must be between 5 and 180 seconds",
        400,
      );
    }
    if (clip.video.durationMs !== null && endMs > clip.video.durationMs) {
      throw new AppError("VALIDATION_ERROR", "Clip cannot end after the source video", 400);
    }

    const style = input.subtitleStyle;
    const renderChanged =
      input.startSeconds !== undefined || input.endSeconds !== undefined || style !== undefined;
    const renderSettings = mergedRenderSettings(clip.renderSettings, style?.outlineWidth);
    const updated = await prisma.$transaction(async (transaction) => {
      const changed = await transaction.clip.updateMany({
        where: {
          id: clipId,
          revision: clip.revision,
          status: { notIn: [ClipStatus.QUEUED, ClipStatus.RENDERING] },
        },
        data: {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.startSeconds !== undefined ? { startMs } : {}),
        ...(input.endSeconds !== undefined ? { endMs } : {}),
        ...(input.startSeconds !== undefined || input.endSeconds !== undefined
          ? { durationMs }
          : {}),
        ...(style?.fontFamily !== undefined ? { captionFontFamily: style.fontFamily } : {}),
        ...(style?.fontSize !== undefined ? { captionFontSize: style.fontSize } : {}),
        ...(style?.primaryColor !== undefined
          ? { captionPrimaryColor: style.primaryColor }
          : {}),
        ...(style?.highlightColor !== undefined
          ? { captionHighlightColor: style.highlightColor }
          : {}),
        ...(style?.outlineColor !== undefined
          ? { captionOutlineColor: style.outlineColor }
          : {}),
        ...(style?.position !== undefined ? { captionPosition: style.position } : {}),
        ...(renderSettings === undefined ? {} : { renderSettings }),
        ...(renderChanged
          ? {
              status: ClipStatus.SUGGESTED,
              outputStorageKey: null,
              outputSizeBytes: null,
              renderedAt: null,
              failureCode: null,
              failureMessage: null,
            }
          : {}),
        },
      });
      if (changed.count !== 1) {
        throw new AppError("CONFLICT", "The clip changed while it was being edited", 409);
      }
      return transaction.clip.findUniqueOrThrow({ where: { id: clipId } });
    });
    return { clip: presentClip(updated) };
  });

  fastify.post("/clips/:clipId/export", async (request, reply) => {
    const user = requireCurrentUser(request);
    const { clipId } = parseWith(clipParamsSchema, request.params);
    const existing = await findOwnedClip(user.id, clipId);
    if (existing.status === ClipStatus.QUEUED || existing.status === ClipStatus.RENDERING) {
      const currentJob = existing.processingJobId
        ? await prisma.processingJob.findUnique({ where: { id: existing.processingJobId } })
        : null;
      if (currentJob) {
        return reply.send({
          clip: presentClip(existing),
          job: presentJob(currentJob),
          idempotent: true,
        });
      }
      throw new AppError("CONFLICT", "Clip export is already in progress", 409);
    }

    const jobId = randomUUID();
    const queueData: ExportClipJobData = {
      jobId,
      clipId,
      videoId: existing.videoId,
      projectId: existing.projectId,
      userId: user.id,
    };
    const created = await prisma.$transaction(async (transaction) => {
      const claimed = await transaction.clip.updateMany({
        where: {
          id: clipId,
          revision: existing.revision,
          status: { notIn: [ClipStatus.QUEUED, ClipStatus.RENDERING] },
        },
        data: {
          status: ClipStatus.QUEUED,
          revision: { increment: 1 },
          failureCode: null,
          failureMessage: null,
        },
      });
      if (claimed.count !== 1) {
        throw new AppError("CONFLICT", "Clip export is already in progress", 409);
      }
      const job = await transaction.processingJob.create({
        data: {
          id: jobId,
          projectId: existing.projectId,
          videoId: existing.videoId,
          type: ProcessingJobType.CLIP_RENDER,
          status: ProcessingJobStatus.QUEUED,
          stage: ProcessingStage.QUEUED,
          progress: 0,
          queueJobId: jobId,
          payload: queueData,
        },
      });
      const clip = await transaction.clip.update({
        where: { id: clipId },
        data: { processingJobId: job.id },
      });
      return { clip, job };
    });

    try {
      await enqueueExportClip(queueData);
    } catch (error) {
      request.log.error({ err: error, jobId, clipId }, "Failed to publish clip export job");
      const message = error instanceof Error ? error.message : "Queue unavailable";
      await prisma.$transaction([
        prisma.processingJob.update({
          where: { id: jobId },
          data: {
            status: ProcessingJobStatus.FAILED,
            errorCode: "QUEUE_PUBLISH_FAILED",
            errorMessage: message.slice(0, 2_000),
            finishedAt: new Date(),
          },
        }),
        prisma.clip.update({
          where: { id: clipId },
          data: {
            status: ClipStatus.SUGGESTED,
            failureCode: "QUEUE_PUBLISH_FAILED",
            failureMessage: "The export could not be queued. Please try again.",
          },
        }),
      ]);
      throw new AppError("QUEUE_ERROR", "Processing queue is temporarily unavailable", 503);
    }
    return reply.code(202).send({
      clip: presentClip(created.clip),
      job: presentJob(created.job),
      idempotent: false,
    });
  });

  fastify.get("/clips/:clipId/download-url", async (request) => {
    const env = getEnv();
    const user = requireCurrentUser(request);
    const { clipId } = parseWith(clipParamsSchema, request.params);
    const query = parseWith(signedUrlQuerySchema, request.query);
    const clip = await findOwnedClip(user.id, clipId);
    if (clip.status !== ClipStatus.READY || !clip.outputStorageKey) {
      throw new AppError("INVALID_VIDEO_STATE", "Rendered clip is not ready", 409);
    }
    const signed = await storage.createPresignedDownload({
      key: clip.outputStorageKey,
      expiresInSeconds: Math.min(
        query.expiresIn ?? env.DOWNLOAD_URL_TTL_SECONDS,
        env.DOWNLOAD_URL_TTL_SECONDS,
      ),
      downloadFilename: `${clip.title ?? `clip-${clip.ordinal}`}.mp4`,
      disposition: "attachment",
    });
    return { url: signed.url, expiresAt: signed.expiresAt };
  });
};
