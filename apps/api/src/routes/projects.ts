import type { FastifyPluginAsync } from "fastify";
import {
  ClipStatus,
  ProcessingJobStatus,
  ProjectStatus,
  VideoStatus,
  prisma,
} from "@clipforge/database";
import {
  AppError,
  createProjectSchema,
  paginationQuerySchema,
  projectParamsSchema,
  updateProjectSchema,
} from "@clipforge/shared";
import { parseWith, requireCurrentUser } from "../lib/http.js";
import { findOwnedProject } from "../lib/ownership.js";
import { presentProject, presentVideo } from "../lib/presenters.js";
import { storage } from "@clipforge/storage";
import { lockUserAdmission } from "../lib/admission.js";

export const projectRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.post("/", async (request, reply) => {
    const user = requireCurrentUser(request);
    const input = parseWith(createProjectSchema, request.body);
    const project = await prisma.project.create({
      data: {
        userId: user.id,
        name: input.name,
        ...(input.description !== undefined ? { description: input.description } : {}),
      },
      include: { _count: { select: { videos: true, clips: true } } },
    });
    return reply.code(201).send({ project: presentProject(project) });
  });

  fastify.get("/", async (request) => {
    const user = requireCurrentUser(request);
    const query = parseWith(paginationQuerySchema, request.query);
    const projects = await prisma.project.findMany({
      where: { userId: user.id, archivedAt: null },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
      include: {
        _count: { select: { videos: true, clips: true } },
        videos: {
          where: { status: VideoStatus.COMPLETED },
          orderBy: { processedAt: "desc" },
          take: 1,
          select: { processedAt: true, status: true },
        },
      },
    });
    const hasMore = projects.length > query.limit;
    const page = hasMore ? projects.slice(0, query.limit) : projects;
    return {
      projects: page.map(presentProject),
      nextCursor: hasMore ? page.at(-1)?.id ?? null : null,
    };
  });

  fastify.get("/:projectId", async (request) => {
    const user = requireCurrentUser(request);
    const { projectId } = parseWith(projectParamsSchema, request.params);
    await findOwnedProject(user.id, projectId);
    const project = await prisma.project.findUniqueOrThrow({
      where: { id: projectId },
      include: {
        _count: { select: { videos: true, clips: true } },
        videos: { orderBy: { createdAt: "desc" }, take: 50 },
      },
    });
    return {
      project: presentProject(project),
      videos: project.videos.map(presentVideo),
    };
  });

  fastify.patch("/:projectId", async (request) => {
    const user = requireCurrentUser(request);
    const { projectId } = parseWith(projectParamsSchema, request.params);
    const input = parseWith(updateProjectSchema, request.body);
    await findOwnedProject(user.id, projectId);
    const project = await prisma.project.update({
      where: { id: projectId },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
      },
      include: { _count: { select: { videos: true, clips: true } } },
    });
    return { project: presentProject(project) };
  });

  fastify.delete("/:projectId", async (request, reply) => {
    const user = requireCurrentUser(request);
    const { projectId } = parseWith(projectParamsSchema, request.params);
    const project = await prisma.project.findFirst({
      where: { id: projectId, userId: user.id },
      select: {
        archivedAt: true,
      },
    });
    // DELETE is intentionally idempotent so repeated clicks or retried HTTP
    // requests never turn a successful deletion into a visible error.
    if (!project) return reply.code(204).send();

    if (!project.archivedAt) {
      const now = new Date();
      await prisma.$transaction(async (transaction) => {
        await lockUserAdmission(transaction, user.id);
        const activeProject = await transaction.project.findFirst({
          where: { id: projectId, userId: user.id, archivedAt: null },
          select: { id: true },
        });
        if (!activeProject) return;
        await Promise.all([
          transaction.processingJob.updateMany({
          where: {
            projectId,
            status: {
              in: [
                ProcessingJobStatus.QUEUED,
                ProcessingJobStatus.ACTIVE,
                ProcessingJobStatus.RETRYING,
              ],
            },
          },
          data: {
            status: ProcessingJobStatus.CANCELED,
            canceledAt: now,
            finishedAt: now,
            progressDetail: "Projeto excluído pelo usuário",
          },
        }),
          transaction.video.updateMany({
          where: {
            projectId,
            status: {
              in: [
                VideoStatus.UPLOADING,
                VideoStatus.READY,
                VideoStatus.QUEUED,
                VideoStatus.PROCESSING,
              ],
            },
          },
          data: { status: VideoStatus.CANCELED },
        }),
          transaction.clip.updateMany({
          where: { projectId },
          data: { status: ClipStatus.CANCELED },
        }),
          transaction.project.update({
          where: { id: projectId },
          data: { status: ProjectStatus.ARCHIVED, archivedAt: now },
        }),
        ]);
      });
    }

    // Query object keys only after archiving under the user admission lock.
    // Upload issuance takes the same lock and verifies archivedAt, so objects
    // created by a request that won the race are included here.
    const storedProject = await prisma.project.findUnique({
      where: { id: projectId },
      select: {
        videos: {
          select: {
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
        },
        musicUploads: { select: { storageKey: true } },
      },
    });
    if (!storedProject) return reply.code(204).send();
    const keys = [
      ...storedProject.videos.flatMap((video) => [
        video.sourceStorageKey,
        video.transcriptStorageKey,
        ...video.clips.flatMap((clip) => [
          clip.outputStorageKey,
          clip.subtitleStorageKey,
          clip.thumbnailStorageKey,
        ]),
      ]),
      ...storedProject.musicUploads.map(({ storageKey }) => storageKey),
    ].filter((key): key is string => Boolean(key));

    const deletions = await Promise.allSettled(keys.map((key) => storage.deleteObject(key)));
    const failedDeletions = deletions.filter((result) => result.status === "rejected");
    if (failedDeletions.length > 0) {
      request.log.error(
        { projectId, failedObjectCount: failedDeletions.length },
        "Project storage cleanup was incomplete",
      );
      throw new AppError(
        "STORAGE_ERROR",
        "Project was archived, but storage cleanup is incomplete. Please retry deletion.",
        503,
      );
    }
    await prisma.$transaction([
      prisma.clip.updateMany({
        where: { projectId },
        data: {
          outputStorageKey: null,
          subtitleStorageKey: null,
          thumbnailStorageKey: null,
          outputSizeBytes: null,
          renderedAt: null,
        },
      }),
      prisma.video.updateMany({
        where: { projectId },
        data: {
          sourceStorageKey: null,
          sourceSizeBytes: null,
          transcriptStorageKey: null,
        },
      }),
      prisma.musicUpload.deleteMany({
        where: { projectId },
      }),
    ]);
    return reply.code(204).send();
  });
};
