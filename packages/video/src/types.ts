export interface WordTimestamp {
  word: string;
  start: number;
  end: number;
}

export interface TranscriptSegment {
  id?: number;
  text: string;
  start: number;
  end: number;
  words?: WordTimestamp[];
}

export interface TimedTranscript {
  language?: string;
  duration?: number;
  text: string;
  words: WordTimestamp[];
  segments: TranscriptSegment[];
}

export interface ViralMoment {
  startTimestamp: number;
  endTimestamp: number;
  score: number;
  justification: string;
  title?: string;
  hook?: string;
}

export interface MediaProbe {
  durationSeconds: number;
  width: number;
  height: number;
  frameRate: number | null;
  hasAudio: boolean;
  hasVideo: boolean;
  formatName?: string;
}

export interface AudioChunk {
  path: string;
  index: number;
  offsetSeconds: number;
  durationSeconds: number;
}
