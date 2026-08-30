import { z } from "zod";

export const apiErrorCodeSchema = z.enum([
  "BAD_REQUEST",
  "UNAUTHORIZED",
  "EMAIL_NOT_VERIFIED",
  "EMAIL_DELIVERY_FAILED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "VALIDATION_ERROR",
  "UPLOAD_NOT_FOUND",
  "INVALID_VIDEO_STATE",
  "JOB_NOT_FOUND",
  "STORAGE_ERROR",
  "QUEUE_ERROR",
  "RATE_LIMITED",
  "USAGE_LIMIT_EXCEEDED",
  "INSUFFICIENT_CREDITS",
  "INTERNAL_ERROR",
]);

export type ApiErrorCode = z.infer<typeof apiErrorCodeSchema>;

export const apiErrorSchema = z.object({
  error: z.object({
    code: apiErrorCodeSchema,
    message: z.string(),
    requestId: z.string().optional(),
    details: z.unknown().optional(),
  }),
});

export type ApiErrorResponse = z.infer<typeof apiErrorSchema>;

/** A transport-safe application error. Unknown errors should never be sent verbatim. */
export class AppError extends Error {
  readonly code: ApiErrorCode;
  readonly statusCode: number;
  readonly details?: unknown;

  constructor(
    code: ApiErrorCode,
    message: string,
    statusCode = 400,
    details?: unknown,
  ) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}
