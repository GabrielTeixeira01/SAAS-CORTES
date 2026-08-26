import { afterEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@clipforge/database";
import { ProcessingCanceledError } from "./errors.js";
import {
  bullFailureIsFinal,
  completeProcessingJobConditionally,
  JobProgressReporter,
  queueStateHasExecutionPath,
} from "./job-state.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("BullMQ state classification", () => {
  it.each(["active", "delayed", "prioritized", "waiting", "waiting-children"])(
    "keeps %s jobs eligible for execution",
    (state) => {
      expect(queueStateHasExecutionPath(state)).toBe(true);
    },
  );

  it.each(["completed", "failed", "unknown"])(
    "requires reconciliation for %s jobs",
    (state) => {
      expect(queueStateHasExecutionPath(state)).toBe(false);
    },
  );

  it("counts attempts correctly before and after BullMQ persists a failure", () => {
    expect(bullFailureIsFinal({
      attemptsMade: 1,
      attempts: 3,
      attemptAlreadyCounted: false,
      retryable: true,
    })).toBe(false);
    expect(bullFailureIsFinal({
      attemptsMade: 2,
      attempts: 3,
      attemptAlreadyCounted: false,
      retryable: true,
    })).toBe(true);
    expect(bullFailureIsFinal({
      attemptsMade: 2,
      attempts: 3,
      attemptAlreadyCounted: true,
      retryable: true,
    })).toBe(false);
    expect(bullFailureIsFinal({
      attemptsMade: 3,
      attempts: 3,
      attemptAlreadyCounted: true,
      retryable: true,
    })).toBe(true);
  });

  it("treats terminal stalls and non-retryable errors as final", () => {
    expect(bullFailureIsFinal({
      attemptsMade: 0,
      attempts: 3,
      attemptAlreadyCounted: true,
      retryable: true,
      message: "job stalled more than allowable limit",
    })).toBe(true);
    expect(bullFailureIsFinal({
      attemptsMade: 0,
      attempts: 3,
      attemptAlreadyCounted: false,
      retryable: false,
    })).toBe(true);
  });
});

describe("conditional database transitions", () => {
  it("writes progress only while the processing job is ACTIVE", async () => {
    const updateMany = vi
      .spyOn(prisma.processingJob, "updateMany")
      .mockResolvedValue({ count: 1 });
    const updateProgress = vi.fn().mockResolvedValue(undefined);
    const reporter = new JobProgressReporter({ updateProgress }, "job-1", 3);

    await reporter.report({
      percent: 25,
      databaseStage: "TRANSCRIBING",
      queueStage: "TRANSCRIBING",
    });

    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "job-1", status: "ACTIVE", canceledAt: null, attempt: 3 },
    }));
  });

  it("raises cancellation instead of publishing progress over a terminal job", async () => {
    vi.spyOn(prisma.processingJob, "updateMany").mockResolvedValue({ count: 0 });
    vi.spyOn(prisma.processingJob, "findUnique").mockResolvedValue({
      status: "CANCELED",
      canceledAt: new Date(),
    } as never);
    const updateProgress = vi.fn().mockResolvedValue(undefined);
    const reporter = new JobProgressReporter({ updateProgress }, "job-canceled");

    await expect(reporter.report({
      percent: 90,
      databaseStage: "FINALIZING",
      queueStage: "COMPLETED",
    })).rejects.toBeInstanceOf(ProcessingCanceledError);
    expect(updateProgress).not.toHaveBeenCalled();
  });

  it("finalizes job and video in one conditional transaction", async () => {
    const processingUpdate = vi.fn().mockResolvedValue({ count: 1 });
    const videoUpdate = vi.fn().mockResolvedValue({ count: 1 });
    vi.spyOn(prisma, "$transaction").mockImplementation(async (callback) =>
      await (callback as (transaction: unknown) => Promise<boolean>)({
        processingJob: { updateMany: processingUpdate },
        video: { updateMany: videoUpdate },
      }),
    );

    await expect(completeProcessingJobConditionally({
      processingJobId: "job-1",
      videoId: "video-1",
      progressDetail: "done",
      result: { videoId: "video-1", clipIds: [] },
      expectedAttempt: 2,
    })).resolves.toBe(true);

    expect(processingUpdate).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "job-1", status: "ACTIVE", canceledAt: null, attempt: 2 },
    }));
    expect(videoUpdate).toHaveBeenCalledOnce();
  });

  it("does not touch the video when cancellation wins the completion race", async () => {
    const videoUpdate = vi.fn();
    vi.spyOn(prisma, "$transaction").mockImplementation(async (callback) =>
      await (callback as (transaction: unknown) => Promise<boolean>)({
        processingJob: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
        video: { updateMany: videoUpdate },
      }),
    );

    await expect(completeProcessingJobConditionally({
      processingJobId: "job-canceled",
      videoId: "video-1",
      progressDetail: "done",
      result: {},
    })).resolves.toBe(false);
    expect(videoUpdate).not.toHaveBeenCalled();
  });
});
