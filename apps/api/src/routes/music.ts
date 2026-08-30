import { randomUUID } from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import { prisma } from "@clipforge/database";
import { AppError } from "@clipforge/shared";
import { requestMusicUploadSchema, projectParamsSchema } from "@clipforge/shared";
import { buildMusicKey, storage } from "@clipforge/storage";
import { getEnv } from "../config/env.js";
import {
  assertStorageCapacity,
  assertUploadCapacity,
  lockUserAdmission,
} from "../lib/admission.js";
import { parseWith, requireVerifiedUser } from "../lib/http.js";
import { findOwnedProject } from "../lib/ownership.js";

export const musicRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.post("/projects/:projectId/music/upload-url", async (request, reply) => {
    const env = getEnv();
    const user = requireVerifiedUser(request);
    const { projectId } = parseWith(projectParamsSchema, request.params);
    const input = parseWith(requestMusicUploadSchema, request.body);
    await findOwnedProject(user.id, projectId);
    await Promise.all([
      assertUploadCapacity(user.id),
      assertStorageCapacity(user.id, input.sizeBytes),
    ]);

    const musicId = randomUUID();
    const key = buildMusicKey({
      userId: user.id,
      projectId,
      musicId,
      filename: input.filename,
    });
    const upload = await storage.createPresignedUpload({
      key,
      contentType: input.mimeType,
      contentLength: input.sizeBytes,
      expiresInSeconds: env.UPLOAD_URL_TTL_SECONDS,
    });
    await prisma.$transaction(async (transaction) => {
      await lockUserAdmission(transaction, user.id);
      const activeProject = await transaction.project.findFirst({
        where: { id: projectId, userId: user.id, archivedAt: null },
        select: { id: true },
      });
      if (!activeProject) throw new AppError("NOT_FOUND", "Project not found", 404);
      await assertUploadCapacity(user.id, transaction);
      await assertStorageCapacity(user.id, input.sizeBytes, transaction);
      await transaction.musicUpload.create({
        data: {
          id: musicId,
          projectId,
          storageKey: key,
          originalFilename: input.filename,
          mimeType: input.mimeType,
          sizeBytes: BigInt(input.sizeBytes),
        },
      });
    });
    return reply.code(201).send({
      music: {
        id: musicId,
        storageKey: key,
        filename: input.filename,
        mimeType: input.mimeType,
        sizeBytes: input.sizeBytes,
      },
      upload: {
        method: "PUT",
        url: upload.url,
        headers: upload.headers ?? { "content-type": input.mimeType },
        expiresAt: upload.expiresAt,
      },
    });
  });
};
