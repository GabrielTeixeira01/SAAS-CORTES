import type { ProcessingJob } from "@clipforge/database";
import { getVideoQueue } from "@clipforge/queue";
import { getEnv } from "../config/env.js";

export type QueueStatus = {
  position: number | null;
  estimatedWaitSeconds: number | null;
};

export async function queueStatusByJobId(
  jobs: ProcessingJob[],
): Promise<Map<string, QueueStatus>> {
  const result = new Map<string, QueueStatus>();
  const queuedIds = new Set(
    jobs
      .filter((job) => job.status === "QUEUED" || job.status === "RETRYING")
      .map((job) => job.queueJobId ?? job.id),
  );
  if (queuedIds.size === 0) return result;

  try {
    const queue = getVideoQueue();
    const [active, prioritized, waiting, delayed] = await Promise.all([
      queue.getJobs(["active"], 0, -1, true),
      queue.getJobs(["prioritized"], 0, -1, true),
      queue.getJobs(["waiting"], 0, -1, true),
      queue.getJobs(["delayed"], 0, -1, true),
    ]);
    const activeCount = active.length;
    const pending = [...prioritized, ...waiting, ...delayed];
    const env = getEnv();

    for (const job of jobs) {
      const queueJobId = job.queueJobId ?? job.id;
      if (!queuedIds.has(queueJobId)) continue;
      const index = pending.findIndex(
        (candidate) => candidate.id === queueJobId,
      );
      if (index < 0) {
        result.set(job.id, { position: null, estimatedWaitSeconds: null });
        continue;
      }
      const jobsAhead = activeCount + index;
      const position = jobsAhead + 1;
      const batchesAhead = Math.ceil(jobsAhead / env.QUEUE_WORKER_CONCURRENCY);
      result.set(job.id, {
        position,
        estimatedWaitSeconds: batchesAhead * env.QUEUE_ESTIMATED_JOB_SECONDS,
      });
    }
  } catch {
    for (const job of jobs) {
      result.set(job.id, { position: null, estimatedWaitSeconds: null });
    }
  }
  return result;
}
