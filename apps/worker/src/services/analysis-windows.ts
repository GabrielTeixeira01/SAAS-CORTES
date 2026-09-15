import type { TimedTranscript, ViralMoment } from "@clipforge/video";

/** Retain whole transcript segments and overlap boundaries by up to 90 s. */
export function analysisWindows(transcript: TimedTranscript, maxSeconds = 900, maxCharacters = 18000): TimedTranscript[] {
  const segments = transcript.segments.length ? transcript.segments : transcript.words.map((word) => ({ ...word, text: word.word }));
  const windows: TimedTranscript[] = [];
  for (let start = 0; start < segments.length;) {
    let end = start;
    let size = 0;
    while (end < segments.length) {
      const segment = segments[end]!;
      if (segment.text.length + 40 > maxCharacters) throw new Error("Transcript segment exceeds analysis character budget");
      if (end > start && (segment.end - segments[start]!.start > maxSeconds || size + segment.text.length + 40 > maxCharacters)) break;
      size += segment.text.length + 40;
      end++;
    }
    const selected = segments.slice(start, end);
    const lower = selected[0]!.start;
    const upper = selected.at(-1)!.end;
    windows.push({ ...transcript, text: selected.map((item) => item.text).join(" "),
      segments: selected, words: transcript.words.filter((word) => word.start >= lower && word.end <= upper) });
    if (end === segments.length) break;
    let next = end;
    while (next > start + 1 && segments[next - 1]!.start >= upper - 90) next--;
    start = next;
  }
  return windows;
}

/** Maximum-score set of exactly count intervals; duplicates cannot overlap. */
export function rankNonOverlapping(candidates: ViralMoment[], count: number): ViralMoment[] {
  const sorted = [...candidates].sort((a, b) => a.endTimestamp - b.endTimestamp);
  const rows: Array<Array<{ score: number; picks: ViralMoment[] } | undefined>> =
    Array.from({ length: sorted.length + 1 }, () => Array.from({ length: count + 1 }));
  rows[0]![0] = { score: 0, picks: [] };
  for (let i = 1; i <= sorted.length; i++) {
    const moment = sorted[i - 1]!;
    let previous = i - 1;
    while (previous > 0 && sorted[previous - 1]!.endTimestamp > moment.startTimestamp) previous--;
    for (let k = 0; k <= count; k++) {
      const skip = rows[i - 1]![k];
      const base = k > 0 ? rows[previous]![k - 1] : undefined;
      rows[i]![k] = base && (!skip || base.score + moment.score > skip.score)
        ? { score: base.score + moment.score, picks: [...base.picks, moment] } : skip;
    }
  }
  return rows[sorted.length]![count]?.picks.sort((a, b) => b.score - a.score) ?? [];
}
