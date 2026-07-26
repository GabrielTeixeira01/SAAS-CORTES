import { mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { runCommand, type CommandRunner } from "./command.js";
import type { AudioChunk, MediaProbe } from "./types.js";

const probeSchema = z.object({
  format: z
    .object({
      duration: z.string().optional(),
      format_name: z.string().optional(),
    })
    .optional(),
  streams: z.array(
    z.object({
      codec_type: z.string().optional(),
      width: z.number().optional(),
      height: z.number().optional(),
      duration: z.string().optional(),
      avg_frame_rate: z.string().optional(),
      r_frame_rate: z.string().optional(),
    }),
  ),
});

function positiveNumber(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function parseFrameRate(value: string | undefined): number | null {
  if (!value || value === "0/0") return null;
  const [numeratorText, denominatorText] = value.split("/");
  if (numeratorText === undefined) return null;
  const numerator = Number(numeratorText);
  const denominator = denominatorText === undefined ? 1 : Number(denominatorText);
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) {
    return null;
  }
  const parsed = numerator / denominator;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function parseFfprobeJson(raw: string): MediaProbe {
  const parsed = probeSchema.parse(JSON.parse(raw));
  const video = parsed.streams.find((stream) => stream.codec_type === "video");
  const audio = parsed.streams.find((stream) => stream.codec_type === "audio");
  const streamDuration = parsed.streams
    .map((stream) => positiveNumber(stream.duration))
    .find((duration): duration is number => duration !== null);
  const durationSeconds = positiveNumber(parsed.format?.duration) ?? streamDuration;

  if (!durationSeconds) throw new Error("ffprobe did not report a valid duration");

  return {
    durationSeconds,
    width: video?.width ?? 0,
    height: video?.height ?? 0,
    frameRate: parseFrameRate(video?.avg_frame_rate ?? video?.r_frame_rate),
    hasAudio: Boolean(audio),
    hasVideo: Boolean(video),
    ...(parsed.format?.format_name ? { formatName: parsed.format.format_name } : {}),
  };
}

const DEFAULT_VERTICAL_WIDTH = 1080;
const DEFAULT_VERTICAL_HEIGHT = 1920;

export function resolveVerticalOutputDimensions(
  width: number,
  height: number,
): { width: number; height: number } {
  if (
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width > 0 &&
    height > 0
  ) {
    return { width, height };
  }

  return { width: DEFAULT_VERTICAL_WIDTH, height: DEFAULT_VERTICAL_HEIGHT };
}

export function resolveRenderFilter(
  outputWidth: number,
  outputHeight: number,
): string {
  return [
    `scale=${outputWidth}:${outputHeight}:force_original_aspect_ratio=increase`,
    `crop=${outputWidth}:${outputHeight}`,
    "setsar=1",
  ].join(",");
}

export interface VideoToolsOptions {
  ffmpegPath?: string;
  ffprobePath?: string;
  fontsDirectory?: string;
  runner?: CommandRunner;
}

const defaultFontsDirectory = fileURLToPath(new URL("../assets/fonts", import.meta.url));

export class VideoTools {
  private readonly ffmpegPath: string;
  private readonly ffprobePath: string;
  private readonly fontsDirectory: string;
  private readonly runner: CommandRunner;

  constructor(options: VideoToolsOptions = {}) {
    this.ffmpegPath = options.ffmpegPath ?? "ffmpeg";
    this.ffprobePath = options.ffprobePath ?? "ffprobe";
    this.fontsDirectory = options.fontsDirectory ?? defaultFontsDirectory;
    this.runner = options.runner ?? runCommand;
  }

  async assertAvailable(): Promise<void> {
    await Promise.all([
      this.runner(this.ffmpegPath, ["-version"], { timeoutMs: 15_000 }),
      this.runner(this.ffprobePath, ["-version"], { timeoutMs: 15_000 }),
    ]);
  }

  async probe(inputPath: string, signal?: AbortSignal): Promise<MediaProbe> {
    const result = await this.runner(
      this.ffprobePath,
      ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", inputPath],
      { ...(signal ? { signal } : {}), timeoutMs: 60_000 },
    );
    return parseFfprobeJson(result.stdout);
  }

  async extractAudioChunks(input: {
    inputPath: string;
    outputDirectory: string;
    chunkSeconds?: number;
    signal?: AbortSignal;
  }): Promise<AudioChunk[]> {
    const chunkSeconds = input.chunkSeconds ?? 900;
    if (!Number.isFinite(chunkSeconds) || chunkSeconds < 60) {
      throw new Error("chunkSeconds must be at least 60 seconds");
    }

    await mkdir(input.outputDirectory, { recursive: true });
    const pattern = path.join(input.outputDirectory, "audio-%04d.mp3");
    await this.runner(
      this.ffmpegPath,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostdin",
        "-y",
        "-i",
        input.inputPath,
        "-map",
        "0:a:0",
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "libmp3lame",
        "-b:a",
        "48k",
        "-f",
        "segment",
        "-segment_time",
        String(chunkSeconds),
        "-reset_timestamps",
        "1",
        pattern,
      ],
      { ...(input.signal ? { signal: input.signal } : {}), timeoutMs: 6 * 60 * 60 * 1_000 },
    );

    const names = (await readdir(input.outputDirectory))
      .filter((name) => /^audio-\d{4}\.mp3$/.test(name))
      .sort();
    if (names.length === 0) throw new Error("FFmpeg produced no audio chunks");

    return await Promise.all(
      names.map(async (name, index) => {
        const chunkPath = path.join(input.outputDirectory, name);
        const probe = await this.probe(chunkPath, input.signal);
        return {
          path: chunkPath,
          index,
          offsetSeconds: index * chunkSeconds,
          durationSeconds: probe.durationSeconds,
        };
      }),
    );
  }

  async renderVerticalClip(input: {
    inputPath: string;
    outputPath: string;
    subtitlePath: string;
    startSeconds: number;
    endSeconds: number;
    width?: number;
    height?: number;
    crf?: number;
    preset?: string;
    signal?: AbortSignal;
    onProgress?: (ratio: number) => void;
  }): Promise<void> {
    const duration = input.endSeconds - input.startSeconds;
    if (input.startSeconds < 0 || !Number.isFinite(duration) || duration <= 0) {
      throw new Error("Invalid clip timestamps");
    }

    const { width, height } = resolveVerticalOutputDimensions(
      input.width ?? DEFAULT_VERTICAL_WIDTH,
      input.height ?? DEFAULT_VERTICAL_HEIGHT,
    );
    const subtitle = escapeFfmpegFilterPath(path.resolve(input.subtitlePath));
    const fontsDirectory = escapeFfmpegFilterPath(path.resolve(this.fontsDirectory));
    const filter = [
      resolveRenderFilter(width, height),
      `ass=filename=${subtitle}:fontsdir=${fontsDirectory}`,
    ].join(",");

    let progressBuffer = "";
    await this.runner(
      this.ffmpegPath,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostdin",
        "-y",
        "-ss",
        input.startSeconds.toFixed(3),
        "-i",
        input.inputPath,
        "-t",
        duration.toFixed(3),
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        "-vf",
        filter,
        "-c:v",
        "libx264",
        "-preset",
        input.preset ?? "medium",
        "-crf",
        String(input.crf ?? 20),
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "160k",
        "-movflags",
        "+faststart",
        "-progress",
        "pipe:1",
        input.outputPath,
      ],
      {
        ...(input.signal ? { signal: input.signal } : {}),
        timeoutMs: 8 * 60 * 60 * 1_000,
        onStdout: (chunk) => {
          progressBuffer += chunk;
          const lines = progressBuffer.split(/\r?\n/);
          progressBuffer = lines.pop() ?? "";
          for (const line of lines) {
            const match = /^(?:out_time_ms|out_time_us)=(\d+)$/.exec(line);
            if (match) {
              const seconds = Number(match[1]) / 1_000_000;
              input.onProgress?.(Math.min(1, Math.max(0, seconds / duration)));
            }
          }
        },
      },
    );
    input.onProgress?.(1);
  }
}

/** Escapes a filename for libavfilter's nested ASS filename parser. */
export function escapeFfmpegFilterPath(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const escaped = normalized
    .replace(/\\/g, "\\\\")
    .replace(/:/g, "\\:")
    .replace(/'/g, "'\\''")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
  return `'${escaped}'`;
}
