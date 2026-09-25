import { describe, expect, it, vi } from "vitest";
import { requestRapidApiYouTubeDownload } from "./rapidapi-youtube.js";

describe("RapidAPI YouTube provider", () => {
  it("starts, polls, and returns an approved download URL", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        success: true,
        progress_url: "https://p.savenow.to/api/progress?id=test",
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        success: 1,
        progress: 500,
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        success: 1,
        progress: 1000,
        download_url: "https://leo3.savenow.to/api/v2/download/token",
      }), { status: 200 }));

    const result = await requestRapidApiYouTubeDownload({
      sourceUrl: "https://www.youtube.com/watch?v=TIZRskDMyA4",
      apiKey: "secret",
      fetchImpl,
      pollIntervalMs: 0,
    });

    expect(result).toBe("https://leo3.savenow.to/api/v2/download/token");
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    const [startUrl, startOptions] = fetchImpl.mock.calls[0]!;
    expect(String(startUrl)).toContain("format=720");
    expect(String(startUrl)).toContain("no_merge=false");
    expect(startOptions?.headers).toMatchObject({ "x-rapidapi-key": "secret" });
  });

  it.each([
    "http://p.savenow.to/api/progress?id=test",
    "https://p.savenow.to.evil.test/api/progress?id=test",
    "https://localhost/api/progress?id=test",
  ])("rejects unsafe progress URL %s", async (progressUrl) => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      success: true,
      progress_url: progressUrl,
    }), { status: 200 }));
    await expect(requestRapidApiYouTubeDownload({
      sourceUrl: "https://youtu.be/TIZRskDMyA4",
      apiKey: "secret",
      fetchImpl,
      pollIntervalMs: 0,
    })).rejects.toMatchObject({ code: "RAPIDAPI_YOUTUBE_UNSAFE_URL" });
  });

  it("rejects unsafe download URLs", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        success: true,
        progress_url: "https://p.savenow.to/api/progress?id=test",
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        success: 1,
        download_url: "https://savenow.to.evil.test/video.mp4",
      }), { status: 200 }));
    await expect(requestRapidApiYouTubeDownload({
      sourceUrl: "https://youtu.be/TIZRskDMyA4",
      apiKey: "secret",
      fetchImpl,
      pollIntervalMs: 0,
    })).rejects.toMatchObject({ code: "RAPIDAPI_YOUTUBE_UNSAFE_URL" });
  });

  it("fails when provider quota is exhausted", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("quota exceeded", { status: 429 }),
    );
    await expect(requestRapidApiYouTubeDownload({
      sourceUrl: "https://youtu.be/TIZRskDMyA4",
      apiKey: "secret",
      fetchImpl,
      pollIntervalMs: 0,
    })).rejects.toMatchObject({ code: "RAPIDAPI_YOUTUBE_FAILED", retryable: true });
  });
});
