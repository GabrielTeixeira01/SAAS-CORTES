import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { ZipArchive } from "archiver";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import {
  ClipStatus,
  CropMode,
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
  CAPTION_PRESET_STYLES,
  clipParamsSchema,
  entityIdSchema,
  paginationQuerySchema,
  projectParamsSchema,
  signedUrlQuerySchema,
  splitClipSchema,
  type BackgroundMusic,
  type CaptionSelection,
  type ExportClipJobData,
  type VideoEffects,
  type Reframe,
} from "@clipforge/shared";
import { storage } from "@clipforge/storage";
import { getEnv } from "../config/env.js";
import { parseWith, requireCurrentUser, requireVerifiedUser } from "../lib/http.js";
import { assertBackgroundMusicAvailable } from "../lib/music.js";
import { findOwnedClip, findOwnedProject } from "../lib/ownership.js";
import { presentClip, presentJob } from "../lib/presenters.js";

const clipsQuerySchema = paginationQuerySchema.extend({
  videoId: entityIdSchema.optional(),
  status: z.nativeEnum(ClipStatus).optional(),
});

const transcriptPreviewSchema = z.object({
  words: z.array(z.object({
    word: z.string(),
    start: z.number().finite().nonnegative(),
    end: z.number().finite().nonnegative(),
  })),
});

function mergedRenderSettings(
  current: Prisma.JsonValue,
  outlineWidth: number | undefined,
  backgroundMusic: BackgroundMusic | null | undefined,
  captions: CaptionSelection | undefined,
  effects: VideoEffects | undefined,
  reframe: Reframe | undefined,
): Prisma.InputJsonValue | typeof Prisma.JsonNull | undefined {
  if (
    outlineWidth === undefined &&
    backgroundMusic === undefined &&
    captions === undefined &&
    effects === undefined &&
    reframe === undefined
  ) return undefined;
  const base =
    current && typeof current === "object" && !Array.isArray(current)
      ? (current as Prisma.JsonObject)
      : {};
  return {
    ...base,
    ...(outlineWidth === undefined ? {} : { outlineWidth }),
    ...(backgroundMusic === undefined ? {} : { backgroundMusic }),
    ...(captions === undefined
      ? {}
      : { captionsEnabled: captions.enabled, captionPresetId: captions.presetId }),
    ...(effects === undefined ? {} : { effects }),
    ...(reframe === undefined ? {} : { reframe }),
  };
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
        video: { status: { notIn: ["FAILED", "CANCELED"] } },
        ...(query.videoId ? { videoId: query.videoId } : {}),
        ...(query.status ? { status: query.status } : { status: { notIn: [ClipStatus.CANCELED, ClipStatus.FAILED] } }),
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

  fastify.get("/projects/:projectId/clips/download-all", async (request, reply) => {
    const user = requireCurrentUser(request);
    const { projectId } = parseWith(projectParamsSchema, request.params);
    const project = await findOwnedProject(user.id, projectId);
    const clips = await prisma.clip.findMany({
      where: { projectId, status: ClipStatus.READY, outputStorageKey: { not: null } },
      orderBy: [{ ordinal: "asc" }, { id: "asc" }],
    });
    if (clips.length === 0) {
      throw new AppError("INVALID_VIDEO_STATE", "Nenhum clipe pronto para download", 409);
    }
    request.log.info(
      { event: "clip_download", kind: "project_zip", userId: user.id, projectId, clipCount: clips.length },
      "project clips download requested",
    );

    const entries = await Promise.all(clips.map(async (clip, index) => {
      const object = await storage.getObject(clip.outputStorageKey!);
      if (!object.Body) {
        throw new AppError("STORAGE_ERROR", "Um clipe não pôde ser carregado", 502);
      }
      const title = (clip.title ?? `clipe-${clip.ordinal}`)
        .normalize("NFKD")
        .replace(/[^\p{L}\p{N}._ -]+/gu, "_")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 120) || `clipe-${clip.ordinal}`;
      return {
        body: object.Body as unknown as Readable,
        filename: `${String(index + 1).padStart(2, "0")}-${title}.mp4`,
      };
    }));

    const archive = new ZipArchive({ zlib: { level: 0 } });
    archive.on("warning", (error) => {
      request.log.warn({ err: error, projectId }, "ZIP warning");
    });
    archive.on("error", (error) => reply.raw.destroy(error));
    for (const entry of entries) {
      archive.append(entry.body, { name: entry.filename, store: true });
    }
    const projectName = project.name.replace(/[\r\n"\\/]/g, "_").slice(0, 100) || "projeto";
    reply.header("content-type", "application/zip");
    reply.header(
      "content-disposition",
      `attachment; filename="clipforge-clipes.zip"; filename*=UTF-8''${encodeURIComponent(`${projectName}-clipes.zip`)}`,
    );
    reply.header("cache-control", "private, no-store");
    void archive.finalize().catch((error) => archive.destroy(error));
    return reply.send(archive);
  });
  fastify.get("/clips/:clipId", async (request) => {
    const user = requireCurrentUser(request);
    const { clipId } = parseWith(clipParamsSchema, request.params);
    const clip = await findOwnedClip(user.id, clipId);
    return { clip: presentClip(clip) };
  });

  fastify.get("/clips/:clipId/caption-words", async (request) => {
    const user = requireCurrentUser(request);
    const { clipId } = parseWith(clipParamsSchema, request.params);
    const clip = await findOwnedClip(user.id, clipId);
    const transcript = transcriptPreviewSchema.safeParse(clip.video.transcriptJson);
    if (!transcript.success) return { words: [] };
    return {
      words: transcript.data.words
        .filter((word) => word.word.trim().length > 0 && word.end > word.start)
        .map((word) => ({
          text: word.word.replace(/\s+/g, " ").trim(),
          startMs: Math.round(word.start * 1_000),
          endMs: Math.round(word.end * 1_000),
        })),
    };
  });

  fastify.patch("/clips/:clipId", async (request) => {
    const user = requireCurrentUser(request);
    const { clipId } = parseWith(clipParamsSchema, request.params);
    const input = parseWith(adjustClipSchema, request.body);
    const clip = await findOwnedClip(user.id, clipId);
    await assertBackgroundMusicAvailable({
      music: input.backgroundMusic,
      userId: user.id,
      projectId: clip.projectId,
    });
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

    const presetStyle = input.captions
      ? CAPTION_PRESET_STYLES[input.captions.presetId]
      : undefined;
    const style = input.subtitleStyle ?? presetStyle;
    const renderChanged =
      input.startSeconds !== undefined ||
      input.endSeconds !== undefined ||
      style !== undefined ||
      input.backgroundMusic !== undefined ||
      input.captions !== undefined ||
      input.effects !== undefined ||
      input.reframe !== undefined;
    const renderSettings = mergedRenderSettings(
      clip.renderSettings,
      style?.outlineWidth,
      input.backgroundMusic,
      input.captions,
      input.effects,
      input.reframe,
    );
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
        ...(input.reframe === undefined
          ? {}
          : { cropMode: input.reframe.mode === "AUTO" ? CropMode.SMART_SPEAKER : CropMode.CENTER }),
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

  fastify.post("/clips/:clipId/split", async (request) => {
    const user = requireCurrentUser(request);
    const { clipId } = parseWith(clipParamsSchema, request.params);
    const input = parseWith(splitClipSchema, request.body);
    const clip = await findOwnedClip(user.id, clipId);
    if (clip.status === ClipStatus.QUEUED || clip.status === ClipStatus.RENDERING) {
      throw new AppError("CONFLICT", "A clip being rendered cannot be split", 409);
    }

    const splitMs = Math.round(input.positionSeconds * 1_000);
    if (splitMs - clip.startMs < 5_000 || clip.endMs - splitMs < 5_000) {
      throw new AppError(
        "VALIDATION_ERROR",
        "Each part of a split clip must be at least 5 seconds",
        400,
      );
    }
    const baseTitle = (clip.title ?? `Clipe ${clip.ordinal}`)
      .replace(/\s+\(parte \d+\)$/i, "");

    const result = await prisma.$transaction(async (transaction) => {
      const claimed = await transaction.clip.updateMany({
        where: {
          id: clipId,
          revision: clip.revision,
          status: { notIn: [ClipStatus.QUEUED, ClipStatus.RENDERING] },
        },
        data: {
          title: `${baseTitle} (parte 1)`,
          endMs: splitMs,
          durationMs: splitMs - clip.startMs,
          status: ClipStatus.SUGGESTED,
          revision: { increment: 1 },
          processingJobId: null,
          outputStorageKey: null,
          subtitleStorageKey: null,
          thumbnailStorageKey: null,
          outputSizeBytes: null,
          renderedAt: null,
          failureCode: null,
          failureMessage: null,
        },
      });
      if (claimed.count !== 1) {
        throw new AppError("CONFLICT", "The clip changed while it was being split", 409);
      }

      const highestOrdinal = await transaction.clip.aggregate({
        where: { videoId: clip.videoId },
        _max: { ordinal: true },
      });
      const right = await transaction.clip.create({
        data: {
          projectId: clip.projectId,
          videoId: clip.videoId,
          ordinal: (highestOrdinal._max.ordinal ?? clip.ordinal) + 1,
          title: `${baseTitle} (parte 2)`,
          hook: clip.hook,
          startMs: splitMs,
          endMs: clip.endMs,
          durationMs: clip.endMs - splitMs,
          viralScore: clip.viralScore,
          justification: clip.justification,
          status: ClipStatus.SUGGESTED,
          cropMode: clip.cropMode,
          ...(clip.cropTrack === null
            ? {}
            : { cropTrack: clip.cropTrack as Prisma.InputJsonValue }),
          outputWidth: clip.outputWidth,
          outputHeight: clip.outputHeight,
          captionFontFamily: clip.captionFontFamily,
          captionFontSize: clip.captionFontSize,
          captionPrimaryColor: clip.captionPrimaryColor,
          captionHighlightColor: clip.captionHighlightColor,
          captionOutlineColor: clip.captionOutlineColor,
          captionPosition: clip.captionPosition,
          ...(clip.renderSettings === null
            ? {}
            : { renderSettings: clip.renderSettings as Prisma.InputJsonValue }),
        },
      });
      const left = await transaction.clip.findUniqueOrThrow({ where: { id: clipId } });
      return { left, right };
    });

    return {
      left: presentClip(result.left),
      right: presentClip(result.right),
    };
  });

  fastify.post("/clips/:clipId/export", async (request, reply) => {
    const user = requireVerifiedUser(request);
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

  fastify.get("/clips/:clipId/download-url", async (request, reply) => {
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
    request.log.info(
      { event: "clip_download", kind: "single", userId: user.id, projectId: clip.projectId, clipId },
      "clip download requested",
    );
    reply.header("cache-control", "private, no-store");
    return { url: signed.url, expiresAt: signed.expiresAt };
  });

  fastify.get("/clips/:clipId/preview-url", async (request, reply) => {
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
      disposition: "inline",
    });
    reply.header("cache-control", "private, no-store");
    return { url: signed.url, expiresAt: signed.expiresAt };
  });

  fastify.get("/clips/:clipId/share-file", async (request, reply) => {
    const user = requireCurrentUser(request);
    const { clipId } = parseWith(clipParamsSchema, request.params);
    const clip = await findOwnedClip(user.id, clipId);
    if (clip.status !== ClipStatus.READY || !clip.outputStorageKey) {
      throw new AppError("INVALID_VIDEO_STATE", "Rendered clip is not ready", 409);
    }
    request.log.info(
      { event: "clip_download", kind: "share", userId: user.id, projectId: clip.projectId, clipId },
      "clip share file requested",
    );

    const result = await storage.getObject(clip.outputStorageKey);
    if (!result.Body) {
      throw new AppError("STORAGE_ERROR", "Rendered clip could not be loaded", 502);
    }

    const fallbackFilename = `clip-${clip.ordinal}.mp4`;
    const filename = `${clip.title ?? `clip-${clip.ordinal}`}.mp4`
      .replace(/[\r\n"\\/]/g, "_")
      .slice(0, 180) || fallbackFilename;
    const asciiFilename = filename.replace(/[^\x20-\x7E]/g, "_");

    reply.header("content-type", result.ContentType ?? "video/mp4");
    reply.header(
      "content-disposition",
      `inline; filename="${asciiFilename}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    );
    reply.header("cache-control", "private, no-store");
    if (result.ContentLength !== undefined) reply.header("content-length", result.ContentLength);

    return reply.send(result.Body as Readable);
  });
};
