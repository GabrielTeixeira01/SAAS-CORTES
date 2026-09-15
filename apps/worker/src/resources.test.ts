import { describe, expect, it } from "vitest";
import { RenderPool, renderBudget } from "./resources.js";

describe("render resources", () => {
  it("bounds concurrency by both CPU and memory", () => {
    expect(renderBudget(4, 2, 8 * 1024 ** 3).concurrency).toBe(1);
    expect(renderBudget(4, 16, 3 * 1024 ** 3).concurrency).toBe(1);
    expect(renderBudget(4, 8, 16 * 1024 ** 3)).toEqual({ concurrency: 4, threads: 2 });
    expect(renderBudget(2, 1, 1024 ** 3)).toEqual({ concurrency: 1, threads: 1 });
  });
  it("serializes jobs across callers and releases capacity after failure", async () => {
    const pool = new RenderPool(1);
    let active = 0;
    let maximum = 0;
    const task = () => pool.run(async () => {
      active++;
      maximum = Math.max(maximum, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active--;
      throw new Error("encode failed");
    });
    await Promise.allSettled([task(), task(), task()]);
    expect(maximum).toBe(1);
    await expect(pool.run(async () => "next")).resolves.toBe("next");
  });
});
