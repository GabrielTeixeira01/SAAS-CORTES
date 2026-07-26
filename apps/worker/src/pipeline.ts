import { createReadStream } from "node:fs";
import {
  mkdir,
  mkdtemp,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import type { Job } from "bullmq";
import {
  prisma,
  type Clip,
  type Prisma,
  type ProcessingJob,
  type Video,
} from "@clipforge/database";
import type {
  ExportClipJobData,
  ExportClipJobResult,
  ProcessVideoJobData,
  ProcessVideoJobResult,
  VideoJobNameType,
  VideoQueueJobData,
} from "@clipforge/queue";
import { buildClipKey, buildOriginalKey, storage } from "@clipforge/storage";
import {
  generateKaraokeAss,
  normalizeWhisperResponse,
  wordsForClip,
  type TimedTranscript,
  VideoTools,
} from "@clipforge/video";
import { AiServices } from "./ai.js";
import type { WorkerEnv } from "./env.js";
import { normalizePipelineError, PipelineError } from "./errors.js";
import {
  assertNotCanceled,
  JobProgressReporter,
  toJsonValue,
} from "./job-state.js";
import { downloadSource, type SourceDescriptor } from "./source.js";
import {
  assertUsageAvailable,
  consumeUsageReservation,
  reserveUsage,
} from "./usage.js";

type VideoQueueJob = Job<VideoQueueJobData, unknown, VideoJobNameType>;

interface PipelineDependencies {
  env: WorkerEnv;
  videoTools: VideoTools;
  ai: AiServices;
}

interface JobEntities {
  processingJob: ProcessingJob;
  video: Video;
}

interface RenderClipContext {
  clip: Clip;
  video: Video;
  sourcePath: string;
  transcript: TimedTranscript;
  workingDirectory: string;
  reporter: JobProgressReporter;
  queueJob: VideoQueueJob;
  userId: string;
  index: number;
  total: number;
  force: boolean;
}

function milliseconds(seconds: number): number {
  return Math.round(seconds * 1_000);
}

function subtitleKeyFor(clipKey: string): string {
  return /\.mp4$/i.test(clipKey) ? clipKey.replace(/\.mp4$/i, ".ass") : `${clipKey}.ass`;
}

function renderSettingsObject(value: Prisma.JsonValue): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? { ...value }
    : {};
}

async function createWorkingDirectory(env: WorkerEnv): Promise<string> {
  await mkdir(env.tempDirectory, { recursive: true });
  return await mkdtemp(path.join(env.tempDirectory, "clipforge-"));
}

async function removeWorkingDirectory(directory: string, env: WorkerEnv): Promise<void> {
  const relative = path.relative(env.tempDirectory, directory);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Refusing to clean an unsafe worker path: ${directory}`);
  }
  await rm(directory, { recursive: true, force: true, maxRetries: 3 });
}

async function findEntities(data: {
  jobId: string;
  videoId: string;
  projectId: string;
  userId: string;
}): Promise<JobEntities> {
  const [processingJob, video] = await Promise.all([
    prisma.processingJob.findFirst({
      where: { id: data.jobId, videoId: data.videoId, projectId: data.projectId },
    }),
    prisma.video.findFirst({
      where: {
        id: data.videoId,
        projectId: data.projectId,
        project: { userId: data.userId },
      },
    }),
  ]);
  if (!processingJob) {
    throw new PipelineError("JOB_NOT_FOUND", `Processing job ${data.jobId} was not found`);
  }
  if (!video) throw new PipelineError("VIDEO_NOT_FOUND", `Video ${data.videoId} was not found`);
  return { processingJob, video };
}

async function assertWorkerStorageCapacity(input: {
  userId: string;
  additionalBytes: number;
  maximumBytes: number;
  replacingBytes?: bigint | null;
}): Promise<void> {
  const [videos, clips] = await Promise.all([
    prisma.video.aggregate({
      where: { project: { userId: input.userId }, status: { not: "UPLOADING" } },
      _sum: { sourceSizeBytes: true },
    }),
    prisma.clip.aggregate({
      where: { project: { userId: input.userId } },
      _sum: { outputSizeBytes: true },
    }),
  ]);
  const recordedBytes =
    (videos._sum.sourceSizeBytes ?? 0n) + (clips._sum.outputSizeBytes ?? 0n);
  const effectiveBytes = recordedBytes - (input.replacingBytes ?? 0n);
  if (effectiveBytes + BigInt(input.additionalBytes) > BigInt(input.maximumBytes)) {
    throw new PipelineError(
      "STORAGE_LIMIT_EXCEEDED",
      "This output would exceed the account storage allowance",
    );
  }
}

async function activateJob(queueJob: VideoQueueJob, data: VideoQueueJobData): Promise<JobEntities> {
  const entities = await findEntities(data);
  if (entities.processingJob.status === "CANCELED") {
    throw new PipelineError("PROCESSING_CANCELED", "Processing was canceled");
  }
  if (entities.processingJob.status === "COMPLETED") return entities;
  if (entities.processingJob.status === "FAILED") {
    throw new PipelineError("JOB_ALREADY_FAILED", "Processing job is already in a terminal state");
  }
  const activated = await prisma.processingJob.updateMany({
    where: {
      id: data.jobId,
      status: { in: ["QUEUED", "RETRYING", "ACTIVE"] },
    },
    data: {
      status: "ACTIVE",
      progress: Math.max(1, entities.processingJob.progress),
      progressDetail: "Worker iniciou o processamento",
      queueJobId: queueJob.id ?? data.jobId,
      attempt: queueJob.attemptsMade + 1,
      startedAt: entities.processingJob.startedAt ?? new Date(),
      heartbeatAt: new Date(),
      errorCode: null,
      errorMessage: null,
      errorStack: null,
    },
  });
  if (activated.count !== 1) throw new PipelineError("JOB_CLAIM_FAILED", "Processing job could not be claimed", true);
  return entities;
}

function storedTranscript(video: Video): TimedTranscript | null {
  if (!video.transcriptJson) return null;
  try {
    const transcript = normalizeWhisperResponse(video.transcriptJson);
    return transcript.words.length > 0 ? transcript : null;
  } catch {
    return null;
  }
}

async function persistDownloadedUrlSource(input: {
  data: ProcessVideoJobData | ExportClipJobData;
  video: Video;
  localPath: string;
  contentType: string;
  filename: string;
  maximumStoredBytes: number;
}): Promise<string> {
  const key = buildOriginalKey({
    userId: input.data.userId,
    projectId: input.data.projectId,
    videoId: input.data.videoId,
    filename: input.filename,
  });
  const file = await stat(input.localPath);
  await assertWorkerStorageCapacity({
    userId: input.data.userId,
    additionalBytes: file.size,
    maximumBytes: input.maximumStoredBytes,
  });
  await storage.putObject({
    key,
    body: createReadStream(input.localPath),
    contentType: input.contentType.startsWith("video/") ? input.contentType : "video/mp4",
  });
  await prisma.video.update({
    where: { id: input.video.id },
    data: {
      sourceStorageKey: key,
      sourceMimeType: input.contentType.startsWith("video/") ? input.contentType : "video/mp4",
      sourceSizeBytes: BigInt(file.size),
      uploadedAt: input.video.uploadedAt ?? new Date(),
    },
  });
  return key;
}

async function getOrCreateTranscript(input: {
  video: Video;
  sourcePath: string;
  workingDirectory: string;
  reporter: JobProgressReporter;
  dependencies: PipelineDependencies;
  onBillableWorkDetected: () => Promise<void>;
}): Promise<TimedTranscript> {
  const existing = storedTranscript(input.video);
  if (existing) {
    // A persisted transcript proves that transcription completed in this or a
    // previous attempt. Usage accounting remains idempotent in usage.ts.
    await input.onBillableWorkDetected();
    await input.reporter.report(
      {
        percent: 49,
        databaseStage: "TRANSCRIBING",
        queueStage: "TRANSCRIBING",
        message: "Transcrição existente reutilizada",
      },
      true,
    );
    return existing;
  }

  await input.reporter.report(
    {
      percent: 16,
      databaseStage: "TRANSCRIBING",
      queueStage: "EXTRACTING_AUDIO",
      message: "Extraindo áudio em blocos",
    },
    true,
  );
  const chunks = await input.dependencies.videoTools.extractAudioChunks({
    inputPath: input.sourcePath,
    outputDirectory: path.join(input.workingDirectory, "audio"),
    chunkSeconds: input.dependencies.env.AUDIO_CHUNK_SECONDS,
  });
  const transcript = await input.dependencies.ai.transcribe(
    chunks,
    async (completed, total) => {
      // Account for processed media as soon as one local chunk completes. This
      // preserves the product's existing usage contract across retries.
      if (completed === 1) await input.onBillableWorkDetected();
      await input.reporter.report({
        percent: 20 + (completed / total) * 29,
        databaseStage: "TRANSCRIBING",
        queueStage: "TRANSCRIBING",
        message: `Transcrevendo áudio (${completed}/${total})`,
      });
    },
    async (progress) => {
      const ratio = "ratio" in progress ? progress.ratio : undefined;
      await input.reporter.report({
        percent: ratio === undefined ? (progress.phase === "loading-model" ? 18 : 20) : 20 + ratio * 29,
        databaseStage: "TRANSCRIBING",
        queueStage: "TRANSCRIBING",
        message:
          progress.phase === "loading-model"
            ? "Carregando modelo de transcrição local"
            : ratio === undefined
              ? "Transcrevendo áudio localmente"
              : `Transcrevendo áudio localmente (${Math.round(ratio * 100)}%)`,
      });
    },
  );

  await prisma.video.update({
    where: { id: input.video.id },
    data: {
      transcriptText: transcript.text,
      transcriptJson: toJsonValue(transcript),
      ...(transcript.language ? { audioLanguage: transcript.language.slice(0, 16) } : {}),
      wordCount: transcript.words.length,
    },
  });
  return transcript;
}

async function prepareClips(input: {
  data: ProcessVideoJobData;
  video: Video;
  transcript: TimedTranscript;
  durationSeconds: number;
  reporter: JobProgressReporter;
  dependencies: PipelineDependencies;
}): Promise<Clip[]> {
  const existing = await prisma.clip.findMany({
    where: { processingJobId: input.data.jobId },
    orderBy: { ordinal: "asc" },
  });
  if (existing.length === input.data.requestedClipCount) {
    await input.reporter.report(
      {
        percent: 58,
        databaseStage: "PREPARING_CLIPS",
        queueStage: "PREPARING_CLIPS",
        message: "Sugestões existentes reutilizadas",
      },
      true,
    );
    return existing;
  }

  await input.reporter.report(
    {
      percent: 51,
      databaseStage: "ANALYZING_TRANSCRIPT",
      queueStage: "ANALYZING",
      message: "A IA está selecionando os melhores momentos",
    },
    true,
  );
  const moments = await input.dependencies.ai.selectViralMoments({
    transcript: input.transcript,
    durationSeconds: input.durationSeconds,
    count: input.data.requestedClipCount,
  });

  await input.reporter.report(
    {
      percent: 57,
      databaseStage: "PREPARING_CLIPS",
      queueStage: "PREPARING_CLIPS",
      message: "Persistindo sugestões de clipes",
    },
    true,
  );
  return await prisma.$transaction(
    moments.map((moment, index) => {
      const trimStart = input.data.trimStartSeconds ?? 0;
      const trimEnd = Math.min(input.data.trimEndSeconds ?? input.durationSeconds, input.durationSeconds);
      const startSeconds = Math.min(Math.max(trimStart, moment.startTimestamp), trimEnd - 10);
      const endSeconds = Math.max(startSeconds + 10, Math.min(trimEnd, moment.endTimestamp));
      const startMs = milliseconds(startSeconds);
      const endMs = milliseconds(endSeconds);
      const outputWidth = input.data.outputWidth ?? input.dependencies.env.OUTPUT_WIDTH;
      const outputHeight = input.data.outputHeight ?? input.dependencies.env.OUTPUT_HEIGHT;
      return prisma.clip.upsert({
        where: {
          processingJobId_ordinal: {
            processingJobId: input.data.jobId,
            ordinal: index + 1,
          },
        },
        create: {
          projectId: input.data.projectId,
          videoId: input.data.videoId,
          processingJobId: input.data.jobId,
          ordinal: index + 1,
          ...(moment.title ? { title: moment.title } : {}),
          ...(moment.hook ? { hook: moment.hook } : {}),
          startMs,
          endMs,
          durationMs: endMs - startMs,
          viralScore: moment.score,
          justification: moment.justification,
          status: "QUEUED",
          cropMode: "CENTER",
          captionPosition: "BOTTOM",
          outputWidth,
          outputHeight,
        },
        update: {
          ...(moment.title ? { title: moment.title } : {}),
          ...(moment.hook ? { hook: moment.hook } : {}),
          startMs,
          endMs,
          durationMs: endMs - startMs,
          viralScore: moment.score,
          justification: moment.justification,
          status: "QUEUED",
          cropMode: "CENTER",
          captionPosition: "BOTTOM",
          outputStorageKey: null,
          subtitleStorageKey: null,
          outputSizeBytes: null,
          failureCode: null,
          failureMessage: null,
          outputWidth,
          outputHeight,
        },
      });
    }),
  );
}

export class VideoPipeline {
  constructor(private readonly dependencies: PipelineDependencies) {}

  private async renderAndUploadClip(context: RenderClipContext): Promise<Clip> {
    const { clip } = context;
    if (!context.force && clip.status === "READY" && clip.outputStorageKey) {
      const existing = await storage.headObject(clip.outputStorageKey);
      if (existing.exists) return clip;
    }

    const clipNumber = context.index + 1;
    const progressBase = 60 + (context.index / context.total) * 35;
    const progressEnd = 60 + (clipNumber / context.total) * 35;
    await assertNotCanceled(context.reporter.processingJobId);
    await context.reporter.report(
      {
        percent: progressBase,
        databaseStage: "RENDERING_CLIPS",
        queueStage: "GENERATING_SUBTITLES",
        message: `Gerando legendas do clipe ${clipNumber}/${context.total}`,
        currentClip: clipNumber,
        totalClips: context.total,
      },
      true,
    );

    try {
      const startSeconds = clip.startMs / 1_000;
      const endSeconds = clip.endMs / 1_000;
      const words = wordsForClip(context.transcript.words, startSeconds, endSeconds);
      if (words.length === 0) {
        throw new PipelineError(
          "CLIP_WITHOUT_CAPTIONS",
          `No timestamped words overlap clip ${clip.id}`,
        );
      }

      const subtitlePath = path.join(
        context.workingDirectory,
        `clip-${clip.id}-r${clip.revision}.ass`,
      );
      const outputPath = path.join(
        context.workingDirectory,
        `clip-${clip.id}-r${clip.revision}.mp4`,
      );
      const currentRenderSettings = renderSettingsObject(clip.renderSettings);
      const outlineWidth =
        typeof currentRenderSettings.outlineWidth === "number"
          ? currentRenderSettings.outlineWidth
          : undefined;
      const ass = generateKaraokeAss(words, {
        width: clip.outputWidth,
        height: clip.outputHeight,
        title: clip.title ?? `Clip ${clip.ordinal}`,
        fontFamily: clip.captionFontFamily,
        fontSize: clip.captionFontSize,
        primaryColor: clip.captionPrimaryColor,
        highlightColor: clip.captionHighlightColor,
        outlineColor: clip.captionOutlineColor,
        position: clip.captionPosition,
        ...(outlineWidth === undefined ? {} : { outline: outlineWidth }),
      });
      await writeFile(subtitlePath, ass, "utf8");
      const claimed = await prisma.clip.updateMany({
        where: {
          id: clip.id,
          revision: clip.revision,
          processingJobId: context.reporter.processingJobId,
          status: { in: ["SUGGESTED", "QUEUED"] },
        },
        data: {
          status: "RENDERING",
          failureCode: null,
          failureMessage: null,
        },
      });
      if (claimed.count !== 1) {
        throw new PipelineError(
          "STALE_CLIP_REVISION",
          `Clip ${clip.id} changed before rendering started`,
        );
      }

      await context.reporter.report({
        percent: progressBase + (progressEnd - progressBase) * 0.1,
        databaseStage: "RENDERING_CLIPS",
        queueStage: "RENDERING",
        message: `Renderizando clipe ${clipNumber}/${context.total}`,
        currentClip: clipNumber,
        totalClips: context.total,
      });
      let lastReportedRatio = -1;
      let renderProgressWrites = Promise.resolve();
      await this.dependencies.videoTools.renderVerticalClip({
        inputPath: context.sourcePath,
        outputPath,
        subtitlePath,
        startSeconds,
        endSeconds,
        width: clip.outputWidth,
        height: clip.outputHeight,
        crf: this.dependencies.env.OUTPUT_CRF,
        preset: this.dependencies.env.OUTPUT_PRESET,
        onProgress: (ratio) => {
          if (ratio < 1 && ratio - lastReportedRatio < 0.02) return;
          lastReportedRatio = ratio;
          const renderPercent =
            progressBase + (progressEnd - progressBase) * (0.1 + ratio * 0.65);
          renderProgressWrites = renderProgressWrites
            .then(() =>
              context.reporter.report({
                percent: renderPercent,
                databaseStage: "RENDERING_CLIPS",
                queueStage: "RENDERING",
                message: `Renderizando clipe ${clipNumber}/${context.total}`,
                currentClip: clipNumber,
                totalClips: context.total,
              }),
            )
            .catch(() => undefined);
        },
      });
      await renderProgressWrites;

      await context.reporter.report({
        percent: progressBase + (progressEnd - progressBase) * 0.8,
        databaseStage: "RENDERING_CLIPS",
        queueStage: "UPLOADING",
        message: `Enviando clipe ${clipNumber}/${context.total} ao storage`,
        currentClip: clipNumber,
        totalClips: context.total,
      });
      const outputKey = buildClipKey({
        userId: context.userId,
        projectId: clip.projectId,
        videoId: clip.videoId,
        clipId: clip.id,
        revision: clip.revision,
      });
      const subtitleKey = subtitleKeyFor(outputKey);
      const outputFile = await stat(outputPath);
      await assertWorkerStorageCapacity({
        userId: context.userId,
        additionalBytes: outputFile.size,
        maximumBytes: this.dependencies.env.MAX_STORED_BYTES_PER_USER,
        replacingBytes: clip.outputSizeBytes,
      });
      await storage.putObject({
        key: subtitleKey,
        body: createReadStream(subtitlePath),
        contentType: "text/x-ssa; charset=utf-8",
      });
      await storage.putObject({
        key: outputKey,
        body: createReadStream(outputPath),
        contentType: "video/mp4",
      });
      const finalized = await prisma.clip.updateMany({
        where: {
          id: clip.id,
          revision: clip.revision,
          processingJobId: context.reporter.processingJobId,
          status: "RENDERING",
        },
        data: {
          status: "READY",
          outputStorageKey: outputKey,
          subtitleStorageKey: subtitleKey,
          outputMimeType: "video/mp4",
          outputSizeBytes: BigInt(outputFile.size),
          renderedAt: new Date(),
          failureCode: null,
          failureMessage: null,
          renderSettings: toJsonValue({
            ...currentRenderSettings,
            cropMode: "CENTER",
            width: clip.outputWidth,
            height: clip.outputHeight,
            crf: this.dependencies.env.OUTPUT_CRF,
            preset: this.dependencies.env.OUTPUT_PRESET,
          }),
        },
      });
      if (finalized.count !== 1) {
        throw new PipelineError(
          "STALE_CLIP_REVISION",
          `Clip ${clip.id} changed before its render could be published`,
        );
      }
      const updated = await prisma.clip.findUnique({ where: { id: clip.id } });
      if (!updated) throw new PipelineError("CLIP_NOT_FOUND", `Clip ${clip.id} disappeared`);
      await context.reporter.report({
        percent: progressEnd,
        databaseStage: "RENDERING_CLIPS",
        queueStage: "UPLOADING",
        message: `Clipe ${clipNumber}/${context.total} concluído`,
        currentClip: clipNumber,
        totalClips: context.total,
      });
      return updated;
    } catch (error) {
      const failure = normalizePipelineError(error);
      if (failure.code !== "PROCESSING_CANCELED") {
        await prisma.clip
          .updateMany({
            where: {
              id: clip.id,
              revision: clip.revision,
              processingJobId: context.reporter.processingJobId,
            },
            data: {
              status: failure.retryable ? "QUEUED" : "FAILED",
              failureCode: failure.code.slice(0, 80),
              failureMessage: failure.message.slice(0, 4_000),
            },
          })
          .catch(() => undefined);
      }
      throw failure;
    }
  }

  async processVideo(
    queueJob: VideoQueueJob,
    data: ProcessVideoJobData,
  ): Promise<ProcessVideoJobResult> {
    const { processingJob, video } = await activateJob(queueJob, data);
    if (processingJob.status === "COMPLETED" && processingJob.result) {
      const result = processingJob.result as { videoId?: unknown; clipIds?: unknown };
      if (result.videoId === data.videoId && Array.isArray(result.clipIds)) {
        return { videoId: data.videoId, clipIds: result.clipIds.map(String) };
      }
    }

    const reporter = new JobProgressReporter(queueJob, data.jobId);
    const workingDirectory = await createWorkingDirectory(this.dependencies.env);
    try {
      await prisma.video.update({
        where: { id: video.id },
        data: {
          status: "PROCESSING",
          failureCode: null,
          failureMessage: null,
        },
      });
      await reporter.report(
        {
          percent: 2,
          databaseStage: "DOWNLOADING_SOURCE",
          queueStage: "DOWNLOADING",
          message: "Baixando vídeo de origem",
        },
        true,
      );
      await assertUsageAvailable({
        processingJobId: data.jobId,
        userId: data.userId,
        freeMonthlyMinutes: this.dependencies.env.FREE_MONTHLY_MINUTES,
      });
      const downloaded = await downloadSource({
        source: data.source as SourceDescriptor,
        existingStorageKey: video.sourceStorageKey,
        workingDirectory,
        env: this.dependencies.env,
      });

      await reporter.report(
        {
          percent: 10,
          databaseStage: "PROBING_VIDEO",
          queueStage: "DOWNLOADING",
          message: "Validando mídia com FFprobe",
        },
        true,
      );
      const probe = await this.dependencies.videoTools.probe(downloaded.path);
      if (!probe.hasVideo) throw new PipelineError("SOURCE_WITHOUT_VIDEO", "Source has no video stream");
      if (!probe.hasAudio) throw new PipelineError("SOURCE_WITHOUT_AUDIO", "Source has no audio stream");
      const minimumSourceSeconds = data.requestedClipCount * 30;
      if (probe.durationSeconds < minimumSourceSeconds) {
        throw new PipelineError(
          "SOURCE_TOO_SHORT",
          `Source must be at least ${minimumSourceSeconds} seconds to produce ${data.requestedClipCount} distinct clips`,
        );
      }
      if (probe.durationSeconds > this.dependencies.env.MAX_SOURCE_DURATION_SECONDS) {
        throw new PipelineError(
          "SOURCE_TOO_LONG",
          `Source exceeds ${this.dependencies.env.MAX_SOURCE_DURATION_SECONDS} seconds`,
        );
      }
      await reserveUsage({
        processingJobId: data.jobId,
        userId: data.userId,
        seconds: probe.durationSeconds,
        freeMonthlyMinutes: this.dependencies.env.FREE_MONTHLY_MINUTES,
      });

      if (downloaded.downloadedFromUrl) {
        await persistDownloadedUrlSource({
          data,
          video,
          localPath: downloaded.path,
          contentType: downloaded.contentType,
          filename: downloaded.suggestedFilename,
          maximumStoredBytes: this.dependencies.env.MAX_STORED_BYTES_PER_USER,
        });
      }
      await prisma.video.update({
        where: { id: video.id },
        data: {
          durationMs: milliseconds(probe.durationSeconds),
          width: probe.width,
          height: probe.height,
          frameRate: probe.frameRate,
        },
      });

      const transcript = await getOrCreateTranscript({
        video,
        sourcePath: downloaded.path,
        workingDirectory,
        reporter,
        dependencies: this.dependencies,
        onBillableWorkDetected: () => consumeUsageReservation(data.jobId),
      });
      const clips = await prepareClips({
        data,
        video,
        transcript,
        durationSeconds: probe.durationSeconds,
        reporter,
        dependencies: this.dependencies,
      });

      const completedClips: Clip[] = [];
      for (const [index, clip] of clips.entries()) {
        completedClips.push(
          await this.renderAndUploadClip({
            clip,
            video,
            sourcePath: downloaded.path,
            transcript,
            workingDirectory,
            reporter,
            queueJob,
            userId: data.userId,
            index,
            total: clips.length,
            force: false,
          }),
        );
      }

      await reporter.report(
        {
          percent: 97,
          databaseStage: "UPLOADING_OUTPUTS",
          queueStage: "UPLOADING",
          message: "Todos os clipes foram enviados",
        },
        true,
      );
      const result: ProcessVideoJobResult = {
        videoId: data.videoId,
        clipIds: completedClips.map((clip) => clip.id),
      };
      await reporter.report(
        {
          percent: 99,
          databaseStage: "FINALIZING",
          queueStage: "COMPLETED",
          message: "Finalizando projeto",
        },
        true,
      );
      await queueJob.updateProgress({
        percent: 100,
        stage: "COMPLETED",
        message: "Processamento concluído",
      });
      await prisma.$transaction([
        prisma.video.update({
          where: { id: data.videoId },
          data: { status: "COMPLETED", processedAt: new Date() },
        }),
        prisma.processingJob.update({
          where: { id: data.jobId },
          data: {
            status: "COMPLETED",
            stage: "COMPLETED",
            progress: 100,
            progressDetail: "Processamento concluído",
            heartbeatAt: new Date(),
            finishedAt: new Date(),
            result: toJsonValue(result),
          },
        }),
      ]);
      return result;
    } finally {
      await removeWorkingDirectory(workingDirectory, this.dependencies.env).catch(() => undefined);
    }
  }

  async exportClip(
    queueJob: VideoQueueJob,
    data: ExportClipJobData,
  ): Promise<ExportClipJobResult> {
    const { processingJob, video } = await activateJob(queueJob, data);
    if (processingJob.status === "COMPLETED" && processingJob.result) {
      const result = processingJob.result as {
        videoId?: unknown;
        clipId?: unknown;
        storageKey?: unknown;
      };
      if (
        result.videoId === data.videoId &&
        result.clipId === data.clipId &&
        typeof result.storageKey === "string"
      ) {
        return {
          videoId: data.videoId,
          clipId: data.clipId,
          storageKey: result.storageKey,
        };
      }
      throw new PipelineError("JOB_RESULT_MISSING", "Completed export has no valid result");
    }
    const clip = await prisma.clip.findFirst({
      where: {
        id: data.clipId,
        videoId: data.videoId,
        projectId: data.projectId,
        processingJobId: data.jobId,
      },
    });
    if (!clip) throw new PipelineError("CLIP_NOT_FOUND", `Clip ${data.clipId} was not found`);
    const transcript = storedTranscript(video);
    if (!transcript) {
      throw new PipelineError("TRANSCRIPT_NOT_FOUND", "Video has no word-level transcript");
    }

    const reporter = new JobProgressReporter(queueJob, data.jobId);
    const workingDirectory = await createWorkingDirectory(this.dependencies.env);
    try {
      await reporter.report(
        {
          percent: 5,
          databaseStage: "DOWNLOADING_SOURCE",
          queueStage: "DOWNLOADING",
          message: "Baixando vídeo para nova exportação",
        },
        true,
      );
      const source: SourceDescriptor = video.sourceStorageKey
        ? { kind: "UPLOAD", storageKey: video.sourceStorageKey }
        : video.sourceUrl
          ? { kind: "URL", url: video.sourceUrl }
          : (() => {
              throw new PipelineError("SOURCE_MISSING", "Video has no readable source");
            })();
      const downloaded = await downloadSource({
        source,
        existingStorageKey: video.sourceStorageKey,
        workingDirectory,
        env: this.dependencies.env,
      });
      const rendered = await this.renderAndUploadClip({
        clip,
        video,
        sourcePath: downloaded.path,
        transcript,
        workingDirectory,
        reporter,
        queueJob,
        userId: data.userId,
        index: 0,
        total: 1,
        force: true,
      });
      if (!rendered.outputStorageKey) {
        throw new PipelineError("OUTPUT_MISSING", "Rendered clip has no storage key");
      }

      const result: ExportClipJobResult = {
        videoId: data.videoId,
        clipId: data.clipId,
        storageKey: rendered.outputStorageKey,
      };
      await queueJob.updateProgress({
        percent: 100,
        stage: "COMPLETED",
        message: "Exportação concluída",
      });
      await prisma.processingJob.update({
        where: { id: data.jobId },
        data: {
          status: "COMPLETED",
          stage: "COMPLETED",
          progress: 100,
          progressDetail: "Exportação concluída",
          heartbeatAt: new Date(),
          finishedAt: new Date(),
          result: toJsonValue(result),
        },
      });
      return result;
    } finally {
      await removeWorkingDirectory(workingDirectory, this.dependencies.env).catch(() => undefined);
    }
  }
}
