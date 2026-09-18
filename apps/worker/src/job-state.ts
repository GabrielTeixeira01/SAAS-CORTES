import {
  prisma,
  type ProcessingJobStatus,
  type ProcessingStage,
  type Prisma,
} from "@clipforge/database";
import type { Job, MinimalJob } from "bullmq";
import type { JobProgress, JobStage } from "@clipforge/shared";
import { PipelineError, ProcessingCanceledError } from "./errors.js";

export interface ProgressUpdate {
  percent: number;
  databaseStage: ProcessingStage;
  queueStage: JobStage;
  message?: string;
  currentClip?: number;
  totalClips?: number;
}

export function toJsonValue(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

const activeProcessingStatuses = [
  "QUEUED",
  "ACTIVE",
  "RETRYING",
] as const satisfies readonly ProcessingJobStatus[];

export function queueStateHasExecutionPath(state: string): boolean {
  return new Set([
    "active",
    "delayed",
    "prioritized",
    "waiting",
    "waiting-children",
  ]).has(state);
}

export function bullFailureIsFinal(input: {
  attemptsMade: number;
  attempts?: number;
  attemptAlreadyCounted: boolean;
  retryable: boolean;
  message?: string;
}): boolean {
  if (!input.retryable) return true;
  if (/stalled more than allowable limit/i.test(input.message ?? ""))
    return true;
  const attempts = Math.max(1, input.attempts ?? 1);
  const completedAttempts =
    input.attemptsMade + (input.attemptAlreadyCounted ? 0 : 1);
  return completedAttempts >= attempts;
}

export async function completeProcessingJobConditionally(input: {
  processingJobId: string;
  result: unknown;
  progressDetail: string;
  videoId?: string;
  allowRecoveryFromNonActive?: boolean;
  expectedAttempt?: number;
}): Promise<boolean> {
  const now = new Date();
  return await prisma.$transaction(async (transaction) => {
    const completed = await transaction.processingJob.updateMany({
      where: {
        id: input.processingJobId,
        status: input.allowRecoveryFromNonActive
          ? { in: [...activeProcessingStatuses] }
          : "ACTIVE",
        canceledAt: null,
        ...(input.expectedAttempt === undefined
          ? {}
          : { attempt: input.expectedAttempt }),
      },
      data: {
        status: "COMPLETED",
        stage: "COMPLETED",
        progress: 100,
        progressDetail: input.progressDetail.slice(0, 255),
        heartbeatAt: now,
        finishedAt: now,
        result: toJsonValue(input.result),
      },
    });
    if (completed.count !== 1) return false;

    if (input.videoId) {
      const video = await transaction.video.updateMany({
        where: { id: input.videoId, status: { not: "CANCELED" } },
        data: { status: "COMPLETED", processedAt: now },
      });
      if (video.count !== 1) {
        throw new Error(`Video ${input.videoId} could not be finalized`);
      }
    }
    return true;
  });
}

export class JobExecutionGuard {
  private readonly controller = new AbortController();
  private timer: NodeJS.Timeout | undefined;
  private pulseInFlight = false;

  constructor(
    readonly processingJobId: string,
    readonly expectedAttempt: number,
    private intervalMs = 10_000,
  ) {}

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  async start(): Promise<void> {
    await this.pulse();
    this.restartTimer();
  }

  /**
   * Poll more frequently around costly remote operations. The returned cleanup
   * restores the previous cadence and makes scoped use safe with try/finally.
   */
  usePollingInterval(intervalMs: number): () => void {
    if (!Number.isFinite(intervalMs) || intervalMs < 250) {
      throw new RangeError("Polling interval must be at least 250ms");
    }
    const previous = this.intervalMs;
    this.intervalMs = Math.round(intervalMs);
    if (this.timer) this.restartTimer();
    let restored = false;
    return () => {
      if (restored) return;
      restored = true;
      this.intervalMs = previous;
      if (this.timer) this.restartTimer();
    };
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private restartTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => void this.poll(), this.intervalMs);
    this.timer.unref();
  }

  throwIfAborted(): void {
    if (!this.signal.aborted) return;
    const reason = this.signal.reason;
    if (reason instanceof Error) throw reason;
    throw new ProcessingCanceledError();
  }

  async checkpoint(): Promise<void> {
    this.throwIfAborted();
    await this.pulse();
    this.throwIfAborted();
  }

  private async poll(): Promise<void> {
    if (this.pulseInFlight || this.signal.aborted) return;
    this.pulseInFlight = true;
    try {
      await this.pulse();
    } catch (error) {
      if (
        error instanceof ProcessingCanceledError ||
        (error instanceof PipelineError && error.code === "JOB_EXECUTION_LOST")
      ) {
        this.controller.abort(error);
      }
      // Transient database failures are handled by the foreground pipeline and
      // BullMQ lock renewal; a polling failure alone must not kill valid work.
    } finally {
      this.pulseInFlight = false;
    }
  }

  private async pulse(): Promise<void> {
    const heartbeat = await prisma.processingJob.updateMany({
      where: {
        id: this.processingJobId,
        status: "ACTIVE",
        canceledAt: null,
        attempt: this.expectedAttempt,
      },
      data: { heartbeatAt: new Date() },
    });
    if (heartbeat.count === 1) return;

    const record = await prisma.processingJob.findUnique({
      where: { id: this.processingJobId },
      select: { status: true, canceledAt: true, attempt: true },
    });
    if (!record)
      throw new Error(`Processing job ${this.processingJobId} was not found`);
    if (record.status === "CANCELED" || record.canceledAt)
      throw new ProcessingCanceledError();
    throw new PipelineError(
      "JOB_EXECUTION_LOST",
      `Processing job ${this.processingJobId} is no longer owned by attempt ${this.expectedAttempt} (status ${record.status}, attempt ${record.attempt})`,
      true,
    );
  }
}

export class JobProgressReporter {
  private lastPercent = -1;
  private lastStage: ProcessingStage | undefined;
  private lastWriteAt = 0;

  constructor(
    private readonly queueJob: Pick<Job | MinimalJob, "updateProgress">,
    readonly processingJobId: string,
    private readonly expectedAttempt?: number,
  ) {}

  async report(update: ProgressUpdate, force = false): Promise<void> {
    // Parallel renders may report out of order; progress must never regress.
    const percent = Math.max(
      this.lastPercent,
      Math.min(100, Math.max(0, Math.round(update.percent))),
    );
    const now = Date.now();
    if (
      !force &&
      this.lastStage === update.databaseStage &&
      this.lastPercent === percent &&
      now - this.lastWriteAt < 2_000
    ) {
      return;
    }

    const progress: JobProgress = {
      percent,
      stage: update.queueStage,
      ...(update.message ? { message: update.message.slice(0, 500) } : {}),
      ...(update.currentClip ? { currentClip: update.currentClip } : {}),
      ...(update.totalClips ? { totalClips: update.totalClips } : {}),
    };
    const databaseUpdate = await prisma.processingJob.updateMany({
      where: {
        id: this.processingJobId,
        status: "ACTIVE",
        canceledAt: null,
        ...(this.expectedAttempt === undefined
          ? {}
          : { attempt: this.expectedAttempt }),
      },
      data: {
        stage: update.databaseStage,
        progress: percent,
        ...(update.message
          ? { progressDetail: update.message.slice(0, 255) }
          : {}),
        heartbeatAt: new Date(),
      },
    });
    if (databaseUpdate.count === 0) {
      await assertNotCanceled(this.processingJobId);
      throw new PipelineError(
        "JOB_EXECUTION_LOST",
        `Processing job ${this.processingJobId} is no longer owned by this worker attempt`,
        true,
      );
    }
    await this.queueJob.updateProgress(progress);
    this.lastPercent = percent;
    this.lastStage = update.databaseStage;
    this.lastWriteAt = now;
  }
}

export async function assertNotCanceled(
  processingJobId: string,
): Promise<void> {
  const record = await prisma.processingJob.findUnique({
    where: { id: processingJobId },
    select: { status: true, canceledAt: true },
  });
  if (!record)
    throw new Error(`Processing job ${processingJobId} was not found`);
  if (record.status === "CANCELED" || record.canceledAt)
    throw new ProcessingCanceledError();
}
