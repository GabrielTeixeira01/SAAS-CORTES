import {
  ClipStatus,
  ProcessingJobStatus,
  ProjectStatus,
  VideoStatus,
  Prisma,
  prisma,
} from "@clipforge/database";
import { storage } from "@clipforge/storage";
import { lockUserAdmission } from "./admission.js";

const activeJobStatuses = [
  ProcessingJobStatus.QUEUED,
  ProcessingJobStatus.ACTIVE,
  ProcessingJobStatus.RETRYING,
];

const discardedVideoStatuses = [VideoStatus.CANCELED, VideoStatus.FAILED];

/** Remove terminal video media while retaining job records for credit refunds. */
export async function cleanupCanceledArtifacts(userId: string): Promise<{
  videos: number;
  clips: number;
}> {
  return prisma.$transaction(async (transaction) => {
    await lockUserAdmission(transaction, userId);
    return cleanupDiscardedMedia(transaction, userId);
  }, { timeout: 60_000 });
}

async function cleanupDiscardedMedia(prisma: Prisma.TransactionClient, userId: string) {
  const canceledVideos = await prisma.video.findMany({
    where: {
      project: { userId },
      status: { in: discardedVideoStatuses },
      updatedAt: { lt: new Date(Date.now() - 30_000) },
      jobs: { none: { status: { in: activeJobStatuses } } },
      OR: [
        { project: { archivedAt: null } },
        { sourceStorageKey: { not: null } },
        { transcriptStorageKey: { not: null } },
        { clips: { some: {} } },
      ],
    },
    select: {
      id: true,
      projectId: true,
      sourceStorageKey: true,
      transcriptStorageKey: true,
      clips: {
        select: {
          outputStorageKey: true,
          subtitleStorageKey: true,
          thumbnailStorageKey: true,
        },
      },
    },
  });

  const canceledClips = await prisma.clip.findMany({
    where: {
      status: ClipStatus.CANCELED,
      video: { project: { userId, archivedAt: null }, status: { notIn: discardedVideoStatuses } },
    },
    select: {
      id: true,
      outputStorageKey: true,
      subtitleStorageKey: true,
      thumbnailStorageKey: true,
    },
  });

  const keys = [
    ...canceledVideos.flatMap((video) => [
      video.sourceStorageKey,
      video.transcriptStorageKey,
      ...video.clips.flatMap((clip) => [
        clip.outputStorageKey,
        clip.subtitleStorageKey,
        clip.thumbnailStorageKey,
      ]),
    ]),
    ...canceledClips.flatMap((clip) => [
      clip.outputStorageKey,
      clip.subtitleStorageKey,
      clip.thumbnailStorageKey,
    ]),
  ].filter((key): key is string => Boolean(key));

  // Retain storage keys after a failed deletion so maintenance can retry.
  await Promise.all(
    [...new Set(keys)].map((key) => storage.deleteObject(key)),
  );

  const [videoDelete, clipDelete] = await Promise.all([
    prisma.video.updateMany({
      where: { id: { in: canceledVideos.map((video) => video.id) }, status: { in: discardedVideoStatuses } },
      data: {
        sourceStorageKey: null, sourceSizeBytes: null, transcriptStorageKey: null,
        transcriptText: null, transcriptJson: Prisma.DbNull, sourceUrl: null,
      },
    }),
    prisma.clip.deleteMany({
      where: { OR: [
        { id: { in: canceledClips.map((clip) => clip.id) }, status: ClipStatus.CANCELED },
        { videoId: { in: canceledVideos.map((video) => video.id) } },
      ] },
    }),
  ]);

  // Archive projects whose remaining sources are all terminal failures.
  const projectIds = [...new Set(canceledVideos.map((video) => video.projectId))];
  if (projectIds.length > 0) {
    await prisma.project.updateMany({
      where: {
        id: { in: projectIds },
        userId,
        status: ProjectStatus.ACTIVE,
        archivedAt: null,
        videos: { none: { status: { notIn: discardedVideoStatuses } } },
        clips: { none: {} },
        musicUploads: { none: {} },
      },
      data: { status: ProjectStatus.ARCHIVED, archivedAt: new Date() },
    });
  }

  return { videos: videoDelete.count, clips: clipDelete.count };
}
