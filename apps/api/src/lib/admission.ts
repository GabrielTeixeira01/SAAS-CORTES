import {
  Prisma,
  ProcessingJobStatus,
  ProcessingJobType,
  SubscriptionPlan,
  SubscriptionStatus,
  VideoStatus,
  ensureCreditAccountCurrent,
  prisma,
} from "@clipforge/database";
import { AppError } from "@clipforge/shared";
import { getEnv } from "../config/env.js";

type AdmissionClient = Prisma.TransactionClient | typeof prisma;

const queuePriorityByPlan: Record<SubscriptionPlan, number> = {
  [SubscriptionPlan.PRO]: 1,
  [SubscriptionPlan.STARTER]: 5,
  [SubscriptionPlan.FREE]: 10,
};

export async function getUserQueuePriority(
  userId: string,
  client: AdmissionClient = prisma,
): Promise<number> {
  const subscription = await client.subscription.findUnique({
    where: { userId },
    select: { status: true, plan: { select: { slug: true } } },
  });
  const entitled =
    subscription?.status === SubscriptionStatus.ACTIVE ||
    subscription?.status === SubscriptionStatus.TRIALING;
  return entitled
    ? queuePriorityByPlan[subscription.plan.slug]
    : queuePriorityByPlan[SubscriptionPlan.FREE];
}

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
  if (client === prisma) await ensureCreditAccountCurrent(userId);
  const wallet = await client.creditWallet.findUnique({ where: { userId } });
  if (!wallet || wallet.balance < 1) {
    throw new AppError(
      "INSUFFICIENT_CREDITS",
      "Você não tem créditos suficientes para processar outro vídeo",
      402,
    );
  }
}

export async function assertJobCapacity(
  userId: string,
  client: AdmissionClient = prisma,
): Promise<void> {
  const env = getEnv();
  const recent = new Date(
    Date.now() - env.ACTIVE_JOB_TTL_HOURS * 60 * 60 * 1_000,
  );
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
  if (
    env.MAX_VIDEO_JOBS_PER_DAY > 0 &&
    recentVideoJobs >= env.MAX_VIDEO_JOBS_PER_DAY
  ) {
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
  const recent = new Date(
    Date.now() - env.PENDING_UPLOAD_TTL_HOURS * 60 * 60 * 1_000,
  );
  const [pendingVideos, pendingMusic] = await Promise.all([
    client.video.count({
      where: {
        project: { userId },
        status: VideoStatus.UPLOADING,
        createdAt: { gte: recent },
      },
    }),
    client.musicUpload.count({
      where: {
        project: { userId },
        uploadedAt: null,
        createdAt: { gte: recent },
      },
    }),
  ]);
  const pendingUploads = pendingVideos + pendingMusic;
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
  const [videos, clips, musicUploads] = await Promise.all([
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
    // Count every issued music allocation, including stale pending rows. The
    // presigned PUT may have succeeded even if the browser never confirmed it.
    client.musicUpload.aggregate({
      where: { project: { userId } },
      _sum: { sizeBytes: true },
    }),
  ]);
  const usedBytes =
    (videos._sum.sourceSizeBytes ?? 0n) +
    (clips._sum.outputSizeBytes ?? 0n) +
    (musicUploads._sum.sizeBytes ?? 0n);
  if (
    usedBytes + BigInt(additionalBytes) >
    BigInt(env.MAX_STORED_BYTES_PER_USER)
  ) {
    throw new AppError(
      "USAGE_LIMIT_EXCEEDED",
      "This upload would exceed the account storage allowance",
      413,
    );
  }
}
