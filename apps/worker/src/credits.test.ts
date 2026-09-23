import { describe, expect, it } from "vitest";
import { creditsForDuration, resolveProcessingWindow } from "@clipforge/shared";
import { processVideoJobDataSchema } from "@clipforge/queue";

describe("credit calculation", () => {
  it.each([
    [1, 1],
    [59, 1],
    [60, 1],
    [61, 2],
    [120, 2],
    [121, 3],
  ])("charges %s seconds as %s credits", (seconds, expected) => {
    expect(creditsForDuration(seconds)).toBe(expected);
  });

  it("charges only the selected processing window", () => {
    expect(resolveProcessingWindow({
      sourceDurationSeconds: 900,
      startSeconds: 120,
      endSeconds: 301,
    })).toEqual({
      startSeconds: 120,
      endSeconds: 301,
      durationSeconds: 181,
      creditsRequired: 4,
    });
  });

  it("rejects invalid windows", () => {
    expect(() => resolveProcessingWindow({
      sourceDurationSeconds: 60,
      startSeconds: 50,
      endSeconds: 40,
    })).toThrow();
    expect(() => resolveProcessingWindow({
      sourceDurationSeconds: 60,
      startSeconds: 60,
      endSeconds: 61,
    })).toThrow("Processing start must be within the source duration");
  });

  it("clamps whole-second metadata to the precise source duration", () => {
    expect(resolveProcessingWindow({
      sourceDurationSeconds: 791.42,
      endSeconds: 792,
    })).toEqual({
      startSeconds: 0,
      endSeconds: 791.42,
      durationSeconds: 791.42,
      creditsRequired: 14,
    });
    expect(resolveProcessingWindow({
      sourceDurationSeconds: 791.42,
      endSeconds: 793,
    })).toEqual({
      startSeconds: 0,
      endSeconds: 791.42,
      durationSeconds: 791.42,
      creditsRequired: 14,
    });
  });
});

describe("video generation count", () => {
  const baseJob = {
    jobId: "job-1",
    videoId: "video-1",
    projectId: "project-1",
    userId: "user-1",
    source: { kind: "UPLOAD" as const, storageKey: "source/video.mp4" },
    captionLanguage: "pt" as const,
  };

  it("requests up to 6 clips by default and accepts 12 for older jobs", () => {
    expect(processVideoJobDataSchema.parse(baseJob).requestedClipCount).toBe(6);
    expect(processVideoJobDataSchema.parse({ ...baseJob, requestedClipCount: 12 }).requestedClipCount)
      .toBe(12);
  });

  it("rejects requests above the 12-clip limit", () => {
    expect(() => processVideoJobDataSchema.parse({ ...baseJob, requestedClipCount: 13 }))
      .toThrow();
  });
});
