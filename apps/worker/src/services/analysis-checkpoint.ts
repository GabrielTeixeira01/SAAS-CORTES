import { createHash } from "node:crypto";
import { parseViralAnalysis, type TimedTranscript, type ViralMoment } from "@clipforge/video";

export function analysisFingerprint(transcript: TimedTranscript, duration: number, count: number): string {
  return createHash("sha256").update(JSON.stringify({ version: 1, transcript, duration, count })).digest("hex");
}

export function readAnalysisCheckpoint(raw: unknown, fingerprint: string, durationSeconds: number): ViralMoment[] {
  if (!raw || typeof raw !== "object" || !("analysis" in raw)) return [];
  const analysis = raw.analysis;
  if (!analysis || typeof analysis !== "object" || !("fingerprint" in analysis) ||
      analysis.fingerprint !== fingerprint || !("candidates" in analysis) || !Array.isArray(analysis.candidates)) return [];
  return analysis.candidates.slice(0, 500).flatMap((candidate) => {
    try { return parseViralAnalysis(JSON.stringify([candidate]), { videoDurationSeconds: durationSeconds, minimumMoments: 1, maximumMoments: 1 }); }
    catch { return []; }
  });
}
