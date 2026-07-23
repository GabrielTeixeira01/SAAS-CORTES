import {
  prisma,
  type ProcessingStage,
  type Prisma,
} from "@clipforge/database";
import type { Job, MinimalJob } from "bullmq";
import type { JobProgress, JobStage } from "@clipforge/shared";
import { ProcessingCanceledError } from "./errors.js";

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

export class JobProgressReporter {
  private lastPercent = -1;
  private lastStage: ProcessingStage | undefined;
  private lastWriteAt = 0;

  constructor(
    private readonly queueJob: Pick<Job | MinimalJob, "updateProgress">,
    readonly processingJobId: string,
  ) {}

  async report(update: ProgressUpdate, force = false): Promise<void> {
    const percent = Math.min(100, Math.max(0, Math.round(update.percent)));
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
    const [databaseUpdate] = await Promise.all([
      prisma.processingJob.updateMany({
        where: { id: this.processingJobId, status: { not: "CANCELED" } },
        data: {
          stage: update.databaseStage,
          progress: percent,
          ...(update.message ? { progressDetail: update.message.slice(0, 255) } : {}),
          heartbeatAt: new Date(),
        },
      }),
      this.queueJob.updateProgress(progress),
    ]);
    if (databaseUpdate.count === 0) throw new ProcessingCanceledError();
    this.lastPercent = percent;
    this.lastStage = update.databaseStage;
    this.lastWriteAt = now;
  }
}

export async function assertNotCanceled(processingJobId: string): Promise<void> {
  const record = await prisma.processingJob.findUnique({
    where: { id: processingJobId },
    select: { status: true, canceledAt: true },
  });
  if (!record) throw new Error(`Processing job ${processingJobId} was not found`);
  if (record.status === "CANCELED" || record.canceledAt) throw new ProcessingCanceledError();
}
