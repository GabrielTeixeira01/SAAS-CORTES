import {
  ClipStatus,
  ProcessingJobStatus,
  ProjectStatus,
  VideoStatus,
  prisma,
} from "@clipforge/database";
import { storage } from "@clipforge/storage";

const activeJobStatuses = [
  ProcessingJobStatus.QUEUED,
  ProcessingJobStatus.ACTIVE,
  ProcessingJobStatus.RETRYING,
];

/**
 * Removes artifacts that were explicitly canceled by the user. Completed
 * videos and ready clips are deliberately left untouched.
 */
export async function cleanupCanceledArtifacts(userId: string): Promise<{
  videos: number;
  clips: number;
}> {
  const canceledVideos = await prisma.video.findMany({
    where: {
      project: { userId, archivedAt: null },
      status: VideoStatus.CANCELED,
      jobs: { none: { status: { in: activeJobStatuses } } },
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
      video: { project: { userId, archivedAt: null }, status: { not: VideoStatus.CANCELED } },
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

  const storageResults = await Promise.allSettled(
    [...new Set(keys)].map((key) => storage.deleteObject(key)),
  );
  const storageFailure = storageResults.find((result) => result.status === "rejected");
  if (storageFailure?.status === "rejected") throw storageFailure.reason;

  const [videoDelete, clipDelete] = await prisma.$transaction([
    prisma.video.deleteMany({
      where: { id: { in: canceledVideos.map((video) => video.id) }, status: VideoStatus.CANCELED },
    }),
    prisma.clip.deleteMany({
      where: { id: { in: canceledClips.map((clip) => clip.id) }, status: ClipStatus.CANCELED },
    }),
  ]);

  // Removing the canceled source also cascades its jobs and clips. Do not
  // leave an empty project card behind in the user's library.
  const projectIds = [...new Set(canceledVideos.map((video) => video.projectId))];
  if (projectIds.length > 0) {
    await prisma.project.updateMany({
      where: {
        id: { in: projectIds },
        userId,
        status: ProjectStatus.ACTIVE,
        archivedAt: null,
        videos: { none: {} },
        clips: { none: {} },
        musicUploads: { none: {} },
      },
      data: { status: ProjectStatus.ARCHIVED, archivedAt: new Date() },
    });
  }

  return { videos: videoDelete.count, clips: clipDelete.count };
}
