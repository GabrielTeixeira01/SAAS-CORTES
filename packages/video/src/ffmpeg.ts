import { access, mkdir, readdir } from "node:fs/promises";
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

export interface CropPoint { time: number; x: number; y: number }

function cropPosition(points: readonly CropPoint[], axis: "x" | "y"): string {
  const clean = points.map((point) => {
    if (!Number.isFinite(point.time) || point.time < 0 || !Number.isFinite(point[axis])) throw new Error("Invalid crop point");
    return { time: point.time, value: Math.max(0, Math.min(1, point[axis])) };
  }).sort((a, b) => a.time - b.time);
  let expression = clean.at(-1)!.value.toFixed(4);
  for (let i = clean.length - 2; i >= 0; i--) {
    const a = clean[i]!;
    const b = clean[i + 1]!;
    if (b.time === a.time) continue;
    expression = `if(lt(t,${b.time.toFixed(3)}),${a.value.toFixed(4)}+(${(b.value - a.value).toFixed(4)})*clip((t-${a.time.toFixed(3)})/${(b.time - a.time).toFixed(3)},0,1),${expression})`;
  }
  return expression;
}

export function resolveRenderFilter(
  outputWidth: number,
  outputHeight: number,
  points: readonly CropPoint[] = [],
): string {
  if (points.length > 46) throw new Error("Too many crop points");
  return [
    `scale=${outputWidth}:${outputHeight}:force_original_aspect_ratio=increase`,
    ...(points.length ? ["scale=ceil(iw*1.1/2)*2:ceil(ih*1.1/2)*2"] : []),
    `crop=${outputWidth}:${outputHeight}${points.length ? `:x='(iw-ow)*(${cropPosition(points, "x")})':y='(ih-oh)*(${cropPosition(points, "y")})'` : ""}`,
    "setsar=1",
  ].join(",");
}

export function assertOutputDimensions(
  probe: MediaProbe,
  expectedWidth: number,
  expectedHeight: number,
): void {
  if (!probe.hasVideo) throw new Error("Rendered output has no video stream");
  if (probe.width !== expectedWidth || probe.height !== expectedHeight) {
    throw new Error(
      `Rendered output dimensions ${probe.width}x${probe.height} do not match ${expectedWidth}x${expectedHeight}`,
    );
  }
}

export interface RenderVideoEffects {
  brightness: number;
  contrast: number;
  saturation: number;
  vignette: boolean;
  fadeInSeconds: number;
  fadeOutSeconds: number;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

export function resolveVideoEffectsFilters(
  effects: RenderVideoEffects | undefined,
  durationSeconds: number,
): string[] {
  if (!effects) return [];

  const filters: string[] = [];
  const brightness = clamp(effects.brightness, -0.25, 0.25);
  const contrast = clamp(effects.contrast, 0.5, 1.5);
  const saturation = clamp(effects.saturation, 0, 2);
  if (brightness !== 0 || contrast !== 1 || saturation !== 1) {
    filters.push(
      `eq=brightness=${brightness.toFixed(3)}:contrast=${contrast.toFixed(3)}:saturation=${saturation.toFixed(3)}`,
    );
  }
  if (effects.vignette) filters.push("vignette=PI/5");

  const fadeIn = clamp(effects.fadeInSeconds, 0, Math.min(2, durationSeconds / 2));
  const fadeOut = clamp(effects.fadeOutSeconds, 0, Math.min(2, durationSeconds / 2));
  if (fadeIn > 0) filters.push(`fade=t=in:st=0:d=${fadeIn.toFixed(3)}`);
  if (fadeOut > 0) {
    filters.push(
      `fade=t=out:st=${Math.max(0, durationSeconds - fadeOut).toFixed(3)}:d=${fadeOut.toFixed(3)}`,
    );
  }
  return filters;
}

export function resolveAudioMixFilter(input: {
  durationSeconds: number;
  musicVolume: number;
  ducking: boolean;
  musicSelectionDurationSeconds?: number;
}): string {
  // The editor previews the background track on a 0-50% mix scale, where
  // 50% represents full music gain. Apply that same curve to the exported
  // audio so the rendered result matches what the user heard in the editor.
  const volume = Math.min(1, Math.max(0, input.musicVolume * 2.5));
  const fadeOutStart = Math.max(0, input.durationSeconds - 0.8);
  const selectionDuration = input.musicSelectionDurationSeconds;
  const musicSource = selectionDuration === undefined
    ? "aresample=async=1:first_pts=0,loudnorm=I=-16:LRA=7:TP=-1.5"
    : `aresample=48000,atrim=duration=${selectionDuration.toFixed(3)},asetpts=PTS-STARTPTS,loudnorm=I=-16:LRA=7:TP=-1.5,aloop=loop=-1:size=${Math.max(1, Math.ceil(selectionDuration * 48_000))}`;
  const music = `[1:a:0]${musicSource},volume=${volume.toFixed(3)},afade=t=in:st=0:d=0.35,afade=t=out:st=${fadeOutStart.toFixed(3)}:d=0.8[music]`;
  if (!input.ducking) {
    return `[0:a:0]aresample=async=1:first_pts=0[voice];${music};[voice][music]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[mixed]`;
  }
  return `[0:a:0]aresample=async=1:first_pts=0,asplit=2[voice][sidechain];${music};[music][sidechain]sidechaincompress=threshold=0.04:ratio=5:attack=20:release=400[ducked];[voice][ducked]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[mixed]`;
}

export interface VideoToolsOptions {
  ffmpegPath?: string;
  ffprobePath?: string;
  fontsDirectory?: string;
  runner?: CommandRunner;
}

const defaultFontsDirectory = fileURLToPath(new URL("../assets/fonts", import.meta.url));
const requiredCaptionFontFiles = [
  "Montserrat-Black.ttf",
  "Montserrat-Variable.ttf",
  "Roboto-Variable.ttf",
] as const;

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
      ...requiredCaptionFontFiles.map(async (filename) => {
        try {
          await access(path.join(this.fontsDirectory, filename));
        } catch (error) {
          throw new Error(`Required caption font is missing: ${filename}`, { cause: error });
        }
      }),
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
    startSeconds?: number;
    durationSeconds?: number;
    signal?: AbortSignal;
  }): Promise<AudioChunk[]> {
    const chunkSeconds = input.chunkSeconds ?? 900;
    if (!Number.isFinite(chunkSeconds) || chunkSeconds < 60) {
      throw new Error("chunkSeconds must be at least 60 seconds");
    }
    const startSeconds = input.startSeconds ?? 0;
    if (!Number.isFinite(startSeconds) || startSeconds < 0) {
      throw new Error("startSeconds must be zero or greater");
    }
    if (
      input.durationSeconds !== undefined &&
      (!Number.isFinite(input.durationSeconds) || input.durationSeconds <= 0)
    ) {
      throw new Error("durationSeconds must be positive");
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
        ...(startSeconds > 0 ? ["-ss", startSeconds.toFixed(3)] : []),
        "-i",
        input.inputPath,
        ...(input.durationSeconds !== undefined
          ? ["-t", input.durationSeconds.toFixed(3)]
          : []),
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
          offsetSeconds: startSeconds + index * chunkSeconds,
          durationSeconds: probe.durationSeconds,
        };
      }),
    );
  }

  async renderVerticalClip(input: {
    inputPath: string;
    outputPath: string;
    subtitlePath?: string;
    startSeconds: number;
    endSeconds: number;
    width?: number;
    height?: number;
    crf?: number;
    preset?: string;
    threads?: number;
    cropPoints?: readonly CropPoint[];
    musicPath?: string;
    musicVolume?: number;
    musicStartSeconds?: number;
    musicEndSeconds?: number | null;
    musicDucking?: boolean;
    effects?: RenderVideoEffects;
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
    const fontsDirectory = escapeFfmpegFilterPath(path.resolve(this.fontsDirectory));
    const filter = [
      resolveRenderFilter(width, height, input.cropPoints),
      ...resolveVideoEffectsFilters(input.effects, duration),
      ...(input.subtitlePath
        ? [`ass=filename=${escapeFfmpegFilterPath(path.resolve(input.subtitlePath))}:fontsdir=${fontsDirectory}`]
        : []),
    ].join(",");

    let progressBuffer = "";
    const musicStartSeconds = Math.max(0, input.musicStartSeconds ?? 0);
    const musicEndSeconds = input.musicEndSeconds ?? null;
    const musicSelectionDurationSeconds = musicEndSeconds === null
      ? undefined
      : Math.max(0.001, musicEndSeconds - musicStartSeconds);
    const musicInput = input.musicPath
      ? musicSelectionDurationSeconds === undefined
        ? [
            "-stream_loop",
            "-1",
            "-ss",
            musicStartSeconds.toFixed(3),
            "-i",
            input.musicPath,
          ]
        : [
            "-ss",
            musicStartSeconds.toFixed(3),
            "-i",
            input.musicPath,
          ]
      : [];
    const audioOutput = input.musicPath
      ? [
          "-filter_complex",
          resolveAudioMixFilter({
            durationSeconds: duration,
            musicVolume: input.musicVolume ?? 0.15,
            ducking: input.musicDucking ?? true,
            ...(musicSelectionDurationSeconds === undefined
              ? {}
              : { musicSelectionDurationSeconds }),
          }),
          "-map",
          "[mixed]",
        ]
      : ["-map", "0:a:0?"];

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
        ...(input.threads ? ["-threads", String(Math.max(1, Math.floor(input.threads)))] : []),
        "-i",
        input.inputPath,
        ...musicInput,
        "-t",
        duration.toFixed(3),
        "-map",
        "0:v:0",
        ...audioOutput,
        "-vf",
        filter,
        "-c:v",
        "libx264",
        ...(input.threads ? ["-threads", String(Math.max(1, Math.floor(input.threads))), "-filter_threads", "1", "-filter_complex_threads", "1"] : []),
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
