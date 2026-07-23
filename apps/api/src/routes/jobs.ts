import type { FastifyPluginAsync } from "fastify";
import { ProcessingJobStatus, prisma } from "@clipforge/database";
import { jobParamsSchema, paginationQuerySchema, projectParamsSchema } from "@clipforge/shared";
import { parseWith, requireCurrentUser } from "../lib/http.js";
import { findOwnedJob, findOwnedProject } from "../lib/ownership.js";
import { presentJob } from "../lib/presenters.js";

const terminalStatuses = new Set<ProcessingJobStatus>([
  ProcessingJobStatus.COMPLETED,
  ProcessingJobStatus.FAILED,
  ProcessingJobStatus.CANCELED,
]);

export const jobRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get("/jobs/:jobId", async (request, reply) => {
    const user = requireCurrentUser(request);
    const { jobId } = parseWith(jobParamsSchema, request.params);
    const job = await findOwnedJob(user.id, jobId);
    reply.header("cache-control", "no-store");
    if (!terminalStatuses.has(job.status)) reply.header("retry-after", "2");
    return { job: presentJob(job) };
  });

  fastify.get("/projects/:projectId/jobs", async (request) => {
    const user = requireCurrentUser(request);
    const { projectId } = parseWith(projectParamsSchema, request.params);
    const query = parseWith(paginationQuerySchema, request.query);
    await findOwnedProject(user.id, projectId);
    const jobs = await prisma.processingJob.findMany({
      where: { projectId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
    const hasMore = jobs.length > query.limit;
    const page = hasMore ? jobs.slice(0, query.limit) : jobs;
    return {
      jobs: page.map(presentJob),
      nextCursor: hasMore ? page.at(-1)?.id ?? null : null,
    };
  });
};
