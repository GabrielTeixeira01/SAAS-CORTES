import { prisma } from "@clipforge/database";
import { AppError } from "@clipforge/shared";

export async function findOwnedProject(userId: string, projectId: string) {
  const project = await prisma.project.findFirst({
    where: { id: projectId, userId, archivedAt: null },
  });
  if (!project) throw new AppError("NOT_FOUND", "Project not found", 404);
  return project;
}

export async function findOwnedVideo(userId: string, videoId: string) {
  const video = await prisma.video.findFirst({
    where: { id: videoId, project: { userId, archivedAt: null } },
    include: { project: true },
  });
  if (!video) throw new AppError("NOT_FOUND", "Video not found", 404);
  return video;
}

export async function findOwnedClip(userId: string, clipId: string) {
  const clip = await prisma.clip.findFirst({
    where: { id: clipId, project: { userId, archivedAt: null } },
    include: { video: true },
  });
  if (!clip) throw new AppError("NOT_FOUND", "Clip not found", 404);
  return clip;
}

export async function findOwnedJob(userId: string, jobId: string) {
  const job = await prisma.processingJob.findFirst({
    where: { id: jobId, project: { userId, archivedAt: null } },
  });
  if (!job) throw new AppError("JOB_NOT_FOUND", "Processing job not found", 404);
  return job;
}
