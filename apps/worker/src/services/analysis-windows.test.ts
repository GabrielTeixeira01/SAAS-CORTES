import { describe, expect, it } from "vitest";
import { analysisWindows, rankNonOverlapping } from "./analysis-windows.js";
import type { ViralMoment } from "@clipforge/video";

describe("long transcript analysis", () => {
  it("covers the whole transcript with overlap and global timestamps", () => {
    const segments = Array.from({ length: 240 }, (_, i) => ({ start: 600 + i * 10, end: 610 + i * 10, text: `segment ${i}` }));
    const windows = analysisWindows({ text: "", segments, words: [] });
    expect(windows.length).toBeGreaterThan(1);
    expect(windows[0]!.segments[0]!.start).toBe(600);
    expect(windows.at(-1)!.segments.at(-1)!.end).toBe(3000);
    expect(new Set(windows.flatMap((window) => window.segments.map((segment) => segment.text))).size).toBe(240);
    expect(windows[1]!.segments[0]!.start).toBeLessThan(windows[0]!.segments.at(-1)!.end);
    for (const window of windows) expect(window.segments.at(-1)!.end - window.segments[0]!.start).toBeLessThanOrEqual(900);
  });
  it("selects the best complete set rather than a greedy overlapping winner", () => {
    const clip = (start: number, end: number, score: number): ViralMoment => ({ startTimestamp: start, endTimestamp: end, score, justification: "test" });
    const result = rankNonOverlapping([clip(0, 45, 90), clip(0, 90, 100), clip(45, 90, 85), clip(0, 45, 89)], 2);
    expect(result.map((item) => item.score)).toEqual([90, 85]);
    expect(rankNonOverlapping([clip(0, 45, 90)], 2)).toEqual([]);
  });
});
