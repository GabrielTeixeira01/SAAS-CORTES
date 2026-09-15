import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { CaptionLanguage } from "@clipforge/shared";
import { mergeTranscriptChunks, type AudioChunk, type TimedTranscript } from "@clipforge/video";
import type { WorkerEnv } from "../env.js";
import { PipelineError } from "../errors.js";
import { JsonProcess } from "./json-process.js";

const messageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("chunk"), offsetSeconds: z.number().finite().nonnegative(), response: z.unknown() }),
  z.object({ type: z.literal("complete"), device: z.string(), computeType: z.string() }),
  z.object({ type: z.literal("status"), phase: z.enum(["loading-model", "transcribing"]) }),
  z.object({ type: z.literal("progress"), phase: z.literal("transcribing"), ratio: z.number().finite().min(0).max(1) }),
  z.object({ type: z.literal("error"), message: z.string() }),
]);

export type TranscriptionProgress =
  | { phase: "loading-model" | "transcribing" }
  | { phase: "transcribing" | "translating"; ratio: number };

export class LocalTranscriptionService {
  private readonly process: JsonProcess;

  constructor(private readonly env: WorkerEnv) {
    this.process = new JsonProcess(env.PYTHON_PATH, [
      env.WHISPER_SCRIPT_PATH ?? fileURLToPath(new URL("../../python/transcribe.py", import.meta.url)),
      "--serve",
    ]);
  }

  close(): void { this.process.close(); }

  async transcribe(
    chunks: readonly AudioChunk[],
    onChunkComplete?: (completed: number, total: number) => Promise<void> | void,
    onProgress?: (progress: TranscriptionProgress) => Promise<void> | void,
    targetLanguage: CaptionLanguage = "pt",
    signal?: AbortSignal,
  ): Promise<TimedTranscript> {
    if (!chunks.length) throw new PipelineError("TRANSCRIPTION_WITHOUT_AUDIO_CHUNKS", "No audio chunks were provided");
    const responses: Array<{ offsetSeconds: number; response: unknown }> = [];
    let callbackError: unknown;
    try {
      await this.process.request({
        model: this.env.WHISPER_MODEL,
        device: this.env.WHISPER_DEVICE,
        computeType: this.env.WHISPER_COMPUTE_TYPE,
        task: targetLanguage === "en" ? "translate" : "transcribe",
        chunks: chunks.map(({ path, offsetSeconds, durationSeconds }) => ({ path, offsetSeconds, durationSeconds })),
      }, async (value) => {
        const message = messageSchema.parse(value);
        if (message.type === "error") throw new Error(message.message);
        if (message.type === "complete") return true;
        try {
          if (message.type === "chunk") {
            if (message.offsetSeconds !== chunks[responses.length]?.offsetSeconds) {
              throw new Error("Unexpected transcription chunk offset or duplicate chunk");
            }
            responses.push({ offsetSeconds: message.offsetSeconds, response: message.response });
            await onChunkComplete?.(responses.length, chunks.length);
          } else await onProgress?.(message);
        } catch (error) { callbackError = error; throw error; }
        return false;
      }, this.env.WHISPER_PROCESS_TIMEOUT_MS, signal);
    } catch (error) {
      if (callbackError) throw callbackError;
      signal?.throwIfAborted();
      throw new PipelineError("LOCAL_TRANSCRIPTION_FAILED", error instanceof Error ? error.message : "Transcription failed", true, error);
    }
    if (responses.length !== chunks.length) throw new PipelineError("LOCAL_TRANSCRIPTION_FAILED", "Transcription returned incomplete chunks", true);
    const transcript = mergeTranscriptChunks(responses);
    if (!transcript.words.length) throw new PipelineError("TRANSCRIPT_WITHOUT_WORDS", "faster-whisper returned no word-level timestamps");
    return transcript;
  }
}
