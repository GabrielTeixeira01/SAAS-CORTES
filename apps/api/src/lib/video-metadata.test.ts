import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  inspectRemoteVideo,
  MetadataInspectionBusyError,
} from "./video-metadata.js";

const resolvedUrl = async () => new URL("https://www.youtube.com/watch?v=abcdefghijk");

describe("remote video metadata inspection", () => {
  it("parses bounded yt-dlp metadata", async () => {
    const result = await inspectRemoteVideo("https://youtu.be/abcdefghijk", {
      resolveUrl: resolvedUrl,
      runner: async ({ url, timeoutMs }) => {
        assert.equal(url, "https://www.youtube.com/watch?v=abcdefghijk");
        assert.equal(timeoutMs, 15_000);
        return JSON.stringify({
          duration: 42,
          title: " Video ",
          thumbnail: "https://img.test/a.jpg",
        });
      },
    });
    assert.deepEqual(result, {
      durationSeconds: 42,
      title: "Video",
      thumbnailUrl: "https://img.test/a.jpg",
    });
  });

  it("rejects excess concurrent subprocesses without queueing requests", async () => {
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = inspectRemoteVideo("https://youtu.be/abcdefghijk", {
      maxConcurrency: 1,
      resolveUrl: resolvedUrl,
      runner: async () => {
        await blocked;
        return JSON.stringify({ duration: 42 });
      },
    });
    await assert.rejects(
      inspectRemoteVideo("https://youtu.be/abcdefghijk", {
        maxConcurrency: 1,
        resolveUrl: resolvedUrl,
        runner: async () => JSON.stringify({ duration: 42 }),
      }),
      MetadataInspectionBusyError,
    );
    release();
    await first;
  });

  it("releases capacity after a failed inspection", async () => {
    await assert.rejects(
      inspectRemoteVideo("https://youtu.be/abcdefghijk", {
        maxConcurrency: 1,
        resolveUrl: resolvedUrl,
        runner: async () => {
          throw new Error("failed");
        },
      }),
      /failed/,
    );
    const result = await inspectRemoteVideo("https://youtu.be/abcdefghijk", {
      maxConcurrency: 1,
      resolveUrl: resolvedUrl,
      runner: async () => JSON.stringify({ duration: 10 }),
    });
    assert.equal(result.durationSeconds, 10);
  });
});
