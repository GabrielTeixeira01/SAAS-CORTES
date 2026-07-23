import type { Clip, ProcessingJob, Project, Video } from "@clipforge/database";

export function presentProject(
  project: Project & { _count?: { videos: number; clips: number } },
) {
  return {
    id: project.id,
    name: project.name,
    description: project.description,
    status: project.status,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    ...(project._count ? { counts: project._count } : {}),
  };
}

export function presentVideo(video: Video) {
  return {
    id: video.id,
    projectId: video.projectId,
    sourceType: video.sourceType,
    status: video.status,
    filename: video.originalFilename,
    mimeType: video.sourceMimeType,
    sizeBytes: video.sourceSizeBytes?.toString() ?? null,
    durationSeconds: video.durationMs === null ? null : video.durationMs / 1_000,
    width: video.width,
    height: video.height,
    failure:
      video.failureCode || video.failureMessage
        ? { code: video.failureCode ?? "PROCESSING_FAILED", message: video.failureMessage }
        : null,
    uploadedAt: video.uploadedAt,
    processedAt: video.processedAt,
    createdAt: video.createdAt,
    updatedAt: video.updatedAt,
  };
}

export function presentJob(job: ProcessingJob) {
  return {
    id: job.id,
    projectId: job.projectId,
    videoId: job.videoId,
    type: job.type,
    status: job.status,
    progress: {
      percent: job.progress,
      stage: job.stage,
      message: job.progressDetail,
    },
    attempt: job.attempt,
    maxAttempts: job.maxAttempts,
    error:
      job.errorCode || job.errorMessage
        ? { code: job.errorCode ?? "PROCESSING_FAILED", message: job.errorMessage }
        : null,
    result: job.result,
    enqueuedAt: job.enqueuedAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

export function presentClip(clip: Clip) {
  return {
    id: clip.id,
    projectId: clip.projectId,
    videoId: clip.videoId,
    processingJobId: clip.processingJobId,
    ordinal: clip.ordinal,
    title: clip.title,
    hook: clip.hook,
    startSeconds: clip.startMs / 1_000,
    endSeconds: clip.endMs / 1_000,
    durationSeconds: clip.durationMs / 1_000,
    viralScore: clip.viralScore,
    justification: clip.justification,
    status: clip.status,
    cropMode: clip.cropMode,
    revision: clip.revision,
    output: clip.outputStorageKey
      ? {
          mimeType: clip.outputMimeType,
          sizeBytes: clip.outputSizeBytes?.toString() ?? null,
          width: clip.outputWidth,
          height: clip.outputHeight,
          renderedAt: clip.renderedAt,
        }
      : null,
    subtitleStyle: {
      fontFamily: clip.captionFontFamily,
      fontSize: clip.captionFontSize,
      primaryColor: clip.captionPrimaryColor,
      highlightColor: clip.captionHighlightColor,
      outlineColor: clip.captionOutlineColor,
      position: clip.captionPosition,
      ...((clip.renderSettings as Record<string, unknown> | null)?.outlineWidth === undefined
        ? {}
        : {
            outlineWidth: (clip.renderSettings as Record<string, unknown>).outlineWidth,
          }),
    },
    failure:
      clip.failureCode || clip.failureMessage
        ? { code: clip.failureCode ?? "RENDER_FAILED", message: clip.failureMessage }
        : null,
    createdAt: clip.createdAt,
    updatedAt: clip.updatedAt,
  };
}
