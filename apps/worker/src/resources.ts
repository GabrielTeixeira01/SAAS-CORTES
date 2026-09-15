import { availableParallelism, totalmem } from "node:os";
import { readFileSync } from "node:fs";

function quotaCpus(): number {
  try {
    const [quota, period] = readFileSync("/sys/fs/cgroup/cpu.max", "utf8").trim().split(/\s+/).map(Number);
    if (quota && period && Number.isFinite(quota)) return Math.max(1, Math.floor(quota / period));
  } catch { /* Outside a cgroup v2 container. */ }
  return availableParallelism();
}

export function renderBudget(requested: number, cpus: number, memoryBytes: number) {
  const gib = 1024 ** 3;
  const concurrency = Math.max(1, Math.min(requested, Math.floor(cpus / 2), Math.floor((memoryBytes - gib) / (1.5 * gib))));
  return { concurrency, threads: Math.max(1, Math.min(4, Math.floor(cpus / concurrency))) };
}

export function currentRenderBudget(requested: number) {
  const constrained = process.constrainedMemory?.() || totalmem();
  return renderBudget(requested, Math.min(availableParallelism(), quotaCpus()), Math.min(totalmem(), constrained));
}

/** One shared pool for full pipelines AND individual exports in this worker. */
export class RenderPool {
  readonly budget;
  private running = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(requested: number) { this.budget = currentRenderBudget(requested); }

  async run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const abort = () => {
        const index = this.waiting.indexOf(start);
        if (index >= 0) this.waiting.splice(index, 1);
        reject(new DOMException("Render canceled while waiting", "AbortError"));
      };
      const start = () => {
        signal?.removeEventListener("abort", abort);
        this.running++;
        resolve();
      };
      signal?.addEventListener("abort", abort, { once: true });
      this.waiting.push(start);
      this.pump();
    });
    try { signal?.throwIfAborted(); return await task(); }
    finally { this.running--; this.pump(); }
  }

  private pump(): void {
    // Start one at a time when memory is tight; never evict an active encode.
    const free = process.availableMemory?.() ?? totalmem();
    const limit = free < 2 * 1024 ** 3 ? 1 : this.budget.concurrency;
    while (this.running < limit && this.waiting.length) this.waiting.shift()!();
  }
}
