import { z } from "zod";
import type { TimedTranscript, TranscriptSegment, WordTimestamp } from "./types.js";

const wordSchema = z.object({
  word: z.string(),
  start: z.number().finite().nonnegative(),
  end: z.number().finite().nonnegative(),
});

const segmentSchema = z.object({
  id: z.number().optional(),
  text: z.string(),
  start: z.number().finite().nonnegative(),
  end: z.number().finite().nonnegative(),
  words: z.array(wordSchema).optional(),
});

const whisperResponseSchema = z.object({
  language: z.string().optional(),
  duration: z.number().finite().nonnegative().optional(),
  text: z.string().default(""),
  words: z.array(wordSchema).default([]),
  segments: z.array(segmentSchema).default([]),
});

export interface TranscriptChunk {
  offsetSeconds: number;
  response: unknown;
}

function normalizeWord(word: z.infer<typeof wordSchema>, offset: number): WordTimestamp | null {
  const text = word.word.replace(/\s+/g, " ").trim();
  if (!text || word.end < word.start) return null;
  return {
    word: text,
    start: word.start + offset,
    end: word.end + offset,
  };
}

function normalizeSegment(
  segment: z.infer<typeof segmentSchema>,
  offset: number,
): TranscriptSegment | null {
  const text = segment.text.replace(/\s+/g, " ").trim();
  if (!text || segment.end < segment.start) return null;
  const words = segment.words
    ?.map((word) => normalizeWord(word, offset))
    .filter((word): word is WordTimestamp => word !== null);
  return {
    ...(segment.id === undefined ? {} : { id: segment.id }),
    text,
    start: segment.start + offset,
    end: segment.end + offset,
    ...(words === undefined ? {} : { words }),
  };
}

export function normalizeWhisperResponse(response: unknown, offsetSeconds = 0): TimedTranscript {
  if (!Number.isFinite(offsetSeconds) || offsetSeconds < 0) {
    throw new Error("offsetSeconds must be a non-negative finite number");
  }
  const parsed = whisperResponseSchema.parse(response);
  const words = parsed.words
    .map((word) => normalizeWord(word, offsetSeconds))
    .filter((word): word is WordTimestamp => word !== null);
  const segments = parsed.segments
    .map((segment) => normalizeSegment(segment, offsetSeconds))
    .filter((segment): segment is TranscriptSegment => segment !== null);

  return {
    ...(parsed.language === undefined ? {} : { language: parsed.language }),
    ...(parsed.duration === undefined ? {} : { duration: parsed.duration + offsetSeconds }),
    text: parsed.text.replace(/\s+/g, " ").trim(),
    words,
    segments,
  };
}

/** Merges Whisper chunk responses and applies each chunk's global timeline offset. */
export function mergeTranscriptChunks(chunks: readonly TranscriptChunk[]): TimedTranscript {
  const normalized = [...chunks]
    .sort((a, b) => a.offsetSeconds - b.offsetSeconds)
    .map((chunk) => normalizeWhisperResponse(chunk.response, chunk.offsetSeconds));

  const words = normalized
    .flatMap((chunk) => chunk.words)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const segments = normalized
    .flatMap((chunk) => chunk.segments)
    .sort((a, b) => a.start - b.start || a.end - b.end);

  const language = normalized.find((chunk) => chunk.language)?.language;
  return {
    ...(language === undefined ? {} : { language }),
    duration: Math.max(
      0,
      ...normalized.map((chunk) => chunk.duration ?? 0),
      ...words.map((word) => word.end),
      ...segments.map((segment) => segment.end),
    ),
    text: normalized
      .map((chunk) => chunk.text)
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim(),
    words,
    segments,
  };
}

export function formatTimestamp(seconds: number): string {
  const milliseconds = Math.max(0, Math.round(seconds * 1_000));
  const hours = Math.floor(milliseconds / 3_600_000);
  const minutes = Math.floor((milliseconds % 3_600_000) / 60_000);
  const secs = Math.floor((milliseconds % 60_000) / 1_000);
  const millis = milliseconds % 1_000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(millis).padStart(3, "0")}`;
}

/** Formats timestamped segments for an LLM while preserving exact source boundaries. */
export function formatTranscriptForAnalysis(transcript: TimedTranscript): string {
  if (transcript.segments.length > 0) {
    return transcript.segments
      .map(
        (segment) =>
          `[${formatTimestamp(segment.start)} --> ${formatTimestamp(segment.end)}] ${segment.text}`,
      )
      .join("\n");
  }

  const lines: string[] = [];
  for (let index = 0; index < transcript.words.length; index += 20) {
    const words = transcript.words.slice(index, index + 20);
    if (words.length === 0) continue;
    lines.push(
      `[${formatTimestamp(words[0]!.start)} --> ${formatTimestamp(words.at(-1)!.end)}] ${words.map((word) => word.word).join(" ")}`,
    );
  }
  return lines.join("\n");
}

export function wordsForClip(
  words: readonly WordTimestamp[],
  startSeconds: number,
  endSeconds: number,
): WordTimestamp[] {
  if (startSeconds < 0 || endSeconds <= startSeconds) throw new Error("Invalid clip interval");
  return words
    .filter((word) => word.end > startSeconds && word.start < endSeconds)
    .map((word) => ({
      word: word.word,
      start: Math.max(0, word.start - startSeconds),
      end: Math.min(endSeconds - startSeconds, word.end - startSeconds),
    }))
    .filter((word) => word.end > word.start);
}
