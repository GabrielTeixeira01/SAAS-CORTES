import type { FastifyPluginAsync } from "fastify";
import {
  ClipStatus,
  ProcessingJobStatus,
  ProcessingJobType,
  VideoStatus,
  prisma,
  refundProcessingCredits,
} from "@clipforge/database";
import {
  jobParamsSchema,
  paginationQuerySchema,
  projectParamsSchema,
} from "@clipforge/shared";
import { parseWith, requireCurrentUser } from "../lib/http.js";
import { findOwnedJob, findOwnedProject } from "../lib/ownership.js";
import { presentJob } from "../lib/presenters.js";
import { queueStatusByJobId } from "../lib/queue-status.js";
import { cleanupCanceledArtifacts } from "../lib/canceled-cleanup.js";

const terminalStatuses = new Set<ProcessingJobStatus>([
  ProcessingJobStatus.COMPLETED,
  ProcessingJobStatus.FAILED,
  ProcessingJobStatus.CANCELED,
]);

export const jobRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get("/jobs/active", async (request, reply) => {
    const user = requireCurrentUser(request);
    const jobs = await prisma.processingJob.findMany({
      where: {
        project: { userId: user.id, archivedAt: null },
        status: {
          in: [
            ProcessingJobStatus.QUEUED,
            ProcessingJobStatus.ACTIVE,
            ProcessingJobStatus.RETRYING,
          ],
        },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 20,
    });
    reply.header("cache-control", "no-store");
    const queueStatuses = await queueStatusByJobId(jobs);
    return {
      jobs: jobs.map((job) => presentJob(job, queueStatuses.get(job.id))),
    };
  });

  fastify.get("/jobs/:jobId", async (request, reply) => {
    const user = requireCurrentUser(request);
    const { jobId } = parseWith(jobParamsSchema, request.params);
    const job = await findOwnedJob(user.id, jobId);
    reply.header("cache-control", "no-store");
    if (!terminalStatuses.has(job.status)) reply.header("retry-after", "2");
    const queueStatuses = await queueStatusByJobId([job]);
    return { job: presentJob(job, queueStatuses.get(job.id)) };
  });

  fastify.post("/jobs/:jobId/cancel", async (request) => {
    const user = requireCurrentUser(request);
    const { jobId } = parseWith(jobParamsSchema, request.params);
    const job = await findOwnedJob(user.id, jobId);
    const now = new Date();
    const outcome = await prisma.$transaction(async (transaction) => {
      const canceled = await transaction.processingJob.updateMany({
        where: {
          id: job.id,
          status: {
            in: [
              ProcessingJobStatus.QUEUED,
              ProcessingJobStatus.ACTIVE,
              ProcessingJobStatus.RETRYING,
            ],
          },
          canceledAt: null,
        },
        data: {
          status: ProcessingJobStatus.CANCELED,
          canceledAt: now,
          finishedAt: now,
          progressDetail: "Cancelado pelo usuário",
        },
      });

      if (
        canceled.count === 1 &&
        job.type === ProcessingJobType.FULL_PIPELINE
      ) {
        await transaction.video.updateMany({
          where: {
            id: job.videoId,
            status: { in: [VideoStatus.QUEUED, VideoStatus.PROCESSING] },
          },
          data: { status: VideoStatus.CANCELED },
        });
        await transaction.clip.updateMany({
          where: {
            processingJobId: job.id,
            status: {
              in: [
                ClipStatus.SUGGESTED,
                ClipStatus.QUEUED,
                ClipStatus.RENDERING,
              ],
            },
          },
          data: { status: ClipStatus.CANCELED },
        });
      }

      if (canceled.count === 1 && job.type === ProcessingJobType.CLIP_RENDER) {
        await transaction.clip.updateMany({
          where: {
            processingJobId: job.id,
            status: { in: [ClipStatus.QUEUED, ClipStatus.RENDERING] },
          },
          data: { status: ClipStatus.CANCELED },
        });
      }

      const current = await transaction.processingJob.findUniqueOrThrow({
        where: { id: job.id },
      });
      return { job: current, transitioned: canceled.count === 1 };
    });

    if (
      outcome.job.status === ProcessingJobStatus.CANCELED ||
      outcome.job.status === ProcessingJobStatus.FAILED
    ) {
      await refundProcessingCredits(outcome.job.id).catch((error) => {
        request.log.error(
          {
            err: error,
            jobId: outcome.job.id,
            transitioned: outcome.transitioned,
          },
          "Credit refund is pending worker reconciliation",
        );
      });
    }
    if (outcome.job.status === ProcessingJobStatus.CANCELED && outcome.transitioned) {
      await cleanupCanceledArtifacts(user.id).catch((error) => {
        request.log.warn({ err: error, jobId: outcome.job.id }, "Canceled artifact cleanup deferred");
      });
    }
    return { job: presentJob(outcome.job) };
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
    const queueStatuses = await queueStatusByJobId(page);
    return {
      jobs: page.map((job) => presentJob(job, queueStatuses.get(job.id))),
      nextCursor: hasMore ? (page.at(-1)?.id ?? null) : null,
    };
  });
};
