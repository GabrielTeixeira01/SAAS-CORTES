import { expect, it } from "vitest";
import { analysisFingerprint, readAnalysisCheckpoint } from "./analysis-checkpoint.js";

it("reuses only valid candidates for the same transcript and request", () => {
  const transcript = { text: "Speech", words: [], segments: [] };
  const fingerprint = analysisFingerprint(transcript, 500, 12);
  const candidate = { startTimestamp: 0, endTimestamp: 40, score: 80, title: "Title", hook: "Speech", justification: "A complete thought." };
  const raw = { analysis: { fingerprint, candidates: [candidate, { ...candidate, endTimestamp: 900 }] } };
  expect(readAnalysisCheckpoint(raw, fingerprint, 500)).toEqual([candidate]);
  expect(readAnalysisCheckpoint(raw, analysisFingerprint(transcript, 500, 5), 500)).toEqual([]);
  expect(readAnalysisCheckpoint(raw, analysisFingerprint({ ...transcript, text: "Other" }, 500, 12), 500)).toEqual([]);
});
