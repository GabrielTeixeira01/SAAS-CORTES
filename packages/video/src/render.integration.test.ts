import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { runCommand } from "./command.js";
import { VideoTools, type CropPoint } from "./ffmpeg.js";

const integration = process.env.RUN_FFMPEG_INTEGRATION_TESTS === "1" ? it : it.skip;
integration("renders manual and moving crops at the requested position with valid audio", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "clipforge-crop-"));
  const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
  const tools = new VideoTools({ ffmpegPath: ffmpeg, ffprobePath: process.env.FFPROBE_PATH || "ffprobe" });
  try {
    const source = path.join(directory, "source.mp4");
    await runCommand(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=red:s=640x360:d=2:r=25,drawbox=x=320:y=0:w=320:h=360:color=blue:t=fill", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-y", source]);
    const configurations: Array<{ points: CropPoint[]; time: string; channel: number }> = [
      { points: [{ time: 0, x: 0, y: 0.5 }], time: "0.2", channel: 0 },
      { points: [{ time: 0, x: 1, y: 0.5 }], time: "0.2", channel: 2 },
      { points: [{ time: 0, x: 0, y: 0.5 }, { time: 1, x: 1, y: 0.5 }], time: "1.2", channel: 2 },
      { points: Array.from({ length: 46 }, (_, i) => ({ time: i / 30, x: i / 45, y: 0.5 })), time: "1.8", channel: 2 },
    ];
    for (const [index, config] of configurations.entries()) {
      const output = path.join(directory, `output-${index}.mp4`);
      await tools.renderVerticalClip({ inputPath: source, outputPath: output, startSeconds: 0, endSeconds: 2,
        width: 180, height: 320, threads: 1, preset: "ultrafast", cropPoints: config.points });
      const probe = await tools.probe(output);
      expect(probe).toMatchObject({ width: 180, height: 320, hasVideo: true, hasAudio: true });
      expect(Math.abs(probe.durationSeconds - 2)).toBeLessThan(0.15);
      const pixel = path.join(directory, `pixel-${index}.rgb`);
      await runCommand(ffmpeg, ["-v", "error", "-ss", config.time, "-i", output, "-vf", "crop=2:2:88:158,scale=1:1", "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "-y", pixel]);
      const rgb = await readFile(pixel);
      expect(rgb[config.channel]).toBeGreaterThan(200);
      expect(rgb[config.channel === 0 ? 2 : 0]).toBeLessThan(40);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 60000);
