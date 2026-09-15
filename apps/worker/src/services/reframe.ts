import { fileURLToPath } from "node:url";
import { z } from "zod";
import { runCommand, type CropPoint } from "@clipforge/video";
import type { WorkerEnv } from "../env.js";

const pointsSchema = z.array(z.object({
  time: z.number().finite().min(0).max(180),
  x: z.number().finite().min(0).max(1),
  y: z.number().finite().min(0).max(1),
})).max(46);

export async function trackFaces(env: WorkerEnv, input: {
  path: string; startSeconds: number; endSeconds: number; width: number; height: number;
}, signal: AbortSignal): Promise<CropPoint[]> {
  const result = await runCommand(env.PYTHON_PATH, [
    fileURLToPath(new URL("../../python/reframe.py", import.meta.url)), JSON.stringify(input),
  ], { signal, timeoutMs: 120_000, maxCaptureBytes: 32_000 });
  const points = pointsSchema.parse(JSON.parse(result.stdout));
  if (points.some((point, index) => index > 0 && point.time <= points[index - 1]!.time)) throw new Error("Invalid tracking order");
  return points;
}
