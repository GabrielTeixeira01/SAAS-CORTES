import type { FastifyPluginAsync } from "fastify";
import { ProjectStatus, prisma } from "@clipforge/database";
import {
  createProjectSchema,
  paginationQuerySchema,
  projectParamsSchema,
  updateProjectSchema,
} from "@clipforge/shared";
import { parseWith, requireCurrentUser } from "../lib/http.js";
import { findOwnedProject } from "../lib/ownership.js";
import { presentProject, presentVideo } from "../lib/presenters.js";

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

  // Archive rather than deleting source media and generated clips synchronously.
  fastify.delete("/:projectId", async (request, reply) => {
    const user = requireCurrentUser(request);
    const { projectId } = parseWith(projectParamsSchema, request.params);
    await findOwnedProject(user.id, projectId);
    await prisma.project.update({
      where: { id: projectId },
      data: { status: ProjectStatus.ARCHIVED, archivedAt: new Date() },
    });
    return reply.code(204).send();
  });
};
