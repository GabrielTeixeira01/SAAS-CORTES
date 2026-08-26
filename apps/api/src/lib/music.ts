import type { BackgroundMusic } from "@clipforge/shared";
import { prisma } from "@clipforge/database";
import { AppError } from "@clipforge/shared";
import { isProjectMusicKey, storage } from "@clipforge/storage";

const maximumMusicBytes = 25 * 1024 * 1024;

export async function assertBackgroundMusicAvailable(input: {
  music: BackgroundMusic | null | undefined;
  userId: string;
  projectId: string;
}): Promise<void> {
  if (!input.music) return;
  if (!isProjectMusicKey({
    key: input.music.storageKey,
    userId: input.userId,
    projectId: input.projectId,
  })) {
    throw new AppError("FORBIDDEN", "The selected music does not belong to this project", 403);
  }
  const registered = await prisma.musicUpload.findFirst({
    where: {
      storageKey: input.music.storageKey,
      projectId: input.projectId,
      project: { userId: input.userId, archivedAt: null },
    },
  });
  if (!registered) {
    throw new AppError(
      "UPLOAD_NOT_FOUND",
      "The music upload was not issued for this project",
      409,
    );
  }
  if (registered.originalFilename !== input.music.filename) {
    throw new AppError("INVALID_VIDEO_STATE", "Music upload metadata does not match", 409);
  }
  const object = await storage.headObject(input.music.storageKey);
  if (!object.exists) {
    throw new AppError("UPLOAD_NOT_FOUND", "The uploaded music file was not found", 409);
  }
  if (object.contentLength === undefined || BigInt(object.contentLength) !== registered.sizeBytes) {
    throw new AppError("INVALID_VIDEO_STATE", "Uploaded music size does not match", 409);
  }
  if (object.contentLength > maximumMusicBytes) {
    throw new AppError("VALIDATION_ERROR", "Music files are limited to 25 MB", 413);
  }
  const objectContentType = object.contentType?.split(";", 1)[0]?.trim().toLowerCase();
  if (!objectContentType || objectContentType !== registered.mimeType.toLowerCase()) {
    throw new AppError("INVALID_VIDEO_STATE", "Uploaded music type does not match", 409);
  }
  if (!objectContentType.startsWith("audio/")) {
    throw new AppError("VALIDATION_ERROR", "The uploaded file is not an audio file", 400);
  }
  if (!registered.uploadedAt) {
    await prisma.musicUpload.updateMany({
      where: { id: registered.id, uploadedAt: null },
      data: { uploadedAt: new Date() },
    });
  }
}
