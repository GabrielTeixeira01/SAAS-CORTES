import { prisma } from "@clipforge/database";
import { storage } from "@clipforge/storage";

export async function cleanupArchivedProject(input: {
  projectId: string;
  userId: string;
}): Promise<void> {
  const project = await prisma.project.findFirst({
    where: { id: input.projectId, userId: input.userId, archivedAt: { not: null } },
    select: {
      videos: {
        select: {
          sourceStorageKey: true,
          transcriptStorageKey: true,
          clips: { select: { outputStorageKey: true, subtitleStorageKey: true, thumbnailStorageKey: true } },
        },
      },
      musicUploads: { select: { storageKey: true } },
    },
  });
  if (!project) return;

  const keys = [
    ...project.videos.flatMap((video) => [
      video.sourceStorageKey,
      video.transcriptStorageKey,
      ...video.clips.flatMap((clip) => [clip.outputStorageKey, clip.subtitleStorageKey, clip.thumbnailStorageKey]),
    ]),
    ...project.musicUploads.map((music) => music.storageKey),
  ].filter((key): key is string => Boolean(key));

  const results = await Promise.allSettled(keys.map((key) => storage.deleteObject(key)));
  const failure = results.find((result) => result.status === "rejected");
  if (failure?.status === "rejected") throw failure.reason;

  await prisma.$transaction([
    prisma.clip.updateMany({
      where: { projectId: input.projectId },
      data: { outputStorageKey: null, subtitleStorageKey: null, thumbnailStorageKey: null, outputSizeBytes: null, renderedAt: null },
    }),
    prisma.video.updateMany({
      where: { projectId: input.projectId },
      data: { sourceStorageKey: null, sourceSizeBytes: null, transcriptStorageKey: null },
    }),
    prisma.musicUpload.deleteMany({ where: { projectId: input.projectId } }),
  ]);
}
