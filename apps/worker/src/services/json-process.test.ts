import { afterEach, describe, expect, it } from "vitest";
import { JsonProcess } from "./json-process.js";

const processes: JsonProcess[] = [];
function fixture() {
  const instance = new JsonProcess(process.execPath, ["-e", `
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const value = JSON.parse(line);
      if (value.crash) return process.exit(3);
      if (value.hang) return;
      console.log(JSON.stringify({ pid: process.pid, value }));
    });`]);
  processes.push(instance);
  return instance;
}
afterEach(() => processes.splice(0).forEach((instance) => instance.close()));

describe("resident process", () => {
  it("reuses one child and keeps concurrent requests isolated", async () => {
    const instance = fixture();
    const values: unknown[] = [];
    const collect = async (value: unknown) => { values.push(value); return true; };
    await Promise.all([instance.request({ id: 1 }, collect, 5000), instance.request({ id: 2 }, collect, 5000)]);
    const responses = values as Array<{ pid: number; value: { id: number } }>;
    expect(responses.map((item) => item.value.id)).toEqual([1, 2]);
    expect(responses[0]!.pid).toBe(responses[1]!.pid);
  });

  it("recovers after an unexpected exit", async () => {
    const instance = fixture();
    await expect(instance.request({ crash: true }, async () => true, 5000)).rejects.toThrow("exited");
    await expect(instance.request({}, async () => true, 5000)).resolves.toBeUndefined();
  });

  it("terminates a canceled request and can serve the next job", async () => {
    const instance = fixture();
    const abort = new AbortController();
    const request = instance.request({ hang: true }, async () => false, 5000, abort.signal);
    const rejected = expect(request).rejects.toMatchObject({ name: "AbortError" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    abort.abort();
    await rejected;
    await expect(instance.request({}, async () => true, 5000)).resolves.toBeUndefined();
  });

  it("recovers after a timeout", async () => {
    const instance = fixture();
    await expect(instance.request({ hang: true }, async () => false, 50)).rejects.toThrow("timed out");
    await expect(instance.request({}, async () => true, 5000)).resolves.toBeUndefined();
  });

  it("rejects a canceled queued job before the running request completes", async () => {
    const instance = fixture();
    const runningAbort = new AbortController();
    const queuedAbort = new AbortController();
    const running = instance.request({ hang: true }, async () => false, 5000, runningAbort.signal);
    const runningRejected = expect(running).rejects.toMatchObject({ name: "AbortError" });
    const queued = instance.request({}, async () => { throw new Error("Must not start"); }, 5000, queuedAbort.signal);
    const queuedRejected = expect(queued).rejects.toMatchObject({ name: "AbortError" });
    queuedAbort.abort();
    await queuedRejected;
    runningAbort.abort();
    await runningRejected;
    await expect(instance.request({}, async () => true, 5000)).resolves.toBeUndefined();
  });
});
