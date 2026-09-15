import { performance } from "node:perf_hooks";

/** Structured durations can be aggregated from worker logs without transcripts. */
export class PipelineTimings {
  private readonly started = performance.now();
  private previous = this.started;
  private readonly stages: Record<string, number> = {};
  private sourceDurationSeconds?: number;
  constructor(private readonly costPerHourCents = 0) {}
  setSourceDuration(seconds: number): void {
    if (Number.isFinite(seconds) && seconds > 0) this.sourceDurationSeconds = seconds;
  }
  mark(stage: string): void {
    const now = performance.now();
    this.stages[stage] = Math.round(now - this.previous);
    this.previous = now;
  }
  finish(jobId: string, success: boolean): void {
    const totalMs = Math.round(performance.now() - this.started);
    const estimatedCostCents = (totalMs / 3_600_000) * this.costPerHourCents;
    const sourceMinutes = this.sourceDurationSeconds ? this.sourceDurationSeconds / 60 : undefined;
    console.info(JSON.stringify({
      event: "pipeline_timing",
      jobId,
      success,
      totalMs,
      stagesMs: this.stages,
      ...(sourceMinutes ? {
        sourceMinutes: Number(sourceMinutes.toFixed(2)),
        estimatedCostCents: Number(estimatedCostCents.toFixed(4)),
        estimatedCostPerSourceMinuteCents: Number((estimatedCostCents / sourceMinutes).toFixed(4)),
      } : {}),
    }));
  }
}
