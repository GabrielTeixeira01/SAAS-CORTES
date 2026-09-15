import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import path from "node:path";
import { availableParallelism, totalmem } from "node:os";
import { performance } from "node:perf_hooks";
import { VideoTools, generateKaraokeAss, wordsForClip, runCommand } from "@clipforge/video";
import { LocalTranscriptionService } from "../apps/worker/src/services/transcription.js";
import { OllamaMomentDetectionService } from "../apps/worker/src/services/moment-detection.js";
import { trackFaces } from "../apps/worker/src/services/reframe.js";
import { currentRenderBudget } from "../apps/worker/src/resources.js";
import { loadWorkerEnv } from "../apps/worker/src/env.js";

const args = process.argv.slice(2);
const option = (name: string, fallback?: string) => {
  const index = args.indexOf(name);
  return index < 0 ? fallback : args[index + 1];
};
const input = option("--input");
if (!input) throw new Error("Use --input <video> [--seconds 30] [--runs 2] [--transcribe] [--analyze] [--track]");
const seconds = Number(option("--seconds", "30"));
const runs = Number(option("--runs", "2"));
if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 7200 || !Number.isInteger(runs) || runs < 1 || runs > 10) throw new Error("Invalid benchmark duration or runs");
if (args.includes("--analyze") && !args.includes("--transcribe")) throw new Error("--analyze requires --transcribe");
const env = loadWorkerEnv({ ...process.env, NODE_ENV: "development", OLLAMA_API_KEY: process.env.OLLAMA_API_KEY || "local-benchmark" });
const tools = new VideoTools({ ffmpegPath: env.FFMPEG_PATH, ffprobePath: env.FFPROBE_PATH });
const source = path.resolve(input);
const probe = await tools.probe(source);
const duration = Math.min(seconds, probe.durationSeconds);
if (args.includes("--analyze") && duration < 30) throw new Error("Analysis requires at least 30 seconds");
const artifactRoot = path.resolve("artifacts/benchmarks");
await mkdir(artifactRoot, { recursive: true });
const directory = await mkdtemp(path.join(artifactRoot, "video-"));
const service = new LocalTranscriptionService(env);
const budget = currentRenderBudget(env.RENDER_CONCURRENCY);
const results = [];
try {
  for (let run = 1; run <= runs; run++) {
    const start = performance.now();
    let mark = start;
    const stages: Record<string, number> = {};
    const elapsed = (stage: string) => { const now = performance.now(); stages[stage] = Math.round(now - mark); mark = now; };
    let transcript;
    if (args.includes("--transcribe")) {
      const chunks = await tools.extractAudioChunks({ inputPath: source, outputDirectory: path.join(directory, `audio-${run}`), durationSeconds: duration, chunkSeconds: env.AUDIO_CHUNK_SECONDS });
      elapsed("extractAudio");
      transcript = await service.transcribe(chunks, undefined, (progress) => {
        if (!("ratio" in progress)) console.info(JSON.stringify({ run, transcriptionPhase: progress.phase }));
      });
      elapsed("transcribe");
    }
    let startSeconds = 0;
    let endSeconds = Math.min(duration, 30);
    if (transcript && args.includes("--analyze")) {
      const moments = await new OllamaMomentDetectionService(env).selectViralMoments({ transcript, durationSeconds: duration, count: Math.min(5, Math.floor(duration / 30)) });
      if (!moments.length) throw new Error("Benchmark needs at least 30 seconds for analysis");
      startSeconds = moments[0]!.startTimestamp;
      endSeconds = moments[0]!.endTimestamp;
      elapsed("analyze");
    }
    const subtitlePath = path.join(directory, `captions-${run}.ass`);
    const words = transcript ? wordsForClip(transcript.words, startSeconds, endSeconds) : [{ word: "Teste de renderização", start: 0, end: Math.min(3, endSeconds - startSeconds) }];
    await writeFile(subtitlePath, generateKaraokeAss(words, { width: 1080, height: 1920 }), "utf8");
    const points = args.includes("--track") ? await trackFaces(env, { path: source, startSeconds, endSeconds, width: 1080, height: 1920 }, new AbortController().signal) : [];
    elapsed("prepareCaptionsAndTracking");
    const outputPath = path.join(directory, `clip-${run}.mp4`);
    await tools.renderVerticalClip({ inputPath: source, outputPath, subtitlePath, startSeconds, endSeconds, width: 1080, height: 1920, threads: budget.threads, crf: env.OUTPUT_CRF, preset: env.OUTPUT_PRESET, cropPoints: points });
    elapsed("render");
    const output = await tools.probe(outputPath);
    await runCommand(env.FFMPEG_PATH, ["-v", "error", "-i", outputPath, "-f", "null", "-"], { timeoutMs: 120000 });
    if (output.width !== 1080 || output.height !== 1920 || !output.hasAudio || Math.abs(output.durationSeconds - (endSeconds - startSeconds)) > 0.5) throw new Error("Output validation failed");
    elapsed("validate");
    const result = { run, sourceSeconds: duration, outputSeconds: output.durationSeconds, totalMs: Math.round(performance.now() - start), stagesMs: stages, trackingPoints: points.length, outputPath };
    results.push(result);
    console.info(JSON.stringify(result));
  }
} finally { service.close(); }
await writeFile(path.join(directory, "report.json"), JSON.stringify({ cpus: availableParallelism(), memoryBytes: totalmem(), budget, model: env.WHISPER_MODEL, preset: env.OUTPUT_PRESET, crf: env.OUTPUT_CRF, results }, null, 2));
console.info(`Report: ${path.join(directory, "report.json")}`);
