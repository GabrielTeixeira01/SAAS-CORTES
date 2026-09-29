import type { FastifyPluginAsync } from "fastify";
import {
  ClipStatus,
  ProcessingJobStatus,
  ProjectStatus,
  VideoStatus,
  prisma,
} from "@clipforge/database";
import {
  createProjectSchema,
  paginationQuerySchema,
  projectParamsSchema,
  updateProjectSchema,
} from "@clipforge/shared";
import { parseWith, requireCurrentUser } from "../lib/http.js";
import { findOwnedProject } from "../lib/ownership.js";
import { presentProject, presentVideo } from "../lib/presenters.js";
import { enqueueDeleteProject } from "@clipforge/queue";
import { lockUserAdmission } from "../lib/admission.js";
import { z } from "zod";
import { cleanupCanceledArtifacts } from "../lib/canceled-cleanup.js";

const projectsQuerySchema = paginationQuerySchema.extend({
  search: z.string().trim().max(120).optional(),
});

export const projectRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.post("/cleanup-canceled", async (request) => {
    const user = requireCurrentUser(request);
    return { cleanup: await cleanupCanceledArtifacts(user.id) };
  });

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
    const query = parseWith(projectsQuerySchema, request.query);
    const projects = await prisma.project.findMany({
      where: {
        userId: user.id,
        archivedAt: null,
        // A project shell is created before a source is accepted. It is not a
        // library item until it has a non-canceled source, a clip, or music.
        // This also hides old empty shells left behind by prior cancellations.
        OR: [
          { videos: { some: { status: { not: VideoStatus.CANCELED } } } },
          { clips: { some: { status: { not: ClipStatus.CANCELED } } } },
          { musicUploads: { some: {} } },
        ],
        ...(query.search
          ? { name: { contains: query.search, mode: "insensitive" } }
          : {}),
      },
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
        videos: {
          where: { status: { not: VideoStatus.CANCELED } },
          orderBy: { createdAt: "desc" },
          take: 50,
        },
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

    await enqueueDeleteProject({
      jobId: `cleanup-${projectId}-${Date.now()}`,
      videoId: projectId,
      projectId,
      userId: user.id,
      cleanupRequestedAt: new Date().toISOString(),
    });
    return reply.code(202).send({ cleanup: "queued" });
  });
};
