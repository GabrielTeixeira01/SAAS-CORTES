import { describe, expect, it } from "vitest";
import type { ViralMoment } from "@clipforge/video";
import { keepStrongAutomaticExtras, resolveTargetClipCount } from "./clip-count.js";

describe("duration-aware clip count", () => {
  it.each([
    [5 * 60, 8],
    [20 * 60 - 1, 8],
    [20 * 60, 9],
    [40 * 60 - 1, 9],
    [40 * 60, 10],
    [2 * 60 * 60, 10],
  ])("chooses the appropriate count for %i seconds", (duration, expected) => {
    expect(resolveTargetClipCount(6, duration)).toBe(expected);
  });

  it("respects explicit counts and short processing windows", () => {
    expect(resolveTargetClipCount(5, 60 * 60)).toBe(5);
    expect(resolveTargetClipCount(12, 60 * 60)).toBe(12);
    expect(resolveTargetClipCount(6, 90)).toBe(3);
  });

  it("keeps every valid duration-aware extra selected by the AI", () => {
    const moments = [90, 85, 80, 78, 75, 72, 70, 69].map((score) => ({ score }) as ViralMoment);
    expect(keepStrongAutomaticExtras(moments, true).map((moment) => moment.score))
      .toEqual([90, 85, 80, 78, 75, 72, 70, 69]);
    expect(keepStrongAutomaticExtras(moments, false)).toHaveLength(8);
  });
});
