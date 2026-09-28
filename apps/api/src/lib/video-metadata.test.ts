import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  inspectRemoteVideo,
  MetadataInspectionBusyError,
} from "./video-metadata.js";

const resolvedUrl = async () =>
  new URL("https://www.youtube.com/watch?v=abcdefghijk");

describe("remote video metadata inspection", () => {
  it("uses the official YouTube Data API when a server key is configured", async () => {
    let requestedUrl = "";
    const result = await inspectRemoteVideo("https://youtu.be/abcdefghijk", {
      youtubeApiKey: "server-api-key",
      resolveUrl: resolvedUrl,
      fetchImpl: async (input) => {
        requestedUrl = String(input);
        return new Response(
          JSON.stringify({
            items: [
              {
                snippet: {
                  title: "Official title",
                  thumbnails: { high: { url: "https://img.test/high.jpg" } },
                },
                contentDetails: { duration: "PT1H2M3S" },
                status: {
                  privacyStatus: "public",
                  uploadStatus: "processed",
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
      runner: async () => {
        throw new Error("yt-dlp must not run when the API key is configured");
      },
    });
    const request = new URL(requestedUrl);
    assert.equal(
      request.origin + request.pathname,
      "https://www.googleapis.com/youtube/v3/videos",
    );
    assert.equal(request.searchParams.get("id"), "abcdefghijk");
    assert.equal(request.searchParams.get("key"), "server-api-key");
    assert.deepEqual(result, {
      durationSeconds: 3_723,
      title: "Official title",
      thumbnailUrl: "https://img.test/high.jpg",
    });
  });

  it("reports videos missing from the official API as unavailable", async () => {
    await assert.rejects(
      inspectRemoteVideo("https://youtu.be/abcdefghijk", {
        youtubeApiKey: "server-api-key",
        resolveUrl: resolvedUrl,
        fetchImpl: async () =>
          new Response(JSON.stringify({ items: [] }), { status: 200 }),
      }),
      /não existe, é privado ou não está disponível/,
    );
  });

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
