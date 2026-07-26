import { z } from "zod";

export const entityIdSchema = z.string().uuid();

export const projectParamsSchema = z.object({ projectId: entityIdSchema });
export const videoParamsSchema = z.object({ videoId: entityIdSchema });
export const clipParamsSchema = z.object({ clipId: entityIdSchema });
export const jobParamsSchema = z.object({ jobId: entityIdSchema });

export const paginationQuerySchema = z.object({
  cursor: entityIdSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const createProjectSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(1_000).nullish(),
});

export const updateProjectSchema = createProjectSchema.partial().refine(
  (value) => Object.keys(value).length > 0,
  "At least one field is required",
);

export const SUPPORTED_VIDEO_MIME_TYPES = [
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "video/x-matroska",
] as const;

export const requestVideoUploadSchema = z.object({
  filename: z.string().trim().min(1).max(255),
  mimeType: z.enum(SUPPORTED_VIDEO_MIME_TYPES),
  sizeBytes: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});

export const completeVideoUploadSchema = z.object({
  etag: z.string().trim().min(1).max(512).optional(),
  requestedClipCount: z.coerce.number().int().min(5).max(10).default(5),
  outputWidth: z.coerce.number().int().positive().max(3840).optional(),
  outputHeight: z.coerce.number().int().positive().max(3840).optional(),
  trimStartSeconds: z.coerce.number().min(0).optional(),
  trimEndSeconds: z.coerce.number().positive().optional(),
});

export const ingestVideoFromUrlSchema = z.object({
  url: z.string().url().max(2_048),
  title: z.string().trim().min(1).max(255).optional(),
  requestedClipCount: z.coerce.number().int().min(5).max(10).default(5),
  outputWidth: z.coerce.number().int().positive().max(3840).optional(),
  outputHeight: z.coerce.number().int().positive().max(3840).optional(),
  trimStartSeconds: z.coerce.number().min(0).optional(),
  trimEndSeconds: z.coerce.number().positive().optional(),
});

export const hexColorSchema = z
  .string()
  .regex(/^#[0-9A-Fa-f]{6}$/, "Expected a six-digit hex color");

export const subtitleStyleSchema = z.object({
  fontFamily: z.string().trim().min(1).max(100).default("Montserrat Black"),
  fontSize: z.number().int().min(24).max(96).default(48),
  primaryColor: hexColorSchema.default("#FFFFFF"),
  highlightColor: hexColorSchema.default("#32FF4D"),
  outlineColor: hexColorSchema.default("#000000"),
  outlineWidth: z.number().int().min(0).max(12).default(4),
  position: z.enum(["TOP", "CENTER", "BOTTOM"]).default("BOTTOM"),
});
export type SubtitleStyle = z.infer<typeof subtitleStyleSchema>;

export const adjustClipSchema = z
  .object({
    title: z.string().trim().min(1).max(180).optional(),
    startSeconds: z.number().finite().min(0).optional(),
    endSeconds: z.number().finite().positive().optional(),
    subtitleStyle: subtitleStyleSchema.partial().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, "At least one field is required")
  .refine(
    (value) =>
      value.startSeconds === undefined ||
      value.endSeconds === undefined ||
      value.endSeconds > value.startSeconds,
    { message: "endSeconds must be greater than startSeconds", path: ["endSeconds"] },
  );

export const createCheckoutSessionSchema = z.object({
  priceId: z.string().trim().min(1).max(255),
  successUrl: z.string().url(),
  cancelUrl: z.string().url(),
});

export const createBillingPortalSessionSchema = z.object({
  returnUrl: z.string().url(),
});

export const signedUrlQuerySchema = z.object({
  expiresIn: z.coerce.number().int().min(60).max(86_400).optional(),
});

export type CreateProjectInput = z.infer<typeof createProjectSchema>;
export type UpdateProjectInput = z.infer<typeof updateProjectSchema>;
export type RequestVideoUploadInput = z.infer<typeof requestVideoUploadSchema>;
export type CompleteVideoUploadInput = z.infer<typeof completeVideoUploadSchema>;
export type IngestVideoFromUrlInput = z.infer<typeof ingestVideoFromUrlSchema>;
export type AdjustClipInput = z.infer<typeof adjustClipSchema>;
export type CreateCheckoutSessionInput = z.infer<typeof createCheckoutSessionSchema>;
export type CreateBillingPortalSessionInput = z.infer<typeof createBillingPortalSessionSchema>;
