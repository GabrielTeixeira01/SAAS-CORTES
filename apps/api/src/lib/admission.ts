import {
  Prisma,
  ProcessingJobStatus,
  ProcessingJobType,
  SubscriptionStatus,
  VideoStatus,
  prisma,
} from "@clipforge/database";
import { AppError } from "@clipforge/shared";
import { getEnv } from "../config/env.js";

const MINIMUM_PROCESSABLE_SECONDS = 30;

function calendarMonth(now: Date): { start: Date; end: Date } {
  return {
    start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
    end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)),
  };
}

type AdmissionClient = Prisma.TransactionClient | typeof prisma;

export async function lockUserAdmission(
  transaction: Prisma.TransactionClient,
  userId: string,
): Promise<void> {
  await transaction.$queryRaw<Array<{ lockResult: string | null }>>(
    Prisma.sql`SELECT CAST(pg_advisory_xact_lock(hashtextextended(CAST(${userId} AS text), 0)) AS text) AS "lockResult"`,
  );
}

export async function assertUsageAdmission(
  userId: string,
  client: AdmissionClient = prisma,
): Promise<void> {
  const env = getEnv();
  const now = new Date();
  const subscription = await client.subscription.findUnique({ where: { userId } });
  const activeSubscription =
    subscription &&
    (subscription.status === SubscriptionStatus.ACTIVE ||
      subscription.status === SubscriptionStatus.TRIALING) &&
    subscription.currentPeriodStart &&
    subscription.currentPeriodEnd &&
    subscription.currentPeriodStart <= now &&
    subscription.currentPeriodEnd > now
      ? subscription
      : null;
  const fallbackPeriod = calendarMonth(now);
  const periodStart = activeSubscription?.currentPeriodStart ?? fallbackPeriod.start;
  const periodEnd = activeSubscription?.currentPeriodEnd ?? fallbackPeriod.end;
  const includedSeconds =
    (activeSubscription?.monthlyMinuteLimit ?? env.FREE_MONTHLY_MINUTES) * 60;
  const usage = await client.usagePeriod.findUnique({
    where: { userId_periodStart_periodEnd: { userId, periodStart, periodEnd } },
  });
  const committedSeconds = (usage?.usedSeconds ?? 0) + (usage?.reservedSeconds ?? 0);
  if (includedSeconds - committedSeconds < MINIMUM_PROCESSABLE_SECONDS) {
    throw new AppError(
      "USAGE_LIMIT_EXCEEDED",
      "There are not enough processing minutes left for another video",
      402,
    );
  }
}

export async function assertJobCapacity(
  userId: string,
  client: AdmissionClient = prisma,
): Promise<void> {
  const env = getEnv();
  const recent = new Date(Date.now() - env.ACTIVE_JOB_TTL_HOURS * 60 * 60 * 1_000);
  const [activeJobs, recentVideoJobs] = await Promise.all([
    client.processingJob.count({
    where: {
      project: { userId },
      status: {
        in: [
          ProcessingJobStatus.QUEUED,
          ProcessingJobStatus.ACTIVE,
          ProcessingJobStatus.RETRYING,
        ],
      },
      updatedAt: { gte: recent },
    },
    }),
    client.processingJob.count({
      where: {
        project: { userId },
        type: ProcessingJobType.FULL_PIPELINE,
        createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1_000) },
      },
    }),
  ]);
  if (activeJobs >= env.MAX_ACTIVE_JOBS_PER_USER) {
    throw new AppError(
      "RATE_LIMITED",
      `At most ${env.MAX_ACTIVE_JOBS_PER_USER} video jobs may be active at once`,
      429,
    );
  }
  if (env.MAX_VIDEO_JOBS_PER_DAY > 0 && recentVideoJobs >= env.MAX_VIDEO_JOBS_PER_DAY) {
    throw new AppError(
      "RATE_LIMITED",
      `At most ${env.MAX_VIDEO_JOBS_PER_DAY} new video jobs are allowed per 24 hours`,
      429,
    );
  }
}

export async function assertUploadCapacity(
  userId: string,
  client: AdmissionClient = prisma,
): Promise<void> {
  const env = getEnv();
  const recent = new Date(Date.now() - env.PENDING_UPLOAD_TTL_HOURS * 60 * 60 * 1_000);
  const pendingUploads = await client.video.count({
    where: {
      project: { userId },
      status: VideoStatus.UPLOADING,
      createdAt: { gte: recent },
    },
  });
  if (pendingUploads >= env.MAX_PENDING_UPLOADS_PER_USER) {
    throw new AppError(
      "RATE_LIMITED",
      `At most ${env.MAX_PENDING_UPLOADS_PER_USER} unfinished uploads are allowed`,
      429,
    );
  }
}

export async function assertStorageCapacity(
  userId: string,
  additionalBytes: number,
  client: AdmissionClient = prisma,
): Promise<void> {
  const env = getEnv();
  const pendingCutoff = new Date(
    Date.now() - env.PENDING_UPLOAD_TTL_HOURS * 60 * 60 * 1_000,
  );
  const [videos, clips] = await Promise.all([
    client.video.aggregate({
      where: {
        project: { userId },
        OR: [
          { status: { not: VideoStatus.UPLOADING } },
          { status: VideoStatus.UPLOADING, createdAt: { gte: pendingCutoff } },
        ],
      },
      _sum: { sourceSizeBytes: true },
    }),
    client.clip.aggregate({
      where: { project: { userId } },
      _sum: { outputSizeBytes: true },
    }),
  ]);
  const usedBytes =
    (videos._sum.sourceSizeBytes ?? 0n) + (clips._sum.outputSizeBytes ?? 0n);
  if (usedBytes + BigInt(additionalBytes) > BigInt(env.MAX_STORED_BYTES_PER_USER)) {
    throw new AppError(
      "USAGE_LIMIT_EXCEEDED",
      "This upload would exceed the account storage allowance",
      413,
    );
  }
}
