import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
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
import {
  backgroundMusicSchema,
  CAPTION_PRESET_STYLES,
  captionPresetIdSchema,
  DEFAULT_VIDEO_EFFECTS,
  resolveProcessingWindow,
  videoEffectsSchema,
  reframeSchema,
  type BackgroundMusic,
  type ProcessingWindow,
} from "@clipforge/shared";
import { buildClipKey, buildOriginalKey, storage } from "@clipforge/storage";
import {
  assertOutputDimensions,
  generateKaraokeAss,
  normalizeWhisperResponse,
  wordsForClip,
  type TimedTranscript,
  type ViralMoment,
  VideoTools,
} from "@clipforge/video";
import { AiServices } from "./ai.js";
import { analysisFingerprint, readAnalysisCheckpoint } from "./services/analysis-checkpoint.js";
import { keepStrongAutomaticExtras, resolveTargetClipCount } from "./services/clip-count.js";
import { RenderPool } from "./resources.js";
import { PipelineTimings } from "./performance.js";
import { trackFaces } from "./services/reframe.js";
import type { WorkerEnv } from "./env.js";
import { normalizePipelineError, PipelineError } from "./errors.js";
import {
  assertNotCanceled,
  completeProcessingJobConditionally,
  JobExecutionGuard,
  JobProgressReporter,
  toJsonValue,
} from "./job-state.js";
import { downloadSource, type SourceDescriptor } from "./source.js";
import {
  assertCreditsAvailable,
  consumeCreditReservation,
  reserveCredits,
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
  execution: JobExecutionGuard;
}

function milliseconds(seconds: number): number {
  return Math.round(seconds * 1_000);
}

function subtitleKeyFor(clipKey: string): string {
  return /\.mp4$/i.test(clipKey)
    ? clipKey.replace(/\.mp4$/i, ".ass")
    : `${clipKey}.ass`;
}

function renderSettingsObject(
  value: Prisma.JsonValue,
): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? { ...value }
    : {};
}

function backgroundMusicFromSettings(
  settings: Record<string, unknown>,
): BackgroundMusic | null {
  const parsed = backgroundMusicSchema.safeParse(settings.backgroundMusic);
  return parsed.success ? parsed.data : null;
}

function videoEffectsFromSettings(settings: Record<string, unknown>) {
  const parsed = videoEffectsSchema.safeParse(settings.effects);
  return parsed.success ? parsed.data : DEFAULT_VIDEO_EFFECTS;
}

async function resolveBackgroundMusicPath(input: {
  music: BackgroundMusic;
  workingDirectory: string;
  videoTools: VideoTools;
}): Promise<string> {
  const extension =
    /\.(mp3|m4a|aac|wav|ogg)$/i.exec(input.music.filename)?.[0] ?? ".audio";
  const destination = path.join(
    input.workingDirectory,
    `uploaded-music${extension.toLowerCase()}`,
  );
  try {
    await stat(destination);
  } catch {
    const object = await storage.headObject(input.music.storageKey);
    if (!object.exists) {
      throw new PipelineError(
        "MUSIC_UPLOAD_NOT_FOUND",
        "The uploaded music file is missing",
      );
    }
    if (
      object.contentLength !== undefined &&
      object.contentLength > 25 * 1024 * 1024
    ) {
      throw new PipelineError(
        "MUSIC_UPLOAD_TOO_LARGE",
        "Music files are limited to 25 MB",
      );
    }
    const bytes = await storage.downloadObject(input.music.storageKey);
    if (bytes.byteLength > 25 * 1024 * 1024) {
      throw new PipelineError(
        "MUSIC_UPLOAD_TOO_LARGE",
        "Music files are limited to 25 MB",
      );
    }
    await writeFile(destination, bytes);
    const probe = await input.videoTools.probe(destination);
    if (!probe.hasAudio) {
      throw new PipelineError(
        "MUSIC_WITHOUT_AUDIO",
        "The selected music has no audio stream",
      );
    }
  }
  return destination;
}

async function createWorkingDirectory(env: WorkerEnv): Promise<string> {
  await mkdir(env.tempDirectory, { recursive: true });
  return await mkdtemp(path.join(env.tempDirectory, "clipforge-"));
}

async function removeWorkingDirectory(
  directory: string,
  env: WorkerEnv,
): Promise<void> {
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
      where: {
        id: data.jobId,
        videoId: data.videoId,
        projectId: data.projectId,
      },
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
    throw new PipelineError(
      "JOB_NOT_FOUND",
      `Processing job ${data.jobId} was not found`,
    );
  }
  if (!video)
    throw new PipelineError(
      "VIDEO_NOT_FOUND",
      `Video ${data.videoId} was not found`,
    );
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
      where: {
        project: { userId: input.userId },
        status: { not: "UPLOADING" },
      },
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
  if (
    effectiveBytes + BigInt(input.additionalBytes) >
    BigInt(input.maximumBytes)
  ) {
    throw new PipelineError(
      "STORAGE_LIMIT_EXCEEDED",
      "This output would exceed the account storage allowance",
    );
  }
}

async function activateJob(
  queueJob: VideoQueueJob,
  data: VideoQueueJobData,
): Promise<JobEntities> {
  const entities = await findEntities(data);
  if (
    entities.processingJob.status === "CANCELED" ||
    entities.processingJob.canceledAt
  ) {
    throw new PipelineError("PROCESSING_CANCELED", "Processing was canceled");
  }
  if (entities.processingJob.status === "COMPLETED") return entities;
  if (entities.processingJob.status === "FAILED") {
    throw new PipelineError(
      "JOB_ALREADY_FAILED",
      "Processing job is already in a terminal state",
    );
  }
  const activated = await prisma.processingJob.updateMany({
    where: {
      id: data.jobId,
      status: { in: ["QUEUED", "RETRYING", "ACTIVE"] },
      canceledAt: null,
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
  if (activated.count !== 1)
    throw new PipelineError(
      "JOB_CLAIM_FAILED",
      "Processing job could not be claimed",
      true,
    );
  return entities;
}

function storedTranscript(
  video: Video,
  window?: ProcessingWindow,
): TimedTranscript | null {
  if (!video.transcriptJson) return null;
  try {
    if (window) {
      const raw = video.transcriptJson;
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
      const savedWindow = (raw as Record<string, unknown>).processingWindow;
      if (
        !savedWindow ||
        typeof savedWindow !== "object" ||
        Array.isArray(savedWindow)
      )
        return null;
      const savedStart = (savedWindow as Record<string, unknown>).startSeconds;
      const savedEnd = (savedWindow as Record<string, unknown>).endSeconds;
      if (
        typeof savedStart !== "number" ||
        typeof savedEnd !== "number" ||
        Math.abs(savedStart - window.startSeconds) > 0.01 ||
        Math.abs(savedEnd - window.endSeconds) > 0.01
      )
        return null;
    }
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
    contentType: input.contentType.startsWith("video/")
      ? input.contentType
      : "video/mp4",
  });
  await prisma.video.update({
    where: { id: input.video.id },
    data: {
      sourceStorageKey: key,
      sourceMimeType: input.contentType.startsWith("video/")
        ? input.contentType
        : "video/mp4",
      sourceSizeBytes: BigInt(file.size),
      uploadedAt: input.video.uploadedAt ?? new Date(),
    },
  });
  return key;
}

async function getOrCreateTranscript(input: {
  video: Video;
  captionLanguage: ProcessVideoJobData["captionLanguage"];
  sourcePath: string;
  workingDirectory: string;
  reporter: JobProgressReporter;
  dependencies: PipelineDependencies;
  processingWindow: ProcessingWindow;
  execution: JobExecutionGuard;
}): Promise<TimedTranscript> {
  const existing = storedTranscript(input.video, input.processingWindow);
  const existingLanguage = existing?.language
    ?.trim()
    .toLowerCase()
    .replace("_", "-");
  if (existing && existingLanguage?.startsWith(input.captionLanguage)) {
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
    startSeconds: input.processingWindow.startSeconds,
    durationSeconds: input.processingWindow.durationSeconds,
    signal: input.execution.signal,
  });
  const transcript = await input.dependencies.ai.transcribe(
    chunks,
    input.captionLanguage,
    async (completed, total) => {
      await input.reporter.report({
        percent:
          20 + (completed / total) * (input.captionLanguage === "pt" ? 25 : 29),
        databaseStage: "TRANSCRIBING",
        queueStage: "TRANSCRIBING",
        message: `Transcrevendo áudio (${completed}/${total})`,
      });
    },
    async (progress) => {
      const ratio = "ratio" in progress ? progress.ratio : undefined;
      const translating = progress.phase === "translating";
      await input.reporter.report({
        percent: translating
          ? 45 + (ratio ?? 0) * 4
          : ratio === undefined
            ? progress.phase === "loading-model"
              ? 18
              : 20
            : 20 + ratio * (input.captionLanguage === "pt" ? 25 : 29),
        databaseStage: "TRANSCRIBING",
        queueStage: "TRANSCRIBING",
        message: translating
          ? `Traduzindo legendas para ${input.captionLanguage === "pt" ? "português" : "inglês"} (${Math.round((ratio ?? 0) * 100)}%)`
          : progress.phase === "loading-model"
            ? "Carregando modelo de transcrição local"
            : ratio === undefined
              ? "Transcrevendo áudio localmente"
              : `Transcrevendo áudio localmente (${Math.round(ratio * 100)}%)`,
      });
    },
    input.execution.signal,
  );

  await input.execution.checkpoint();
  await prisma.video.update({
    where: { id: input.video.id },
    data: {
      transcriptText: transcript.text,
      transcriptJson: toJsonValue({
        ...transcript,
        processingWindow: {
          startSeconds: input.processingWindow.startSeconds,
          endSeconds: input.processingWindow.endSeconds,
        },
      }),
      ...(transcript.language
        ? { audioLanguage: transcript.language.slice(0, 16) }
        : {}),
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
  automaticExtras: boolean;
  reporter: JobProgressReporter;
  dependencies: PipelineDependencies;
  execution: JobExecutionGuard;
}): Promise<Clip[]> {
  const existing = await prisma.clip.findMany({
    where: { processingJobId: input.data.jobId },
    orderBy: { ordinal: "asc" },
  });
  if (existing.length > 0) {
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
  const fingerprint = analysisFingerprint(input.transcript, input.durationSeconds, input.data.requestedClipCount);
  const savedJob = await prisma.processingJob.findUniqueOrThrow({ where: { id: input.data.jobId }, select: { result: true } });
  // Remote AI calls may spend provider tokens until their HTTP request is
  // aborted. Poll cancellation aggressively only during this paid stage.
  const restorePolling = input.execution.usePollingInterval(1_000);
  let moments: ViralMoment[];
  try {
    await input.execution.checkpoint();
    moments = await input.dependencies.ai.selectViralMoments({
      initialCandidates: readAnalysisCheckpoint(savedJob.result, fingerprint, input.durationSeconds),
      onCheckpoint: async (candidates) => {
        await input.execution.checkpoint();
        const saved = await prisma.processingJob.updateMany({
          where: { id: input.data.jobId, status: "ACTIVE", canceledAt: null, attempt: input.execution.expectedAttempt },
          data: { result: toJsonValue({ analysis: { fingerprint, candidates } }) },
        });
        if (saved.count !== 1) throw new PipelineError("JOB_CLAIM_FAILED", "Analysis checkpoint lost job ownership", true);
      },
      signal: input.execution.signal,
      transcript: input.transcript,
      durationSeconds: input.durationSeconds,
      count: input.data.requestedClipCount,
    });
    moments = keepStrongAutomaticExtras(moments, input.automaticExtras);
  } finally {
    restorePolling();
  }

  await input.reporter.report(
    {
      percent: 57,
      databaseStage: "PREPARING_CLIPS",
      queueStage: "PREPARING_CLIPS",
      message: "Persistindo sugestões de clipes",
    },
    true,
  );
  const prepared = await prisma.$transaction(async (transaction) => {
    const owned = await transaction.processingJob.updateMany({
      where: {
        id: input.data.jobId,
        status: "ACTIVE",
        canceledAt: null,
        attempt: input.execution.expectedAttempt,
      },
      data: { heartbeatAt: new Date() },
    });
    if (owned.count !== 1) return null;

    return await Promise.all(
      moments.map((moment, index) => {
        const trimStart = input.data.trimStartSeconds ?? 0;
        const trimEnd = Math.min(
          input.data.trimEndSeconds ?? input.durationSeconds,
          input.durationSeconds,
        );
        const startSeconds = Math.min(
          Math.max(trimStart, moment.startTimestamp),
          trimEnd - 10,
        );
        const endSeconds = Math.max(
          startSeconds + 10,
          Math.min(trimEnd, moment.endTimestamp),
        );
        const startMs = milliseconds(startSeconds);
        const endMs = milliseconds(endSeconds);
        const outputWidth =
          input.data.outputWidth ?? input.dependencies.env.OUTPUT_WIDTH;
        const outputHeight =
          input.data.outputHeight ?? input.dependencies.env.OUTPUT_HEIGHT;
        const captionSelection = input.data.captions ?? {
          enabled: true,
          presetId: "KARAOKE" as const,
        };
        const presetCaptionStyle =
          CAPTION_PRESET_STYLES[captionSelection.presetId];
        const captionStyle = {
          ...presetCaptionStyle,
          fontSize: input.data.captionFontSize ?? presetCaptionStyle.fontSize,
          position: input.data.captionPosition ?? presetCaptionStyle.position,
        };
        const initialRenderSettings = toJsonValue({
          reframe: { mode: "AUTO", x: 0.5, y: 0.5 },
          ...(input.data.backgroundMusic
            ? { backgroundMusic: input.data.backgroundMusic }
            : {}),
          captionsEnabled: captionSelection.enabled,
          captionPresetId: captionSelection.presetId,
          outlineWidth: captionStyle.outlineWidth,
        });
        return transaction.clip.upsert({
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
            cropMode: "SMART_SPEAKER",
            captionFontFamily: captionStyle.fontFamily,
            captionFontSize: captionStyle.fontSize,
            captionPrimaryColor: captionStyle.primaryColor,
            captionHighlightColor: captionStyle.highlightColor,
            captionOutlineColor: captionStyle.outlineColor,
            captionPosition: captionStyle.position,
            outputWidth,
            outputHeight,
            renderSettings: initialRenderSettings,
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
            cropMode: "SMART_SPEAKER",
            captionFontFamily: captionStyle.fontFamily,
            captionFontSize: captionStyle.fontSize,
            captionPrimaryColor: captionStyle.primaryColor,
            captionHighlightColor: captionStyle.highlightColor,
            captionOutlineColor: captionStyle.outlineColor,
            captionPosition: captionStyle.position,
            outputStorageKey: null,
            subtitleStorageKey: null,
            outputSizeBytes: null,
            failureCode: null,
            failureMessage: null,
            outputWidth,
            outputHeight,
            renderSettings: initialRenderSettings,
          },
        });
      }),
    );
  });
  if (!prepared) {
    await input.execution.checkpoint();
    throw new PipelineError(
      "JOB_EXECUTION_LOST",
      "Processing job changed attempt before clips could be persisted",
      true,
    );
  }
  return prepared;
}

export class VideoPipeline {
  private readonly renders: RenderPool;
  constructor(private readonly dependencies: PipelineDependencies) {
    this.renders = new RenderPool(dependencies.env.RENDER_CONCURRENCY);
    console.info(JSON.stringify({ event: "render_budget", ...this.renders.budget }));
  }

  private async renderAndUploadClip(context: RenderClipContext): Promise<Clip> {
    const { clip } = context;
    if (!context.force && clip.status === "READY" && clip.outputStorageKey) {
      const existing = await storage.headObject(clip.outputStorageKey);
      if (existing.exists) return clip;
    }

    const clipNumber = context.index + 1;
    const progressBase = 60 + (context.index / context.total) * 35;
    const progressEnd = 60 + (clipNumber / context.total) * 35;
    await context.execution.checkpoint();
    await context.reporter.report(
      {
        percent: progressBase,
        databaseStage: "RENDERING_CLIPS",
        queueStage: "GENERATING_SUBTITLES",
        message: `Preparando clipe ${clipNumber}/${context.total}`,
        currentClip: clipNumber,
        totalClips: context.total,
      },
      true,
    );

    try {
      const startSeconds = clip.startMs / 1_000;
      const endSeconds = clip.endMs / 1_000;
      const currentRenderSettings = renderSettingsObject(clip.renderSettings);
      const captionsEnabled = currentRenderSettings.captionsEnabled !== false;
      const presetResult = captionPresetIdSchema.safeParse(
        currentRenderSettings.captionPresetId,
      );
      const captionPreset =
        CAPTION_PRESET_STYLES[
          presetResult.success ? presetResult.data : "KARAOKE"
        ];
      const words = captionsEnabled
        ? wordsForClip(context.transcript.words, startSeconds, endSeconds)
        : [];
      if (captionsEnabled && words.length === 0) {
        throw new PipelineError(
          "CLIP_WITHOUT_CAPTIONS",
          `No timestamped words overlap clip ${clip.id}`,
        );
      }

      const subtitlePath = captionsEnabled
        ? path.join(
            context.workingDirectory,
            `clip-${clip.id}-r${clip.revision}.ass`,
          )
        : undefined;
      const outputPath = path.join(
        context.workingDirectory,
        `clip-${clip.id}-r${clip.revision}.mp4`,
      );
      const backgroundMusic = backgroundMusicFromSettings(
        currentRenderSettings,
      );
      const effects = videoEffectsFromSettings(currentRenderSettings);
      const musicPath = backgroundMusic
        ? await resolveBackgroundMusicPath({
            music: backgroundMusic,
            workingDirectory: context.workingDirectory,
            videoTools: this.dependencies.videoTools,
          })
        : null;
      const outlineWidth =
        typeof currentRenderSettings.outlineWidth === "number"
          ? currentRenderSettings.outlineWidth
          : undefined;
      if (subtitlePath) {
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
          uppercase: captionPreset.uppercase,
          activeWordScale: captionPreset.activeWordScale,
          activeWordPopMs: captionPreset.activeWordPopMs,
          maxWordsPerCue: captionPreset.maxWordsPerCue,
          shadow: captionPreset.shadow,
          ...(outlineWidth === undefined ? {} : { outline: outlineWidth }),
        });
        await writeFile(subtitlePath, ass, "utf8");
      }
      const claimed = await prisma.clip.updateMany({
        where: {
          id: clip.id,
          revision: clip.revision,
          processingJobId: context.reporter.processingJobId,
          status: { in: ["SUGGESTED", "QUEUED"] },
          processingJob: {
            is: {
              status: "ACTIVE",
              canceledAt: null,
              attempt: context.execution.expectedAttempt,
            },
          },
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
      const parsedReframe = reframeSchema.safeParse(currentRenderSettings.reframe ?? {});
      const reframe = parsedReframe.success ? parsedReframe.data : reframeSchema.parse({});
      let detectedTrack: { time: number; x: number; y: number }[] = [];
      await this.renders.run(async () => {
        let cropPoints = reframe.mode === "MANUAL" ? [{ time: 0, x: reframe.x, y: reframe.y }] : [];
        if (reframe.mode === "AUTO") {
          try {
            cropPoints = await trackFaces(this.dependencies.env, {
              path: context.sourcePath, startSeconds, endSeconds, width: clip.outputWidth, height: clip.outputHeight,
            }, context.execution.signal);
          } catch (error) {
            context.execution.throwIfAborted();
            console.warn(JSON.stringify({ event: "face_tracking_fallback", clipId: clip.id,
              reason: error instanceof Error ? error.message.slice(0, 200) : "Tracking failed" }));
          }
        }
        detectedTrack = cropPoints;
        await this.dependencies.videoTools.renderVerticalClip({
        inputPath: context.sourcePath,
        outputPath,
        ...(subtitlePath ? { subtitlePath } : {}),
        startSeconds,
        endSeconds,
        width: clip.outputWidth,
        height: clip.outputHeight,
        crf: this.dependencies.env.OUTPUT_CRF,
        preset: this.dependencies.env.OUTPUT_PRESET,
        threads: this.renders.budget.threads,
        cropPoints,
        effects,
        signal: context.execution.signal,
        ...(musicPath
          ? {
              musicPath,
              musicVolume: backgroundMusic?.volume ?? 0.15,
              musicStartSeconds: backgroundMusic?.startSeconds ?? 0,
              musicEndSeconds: backgroundMusic?.endSeconds ?? null,
              musicDucking: backgroundMusic?.ducking ?? true,
            }
          : {}),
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
      }, context.execution.signal);
      await renderProgressWrites;
      await context.execution.checkpoint();

      const renderedProbe =
        await this.dependencies.videoTools.probe(outputPath);
      try {
        assertOutputDimensions(
          renderedProbe,
          clip.outputWidth,
          clip.outputHeight,
        );
      } catch (error) {
        throw new PipelineError(
          "OUTPUT_DIMENSIONS_MISMATCH",
          error instanceof Error
            ? error.message
            : "Rendered output has invalid dimensions",
          false,
          error,
        );
      }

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
      const subtitleKey = subtitlePath ? subtitleKeyFor(outputKey) : null;
      const outputFile = await stat(outputPath);
      await assertWorkerStorageCapacity({
        userId: context.userId,
        additionalBytes: outputFile.size,
        maximumBytes: this.dependencies.env.MAX_STORED_BYTES_PER_USER,
        replacingBytes: clip.outputSizeBytes,
      });
      if (subtitlePath && subtitleKey) {
        await storage.putObject({
          key: subtitleKey,
          body: createReadStream(subtitlePath),
          contentType: "text/x-ssa; charset=utf-8",
        });
      }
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
          processingJob: {
            is: {
              status: "ACTIVE",
              canceledAt: null,
              attempt: context.execution.expectedAttempt,
            },
          },
        },
        data: {
          status: "READY",
          cropTrack: toJsonValue({ startMs: clip.startMs, points: detectedTrack }),
          outputStorageKey: outputKey,
          subtitleStorageKey: subtitleKey,
          outputMimeType: "video/mp4",
          outputSizeBytes: BigInt(outputFile.size),
          renderedAt: new Date(),
          failureCode: null,
          failureMessage: null,
          renderSettings: toJsonValue({
            ...currentRenderSettings,
            cropMode: reframe.mode === "AUTO" ? "SMART_SPEAKER" : "CENTER",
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
      if (!updated)
        throw new PipelineError(
          "CLIP_NOT_FOUND",
          `Clip ${clip.id} disappeared`,
        );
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
      context.execution.throwIfAborted();
      const failure = normalizePipelineError(error);
      if (
        failure.code !== "PROCESSING_CANCELED" &&
        failure.code !== "JOB_EXECUTION_LOST"
      ) {
        await prisma.clip
          .updateMany({
            where: {
              id: clip.id,
              revision: clip.revision,
              processingJobId: context.reporter.processingJobId,
              processingJob: {
                is: {
                  status: "ACTIVE",
                  canceledAt: null,
                  attempt: context.execution.expectedAttempt,
                },
              },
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
      const result = processingJob.result as {
        videoId?: unknown;
        clipIds?: unknown;
      };
      if (result.videoId === data.videoId && Array.isArray(result.clipIds)) {
        return { videoId: data.videoId, clipIds: result.clipIds.map(String) };
      }
    }

    const expectedAttempt = queueJob.attemptsMade + 1;
    const reporter = new JobProgressReporter(
      queueJob,
      data.jobId,
      expectedAttempt,
    );
    const workingDirectory = await createWorkingDirectory(
      this.dependencies.env,
    );
    const execution = new JobExecutionGuard(data.jobId, expectedAttempt);
    const timings = new PipelineTimings(this.dependencies.env.WORKER_COST_PER_HOUR_CENTS);
    let succeeded = false;
    try {
      await execution.start();
      const activatedVideo = await prisma.video.updateMany({
        where: {
          id: video.id,
          status: { not: "CANCELED" },
          jobs: {
            some: {
              id: data.jobId,
              status: "ACTIVE",
              canceledAt: null,
              attempt: expectedAttempt,
            },
          },
        },
        data: {
          status: "PROCESSING",
          failureCode: null,
          failureMessage: null,
        },
      });
      if (activatedVideo.count !== 1) {
        await assertNotCanceled(data.jobId);
        throw new PipelineError(
          "VIDEO_CLAIM_FAILED",
          "Video could not be claimed for processing",
          true,
        );
      }
      await reporter.report(
        {
          percent: 2,
          databaseStage: "DOWNLOADING_SOURCE",
          queueStage: "DOWNLOADING",
          message: "Baixando vídeo de origem",
        },
        true,
      );
      await assertCreditsAvailable({
        processingJobId: data.jobId,
        userId: data.userId,
      });
      const downloaded = await downloadSource({
        jobId: data.jobId,
        source: data.source as SourceDescriptor,
        existingStorageKey: video.sourceStorageKey,
        workingDirectory,
        env: this.dependencies.env,
        signal: execution.signal,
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
      const probe = await this.dependencies.videoTools.probe(
        downloaded.path,
        execution.signal,
      );
      timings.setSourceDuration(probe.durationSeconds);
      timings.mark("downloadAndProbe");
      if (!probe.hasVideo)
        throw new PipelineError(
          "SOURCE_WITHOUT_VIDEO",
          "Source has no video stream",
        );
      if (!probe.hasAudio)
        throw new PipelineError(
          "SOURCE_WITHOUT_AUDIO",
          "Source has no audio stream",
        );
      // Cache a successful remote download immediately. YouTube access from
      // datacentre IPs is intermittent, so later retries should reuse this
      // verified object even if a downstream validation step fails.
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
      let processingWindow: ProcessingWindow;
      try {
        processingWindow = resolveProcessingWindow({
          sourceDurationSeconds: probe.durationSeconds,
          ...(data.trimStartSeconds !== undefined
            ? { startSeconds: data.trimStartSeconds }
            : {}),
          ...(data.trimEndSeconds !== undefined
            ? { endSeconds: data.trimEndSeconds }
            : {}),
        });
      } catch (error) {
        throw new PipelineError(
          "INVALID_PROCESSING_WINDOW",
          error instanceof Error ? error.message : "Invalid processing window",
        );
      }
      if (processingWindow.durationSeconds < 30) {
        throw new PipelineError(
          "SOURCE_TOO_SHORT",
          "The selected window must be at least 30 seconds to produce a clip",
        );
      }
      const targetClipCount = resolveTargetClipCount(
        data.requestedClipCount,
        processingWindow.durationSeconds,
      );
      if (
        probe.durationSeconds >
        this.dependencies.env.MAX_SOURCE_DURATION_SECONDS
      ) {
        throw new PipelineError(
          "SOURCE_TOO_LONG",
          `Source exceeds ${this.dependencies.env.MAX_SOURCE_DURATION_SECONDS} seconds`,
        );
      }
      await reserveCredits({
        processingJobId: data.jobId,
        userId: data.userId,
        videoId: data.videoId,
        credits: processingWindow.creditsRequired,
      });
      await execution.checkpoint();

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
        captionLanguage: data.captionLanguage,
        sourcePath: downloaded.path,
        workingDirectory,
        reporter,
        dependencies: this.dependencies,
        processingWindow,
        execution,
      });
      timings.mark("transcription");
      const clips = await prepareClips({
        data: { ...data, requestedClipCount: targetClipCount },
        automaticExtras: data.requestedClipCount === 6 && targetClipCount > 6,
        video,
        transcript,
        durationSeconds: probe.durationSeconds,
        reporter,
        dependencies: this.dependencies,
        execution,
      });

      timings.mark("analysis");
      // A bounded pool cuts multi-clip latency without saturating CPU and RAM.
      const completedClips = new Array<Clip>(clips.length);
      let nextClipIndex = 0;
      let renderFailed = false;
      const renderNext = async (): Promise<void> => {
        while (!renderFailed) {
          const index = nextClipIndex;
          nextClipIndex += 1;
          const clip = clips[index];
          if (!clip) return;
          try {
            completedClips[index] = await this.renderAndUploadClip({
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
            execution,
          });
          } catch (error) { renderFailed = true; throw error; }
        }
      };
      const renderResults = await Promise.allSettled(
        Array.from(
          {
            length: Math.min(
              this.renders.budget.concurrency,
              clips.length,
            ),
          },
          () => renderNext(),
        ),
      );
      const renderFailure = renderResults.find((result) => result.status === "rejected");
      if (renderFailure?.status === "rejected") throw renderFailure.reason;
      timings.mark("renderAndUpload");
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
      await consumeCreditReservation(data.jobId);
      const completed = await completeProcessingJobConditionally({
        processingJobId: data.jobId,
        videoId: data.videoId,
        progressDetail: `Processamento concluído: ${completedClips.length} de até ${targetClipCount} clipes selecionados pela IA`,
        result,
        expectedAttempt,
      });
      if (!completed) {
        await assertNotCanceled(data.jobId);
        throw new PipelineError(
          "JOB_FINALIZATION_CONFLICT",
          "Processing job changed state before completion",
          true,
        );
      }
      await queueJob
        .updateProgress({
          percent: 100,
          stage: "COMPLETED",
          message: `Processamento concluído: ${completedClips.length} de até ${targetClipCount} clipes selecionados pela IA`,
        })
        .catch(() => undefined);
      succeeded = true;
      return result;
    } catch (error) {
      execution.throwIfAborted();
      throw error;
    } finally {
      timings.finish(data.jobId, succeeded);
      execution.stop();
      await removeWorkingDirectory(
        workingDirectory,
        this.dependencies.env,
      ).catch(() => undefined);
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
      throw new PipelineError(
        "JOB_RESULT_MISSING",
        "Completed export has no valid result",
      );
    }
    const clip = await prisma.clip.findFirst({
      where: {
        id: data.clipId,
        videoId: data.videoId,
        projectId: data.projectId,
        processingJobId: data.jobId,
      },
    });
    if (!clip)
      throw new PipelineError(
        "CLIP_NOT_FOUND",
        `Clip ${data.clipId} was not found`,
      );
    const transcript = storedTranscript(video);
    if (!transcript) {
      throw new PipelineError(
        "TRANSCRIPT_NOT_FOUND",
        "Video has no word-level transcript",
      );
    }

    const expectedAttempt = queueJob.attemptsMade + 1;
    const reporter = new JobProgressReporter(
      queueJob,
      data.jobId,
      expectedAttempt,
    );
    const workingDirectory = await createWorkingDirectory(
      this.dependencies.env,
    );
    const execution = new JobExecutionGuard(data.jobId, expectedAttempt);
    try {
      await execution.start();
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
              throw new PipelineError(
                "SOURCE_MISSING",
                "Video has no readable source",
              );
            })();
      const downloaded = await downloadSource({
        jobId: data.jobId,
        source,
        existingStorageKey: video.sourceStorageKey,
        workingDirectory,
        env: this.dependencies.env,
        signal: execution.signal,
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
        execution,
      });
      if (!rendered.outputStorageKey) {
        throw new PipelineError(
          "OUTPUT_MISSING",
          "Rendered clip has no storage key",
        );
      }

      const result: ExportClipJobResult = {
        videoId: data.videoId,
        clipId: data.clipId,
        storageKey: rendered.outputStorageKey,
      };
      const completed = await completeProcessingJobConditionally({
        processingJobId: data.jobId,
        progressDetail: "Exportação concluída",
        result,
        expectedAttempt,
      });
      if (!completed) {
        await assertNotCanceled(data.jobId);
        throw new PipelineError(
          "JOB_FINALIZATION_CONFLICT",
          "Clip export changed state before completion",
          true,
        );
      }
      await queueJob
        .updateProgress({
          percent: 100,
          stage: "COMPLETED",
          message: "Exportação concluída",
        })
        .catch(() => undefined);
      return result;
    } catch (error) {
      execution.throwIfAborted();
      throw error;
    } finally {
      execution.stop();
      await removeWorkingDirectory(
        workingDirectory,
        this.dependencies.env,
      ).catch(() => undefined);
    }
  }
}
