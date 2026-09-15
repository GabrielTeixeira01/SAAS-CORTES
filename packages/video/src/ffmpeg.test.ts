import { describe, expect, it } from "vitest";
import {
  assertOutputDimensions,
  resolveAudioMixFilter,
  resolveRenderFilter,
  resolveVideoEffectsFilters,
  resolveVerticalOutputDimensions,
  VideoTools,
} from "./ffmpeg.js";

describe("resolveVerticalOutputDimensions", () => {
  it("positions a manual crop and interpolates tracking points", () => {
    expect(resolveRenderFilter(1080, 1920, [{ time: 0, x: 1, y: 0 }])).toContain("x='(iw-ow)*(1.0000)'");
    const tracked = resolveRenderFilter(1080, 1920, [{ time: 0, x: 0, y: 0.5 }, { time: 4, x: 1, y: 0.5 }]);
    expect(tracked).toContain("if(lt(t,4.000)");
    expect(tracked).toContain("clip((t-0.000)/4.000,0,1)");
    expect(() => resolveRenderFilter(1080, 1920, [{ time: 0, x: NaN, y: 0.5 }])).toThrow("Invalid crop point");
  });
  it("keeps a valid Shorts canvas", () => {
    expect(resolveVerticalOutputDimensions(1080, 1920)).toEqual({ width: 1080, height: 1920 });
    expect(resolveVerticalOutputDimensions(720, 1280)).toEqual({ width: 720, height: 1280 });
  });

  it("keeps a requested horizontal canvas", () => {
    expect(resolveVerticalOutputDimensions(1920, 1080)).toEqual({ width: 1920, height: 1080 });
  });

  it("normalizes invalid clip settings to 1080x1920", () => {
    expect(resolveVerticalOutputDimensions(0, 0)).toEqual({ width: 1080, height: 1920 });
  });

  it.each([
    [1080, 1920],
    [1080, 1080],
    [1920, 1080],
    [1080, 1350],
  ])("fits the decoded video to an exact %ix%i canvas", (width, height) => {
    expect(resolveRenderFilter(width, height)).toBe(
      `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},setsar=1`,
    );
    expect(resolveRenderFilter(width, height)).not.toContain("transpose");
  });
});

describe("assertOutputDimensions", () => {
  const probe = {
    durationSeconds: 10,
    width: 1080,
    height: 1920,
    frameRate: 30,
    hasAudio: true,
    hasVideo: true,
  };

  it("accepts an exact output canvas", () => {
    expect(() => assertOutputDimensions(probe, 1080, 1920)).not.toThrow();
  });

  it("rejects missing video and dimension mismatches", () => {
    expect(() => assertOutputDimensions({ ...probe, hasVideo: false }, 1080, 1920))
      .toThrow("no video stream");
    expect(() => assertOutputDimensions(probe, 1920, 1080))
      .toThrow("do not match 1920x1080");
  });
});

describe("resolveAudioMixFilter", () => {
  it("mixes voice and music with automatic ducking", () => {
    const filter = resolveAudioMixFilter({
      durationSeconds: 30,
      musicVolume: 0.15,
      ducking: true,
    });
    expect(filter).toContain("volume=0.375");
    expect(filter).toContain("loudnorm=I=-16");
    expect(filter).toContain("sidechaincompress");
    expect(filter).toContain("[mixed]");
  });

  it("supports a stable mix without ducking and clamps volume", () => {
    const filter = resolveAudioMixFilter({
      durationSeconds: 10,
      musicVolume: 2,
      ducking: false,
    });
    expect(filter).toContain("volume=1.000");
    expect(filter).not.toContain("sidechaincompress");
  });

  it("trims and loops only the selected music interval", () => {
    const filter = resolveAudioMixFilter({
      durationSeconds: 30,
      musicVolume: 0.2,
      ducking: true,
      musicSelectionDurationSeconds: 8.5,
    });
    expect(filter).toContain("atrim=duration=8.500");
    expect(filter).toContain("aloop=loop=-1:size=408000");
  });
});

describe("resolveVideoEffectsFilters", () => {
  it("builds color, vignette and transition filters", () => {
    expect(resolveVideoEffectsFilters({
      brightness: 0.08,
      contrast: 1.2,
      saturation: 0.8,
      vignette: true,
      fadeInSeconds: 0.5,
      fadeOutSeconds: 1,
    }, 10)).toEqual([
      "eq=brightness=0.080:contrast=1.200:saturation=0.800",
      "vignette=PI/5",
      "fade=t=in:st=0:d=0.500",
      "fade=t=out:st=9.000:d=1.000",
    ]);
  });

  it("omits neutral effects", () => {
    expect(resolveVideoEffectsFilters({
      brightness: 0,
      contrast: 1,
      saturation: 1,
      vignette: false,
      fadeInSeconds: 0,
      fadeOutSeconds: 0,
    }, 20)).toEqual([]);
  });
});

describe("VideoTools caption rendering", () => {
  it("ships every required caption font", async () => {
    const tools = new VideoTools({
      runner: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
    });
    await expect(tools.assertAvailable()).resolves.toBeUndefined();
  });

  it("renders a clip without adding the ASS filter when captions are disabled", async () => {
    let receivedArgs: readonly string[] = [];
    const tools = new VideoTools({
      runner: async (_executable, args) => {
        receivedArgs = args;
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    });
    await tools.renderVerticalClip({
      inputPath: "source.mp4",
      outputPath: "output.mp4",
      startSeconds: 0,
      endSeconds: 10,
    });
    const filterIndex = receivedArgs.indexOf("-vf");
    expect(receivedArgs[filterIndex + 1]).toBe(
      "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1",
    );
    expect(receivedArgs.join(" ")).not.toContain("ass=filename");
  });

  it("passes the selected music interval to the mix and loops that interval", async () => {
    let receivedArgs: readonly string[] = [];
    const tools = new VideoTools({
      runner: async (_executable, args) => {
        receivedArgs = args;
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    });
    await tools.renderVerticalClip({
      inputPath: "source.mp4",
      outputPath: "output.mp4",
      startSeconds: 0,
      endSeconds: 20,
      musicPath: "music.mp3",
      musicStartSeconds: 9.5,
      musicEndSeconds: 17,
    });
    expect(receivedArgs).not.toContain("-stream_loop");
    expect(receivedArgs.join(" ")).toContain("-ss 9.500 -i music.mp3");
    expect(receivedArgs.join(" ")).toContain("atrim=duration=7.500");
    expect(receivedArgs.join(" ")).toContain("aloop=loop=-1:size=360000");
  });
});

describe("VideoTools.extractAudioChunks", () => {
  it("extracts only the selected processing window and keeps absolute offsets", async () => {
    const calls: Array<{ executable: string; args: readonly string[] }> = [];
    const tools = new VideoTools({
      runner: async (executable, args) => {
        calls.push({ executable, args });
        if (executable.includes("ffprobe")) {
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              format: { duration: "120" },
              streams: [{ codec_type: "audio", duration: "120" }],
            }),
            stderr: "",
          };
        }
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    });

    const directory = await import("node:fs/promises").then(async ({ mkdtemp, writeFile }) => {
      const value = await mkdtemp(`${process.env.TEMP ?? "."}/clipforge-audio-`);
      await writeFile(`${value}/audio-0000.mp3`, "test");
      return value;
    });
    try {
      const chunks = await tools.extractAudioChunks({
        inputPath: "source.mp4",
        outputDirectory: directory,
        chunkSeconds: 120,
        startSeconds: 90,
        durationSeconds: 180,
      });
      const ffmpegArgs = calls[0]?.args ?? [];
      expect(ffmpegArgs.slice(ffmpegArgs.indexOf("-ss"), ffmpegArgs.indexOf("-ss") + 2))
        .toEqual(["-ss", "90.000"]);
      expect(ffmpegArgs.slice(ffmpegArgs.indexOf("-t"), ffmpegArgs.indexOf("-t") + 2))
        .toEqual(["-t", "180.000"]);
      expect(chunks[0]?.offsetSeconds).toBe(90);
    } finally {
      await import("node:fs/promises").then(({ rm }) => rm(directory, { recursive: true, force: true }));
    }
  });
});
