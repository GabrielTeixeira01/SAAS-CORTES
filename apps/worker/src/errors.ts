import { CommandExecutionError } from "@clipforge/video";

export class PipelineError extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(code: string, message: string, retryable = false, cause?: unknown) {
    super(message, { cause });
    this.name = "PipelineError";
    this.code = code;
    this.retryable = retryable;
  }
}

export class ProcessingCanceledError extends PipelineError {
  constructor() {
    super("PROCESSING_CANCELED", "Processing was canceled", false);
    this.name = "ProcessingCanceledError";
  }
}

function statusCode(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const candidate = error as {
    status?: unknown;
    statusCode?: unknown;
    $metadata?: { httpStatusCode?: unknown };
  };
  const value = candidate.status ?? candidate.statusCode ?? candidate.$metadata?.httpStatusCode;
  return typeof value === "number" ? value : undefined;
}

function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const candidate = error as { code?: unknown; cause?: { code?: unknown }; name?: unknown };
  const value = candidate.code ?? candidate.cause?.code ?? candidate.name;
  return typeof value === "string" ? value : undefined;
}

export function normalizePipelineError(error: unknown): PipelineError {
  if (error instanceof PipelineError) return error;
  if (error instanceof CommandExecutionError) {
    return new PipelineError("MEDIA_COMMAND_FAILED", error.message, false, error);
  }
  const status = statusCode(error);
  const code = errorCode(error);
  const retryableCodes = new Set([
    "ECONNREFUSED",
    "ECONNRESET",
    "EHOSTUNREACH",
    "ENETUNREACH",
    "ETIMEDOUT",
    "EAI_AGAIN",
    "P1001",
    "P1002",
    "P1017",
    "P2034",
    "TimeoutError",
  ]);
  const retryable =
    status === 408 ||
    status === 409 ||
    status === 429 ||
    (status !== undefined && status >= 500) ||
    (code !== undefined && retryableCodes.has(code));
  const message = error instanceof Error ? error.message : "Unknown processing failure";
  return new PipelineError("PROCESSING_FAILED", message, retryable, error);
}

export function errorStack(error: unknown): string | undefined {
  return error instanceof Error ? error.stack?.slice(0, 16_000) : undefined;
}
