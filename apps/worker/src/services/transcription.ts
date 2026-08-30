import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { CaptionLanguage } from "@clipforge/shared";
import {
  mergeTranscriptChunks,
  type AudioChunk,
  type TimedTranscript,
} from "@clipforge/video";
import type { WorkerEnv } from "../env.js";
import { PipelineError } from "../errors.js";

const chunkMessageSchema = z.object({
  type: z.literal("chunk"),
  offsetSeconds: z.number().finite().nonnegative(),
  response: z.unknown(),
});

const completeMessageSchema = z.object({
  type: z.literal("complete"),
  device: z.string(),
  computeType: z.string(),
});

const statusMessageSchema = z.object({
  type: z.literal("status"),
  phase: z.enum(["loading-model", "transcribing"]),
});

const progressMessageSchema = z.object({
  type: z.literal("progress"),
  phase: z.literal("transcribing"),
  ratio: z.number().finite().min(0).max(1),
});

const bridgeMessageSchema = z.discriminatedUnion("type", [
  chunkMessageSchema,
  completeMessageSchema,
  statusMessageSchema,
  progressMessageSchema,
]);

export type TranscriptionProgress =
  | { phase: "loading-model" | "transcribing" }
  | { phase: "transcribing" | "translating"; ratio: number };

export interface TranscriptionProcessConfig {
  pythonPath: string;
  scriptPath: string;
  model: string;
  device: WorkerEnv["WHISPER_DEVICE"];
  computeType: WorkerEnv["WHISPER_COMPUTE_TYPE"];
  timeoutMs: number;
}

function defaultScriptPath(): string {
  return fileURLToPath(new URL("../../python/transcribe.py", import.meta.url));
}

export class LocalTranscriptionService {
  private readonly config: TranscriptionProcessConfig;

  constructor(env: WorkerEnv) {
    this.config = {
      pythonPath: env.PYTHON_PATH,
      scriptPath: env.WHISPER_SCRIPT_PATH ?? defaultScriptPath(),
      model: env.WHISPER_MODEL,
      device: env.WHISPER_DEVICE,
      computeType: env.WHISPER_COMPUTE_TYPE,
      timeoutMs: env.WHISPER_PROCESS_TIMEOUT_MS,
    };
  }

  async transcribe(
    chunks: readonly AudioChunk[],
    onChunkComplete?: (completed: number, total: number) => Promise<void> | void,
    onProgress?: (progress: TranscriptionProgress) => Promise<void> | void,
    targetLanguage: CaptionLanguage = "pt",
  ): Promise<TimedTranscript> {
    if (chunks.length === 0) {
      throw new PipelineError("TRANSCRIPTION_WITHOUT_AUDIO_CHUNKS", "No audio chunks were provided");
    }

    const responses: Array<{ offsetSeconds: number; response: unknown }> = [];
    const child = spawn(this.config.pythonPath, [this.config.scriptPath], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let stderr = "";
    let completedMessageReceived = false;
    let callbackChain = Promise.resolve();
    let callbackError: unknown;
    let parseError: unknown;

    const enqueueCallback = (callback: () => Promise<void> | void) => {
      callbackChain = callbackChain.then(callback).catch((error: unknown) => {
        callbackError ??= error;
        child.kill();
      });
    };

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr = `${stderr}${chunk}`.slice(-16_000);
    });

    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on("line", (line) => {
      if (parseError || callbackError || !line.trim()) return;
      try {
        const message = bridgeMessageSchema.parse(JSON.parse(line));
        if (message.type === "complete") {
          completedMessageReceived = true;
          return;
        }
        if (message.type === "status") {
          enqueueCallback(() => onProgress?.(message));
          return;
        }
        if (message.type === "progress") {
          enqueueCallback(() => onProgress?.(message));
          return;
        }
        responses.push({ offsetSeconds: message.offsetSeconds, response: message.response });
        const completedChunks = responses.length;
        enqueueCallback(() => onChunkComplete?.(completedChunks, chunks.length));
      } catch (error) {
        parseError = error;
        child.kill();
      }
    });

    const timeout = setTimeout(() => child.kill(), this.config.timeoutMs);
    timeout.unref();

    const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code, signal) => resolve({ code, signal }));
      },
    );

    child.stdin.end(
      JSON.stringify({
        model: this.config.model,
        device: this.config.device,
        computeType: this.config.computeType,
        task: targetLanguage === "en" ? "translate" : "transcribe",
        chunks: chunks.map((chunk) => ({
          path: chunk.path,
          offsetSeconds: chunk.offsetSeconds,
          durationSeconds: chunk.durationSeconds,
        })),
      }),
    );

    let result: { code: number | null; signal: NodeJS.Signals | null };
    try {
      result = await exit;
    } catch (error) {
      throw new PipelineError(
        "LOCAL_TRANSCRIPTION_PROCESS_FAILED",
        error instanceof Error ? error.message : "Could not start the local transcription process",
        false,
        error,
      );
    } finally {
      clearTimeout(timeout);
      lines.close();
    }
    await callbackChain;

    if (callbackError) throw callbackError;

    if (parseError) {
      throw new PipelineError(
        "INVALID_LOCAL_TRANSCRIPTION_RESPONSE",
        parseError instanceof Error ? parseError.message : "The local transcriber returned invalid JSON",
        false,
        parseError,
      );
    }
    if (result.code !== 0 || !completedMessageReceived || responses.length !== chunks.length) {
      const detail = stderr.trim().split(/\r?\n/).at(-1);
      throw new PipelineError(
        "LOCAL_TRANSCRIPTION_FAILED",
        detail || `Local transcription exited with code ${result.code ?? "unknown"}${result.signal ? ` (${result.signal})` : ""}`,
        true,
      );
    }

    const transcript = mergeTranscriptChunks(responses);
    if (transcript.words.length === 0) {
      throw new PipelineError(
        "TRANSCRIPT_WITHOUT_WORDS",
        "faster-whisper returned no word-level timestamps",
        false,
      );
    }
    return transcript;
  }
}
