import { z } from "zod";
import { backgroundMusicSchema } from "./music.js";
import {
  captionLanguageSchema,
  captionPositionSchema,
  captionSelectionSchema,
} from "./captions.js";

export const VIDEO_PROCESSING_QUEUE = "video-processing" as const;

export const videoJobNameSchema = z.enum(["process-video", "export-clip", "delete-project"]);
export type VideoJobName = z.infer<typeof videoJobNameSchema>;

export const jobStageSchema = z.enum([
  "QUEUED",
  "DOWNLOADING",
  "EXTRACTING_AUDIO",
  "TRANSCRIBING",
  "ANALYZING",
  "PREPARING_CLIPS",
  "GENERATING_SUBTITLES",
  "RENDERING",
  "UPLOADING",
  "COMPLETED",
  "FAILED",
  "CANCELLED",
]);
export type JobStage = z.infer<typeof jobStageSchema>;

export const jobProgressSchema = z.object({
  percent: z.number().int().min(0).max(100),
  stage: jobStageSchema,
  message: z.string().max(500).optional(),
  currentClip: z.number().int().positive().optional(),
  totalClips: z.number().int().positive().optional(),
});
export type JobProgress = z.infer<typeof jobProgressSchema>;

const baseVideoJobDataSchema = z.object({
  jobId: z.string().min(1),
  videoId: z.string().min(1),
  projectId: z.string().min(1),
  userId: z.string().min(1),
});

export const processVideoJobDataSchema = baseVideoJobDataSchema.extend({
  source: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("UPLOAD"), storageKey: z.string().min(1) }),
    z.object({ kind: z.literal("URL"), url: z.string().url() }),
  ]),
  requestedClipCount: z.number().int().min(5).max(12).default(12),
  outputWidth: z.number().int().positive().max(3840).optional(),
  outputHeight: z.number().int().positive().max(3840).optional(),
  trimStartSeconds: z.number().min(0).optional(),
  trimEndSeconds: z.number().positive().optional(),
  backgroundMusic: backgroundMusicSchema.nullable().optional(),
  captions: captionSelectionSchema.optional(),
  captionLanguage: captionLanguageSchema.default("pt"),
  captionFontSize: z.number().int().min(24).max(96).optional(),
  captionPosition: captionPositionSchema.optional(),
}).refine(
  (value) => value.trimStartSeconds === undefined || value.trimEndSeconds === undefined || value.trimEndSeconds > value.trimStartSeconds,
  { message: "trimEndSeconds must be greater than trimStartSeconds", path: ["trimEndSeconds"] },
);
export type ProcessVideoJobData = z.infer<typeof processVideoJobDataSchema>;

export const exportClipJobDataSchema = baseVideoJobDataSchema.extend({
  clipId: z.string().min(1),
});
export type ExportClipJobData = z.infer<typeof exportClipJobDataSchema>;

export const deleteProjectJobDataSchema = baseVideoJobDataSchema.extend({
  cleanupRequestedAt: z.string().datetime(),
});
export type DeleteProjectJobData = z.infer<typeof deleteProjectJobDataSchema>;

export const processingFailureSchema = z.object({
  code: z.string().min(1).max(100),
  message: z.string().min(1).max(2_000),
  retryable: z.boolean(),
  stage: jobStageSchema.optional(),
});
export type ProcessingFailure = z.infer<typeof processingFailureSchema>;

export const processVideoJobResultSchema = z.object({
  videoId: z.string().min(1),
  clipIds: z.array(z.string().min(1)),
});
export type ProcessVideoJobResult = z.infer<typeof processVideoJobResultSchema>;

export const exportClipJobResultSchema = z.object({
  videoId: z.string().min(1),
  clipId: z.string().min(1),
  storageKey: z.string().min(1),
});
export type ExportClipJobResult = z.infer<typeof exportClipJobResultSchema>;
