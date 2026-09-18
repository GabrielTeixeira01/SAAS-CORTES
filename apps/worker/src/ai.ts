import {
  type AudioChunk,
  type TimedTranscript,
  type ViralMoment,
} from "@clipforge/video";
import type { CaptionLanguage } from "@clipforge/shared";
import type { WorkerEnv } from "./env.js";
import { OllamaMomentDetectionService } from "./services/moment-detection.js";
import { LocalTranscriptionService } from "./services/transcription.js";
import type { TranscriptionProgress } from "./services/transcription.js";
import { OllamaTranscriptTranslationService } from "./services/transcript-translation.js";

export class AiServices {
  private readonly transcription: LocalTranscriptionService;
  private readonly transcriptTranslation: OllamaTranscriptTranslationService;
  private readonly momentDetection: OllamaMomentDetectionService;

  constructor(env: WorkerEnv) {
    this.transcription = new LocalTranscriptionService(env);
    this.transcriptTranslation = new OllamaTranscriptTranslationService(env);
    this.momentDetection = new OllamaMomentDetectionService(env);
  }

  async transcribe(
    chunks: readonly AudioChunk[],
    targetLanguage: CaptionLanguage,
    onChunkComplete?: (completed: number, total: number) => Promise<void> | void,
    onProgress?: (progress: TranscriptionProgress) => Promise<void> | void,
    signal?: AbortSignal,
  ): Promise<TimedTranscript> {
    const transcript = await this.transcription.transcribe(
      chunks,
      onChunkComplete,
      onProgress,
      targetLanguage,
      signal,
    );
    if (targetLanguage === "en") return transcript;
    return await this.transcriptTranslation.translate(
      transcript,
      targetLanguage,
      async (ratio) => onProgress?.({ phase: "translating", ratio }),
      signal,
    );
  }

  async selectViralMoments(input: {
    signal?: AbortSignal;
    transcript: TimedTranscript;
    durationSeconds: number;
    count: number;
    initialCandidates?: ViralMoment[];
    onCheckpoint?: (candidates: ViralMoment[]) => Promise<void>;
  }): Promise<ViralMoment[]> {
    return await this.momentDetection.selectViralMoments(input);
  }

  close(): void { this.transcription.close(); }
}
