import { afterEach, describe, expect, it, vi } from "vitest";
import { obtainYouTubeVideoFromApify } from "./apify.js";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("Apify YouTube source", () => {
  it("starts an Actor, waits for it, and returns its temporary MP4 URL", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: { id: "run-1", status: "RUNNING" } }), { status: 201 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: { id: "run-1", status: "SUCCEEDED", defaultDatasetId: "dataset-1" } })))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        data: [{ downloadedFileUrl: "https://api.apify.com/v2/key-value-stores/store/records/video.mp4" }],
      })));
    globalThis.fetch = fetchMock;

    const url = await obtainYouTubeVideoFromApify({
      token: "test-token",
      actorId: "streamers/youtube-video-downloader",
      sourceUrl: "https://www.youtube.com/watch?v=test",
      preferredQuality: "480p",
      timeoutMs: 1_000,
      pollIntervalMs: 1,
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("acts/streamers~youtube-video-downloader/runs");
    const firstRequest = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(JSON.parse(String(firstRequest.body))).toMatchObject({
      videos: [{ url: "https://www.youtube.com/watch?v=test" }],
      storeInKVStore: true,
      preferredQuality: "480p",
      preferredFormat: "mp4",
    });
    expect(url).toContain("token=test-token");
  });

  it("returns a clear terminal error when the Actor fails", async () => {
    globalThis.fetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: { id: "run-1", status: "FAILED" } }), { status: 201 }));

    await expect(obtainYouTubeVideoFromApify({
      token: "test-token",
      actorId: "streamers/youtube-video-downloader",
      sourceUrl: "https://www.youtube.com/watch?v=test",
      preferredQuality: "480p",
      timeoutMs: 1_000,
      pollIntervalMs: 1,
    })).rejects.toMatchObject({ code: "APIFY_DOWNLOAD_FAILED", retryable: false });
  });
});
