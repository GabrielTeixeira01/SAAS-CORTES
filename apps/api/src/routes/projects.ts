import type { FastifyPluginAsync } from "fastify";
import { prisma } from "@clipforge/database";
import {
  createProjectSchema,
  paginationQuerySchema,
  projectParamsSchema,
  updateProjectSchema,
} from "@clipforge/shared";
import { parseWith, requireCurrentUser } from "../lib/http.js";
import { findOwnedProject } from "../lib/ownership.js";
import { presentProject, presentVideo } from "../lib/presenters.js";
import { storage } from "@clipforge/storage";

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
      include: { _count: { select: { videos: true, clips: true } } },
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
    await findOwnedProject(user.id, projectId);
    const project = await prisma.project.findUniqueOrThrow({
      where: { id: projectId },
      select: {
        videos: {
          select: {
            sourceStorageKey: true,
            transcriptStorageKey: true,
            clips: {
              select: { outputStorageKey: true, subtitleStorageKey: true, thumbnailStorageKey: true },
            },
          },
        },
      },
    });
    const keys = project.videos.flatMap((video) => [
      video.sourceStorageKey,
      video.transcriptStorageKey,
      ...video.clips.flatMap((clip) => [clip.outputStorageKey, clip.subtitleStorageKey, clip.thumbnailStorageKey]),
    ].filter((key): key is string => Boolean(key)));
    await Promise.allSettled(keys.map((key) => storage.deleteObject(key)));
    await prisma.project.delete({ where: { id: projectId } });
    return reply.code(204).send();
  });
};
