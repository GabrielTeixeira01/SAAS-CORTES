import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadWorkerEnv } from "./env.js";
import { requestOxylabsSource } from "./oxylabs.js";

const redis = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), disconnect: vi.fn() }));
vi.mock("@clipforge/queue", () => ({ createQueueConnection: () => redis }));
vi.mock("@clipforge/storage", () => ({ storageConfigFromEnv: () => ({
  endpoint: "https://account.r2.cloudflarestorage.com", bucket: "test",
}) }));

const env = loadWorkerEnv({
  OLLAMA_API_KEY: "test", YOUTUBE_DOWNLOAD_PROVIDER: "oxylabs",
  OXYLABS_USERNAME: "test", OXYLABS_PASSWORD: "test", REDIS_URL: "redis://localhost:6379",
  OXYLABS_STORAGE_URL: "https://access:secret@account.r2.cloudflarestorage.com/test/oxylabs",
});
const input = { url: "https://www.youtube.com/watch?v=abcdefghijk", jobId: "test-job", env };
const fetchMock = vi.fn<typeof fetch>();
beforeEach(() => {
  vi.clearAllMocks();
  redis.get.mockResolvedValue(null);
  redis.set.mockResolvedValue("OK");
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("Oxylabs download orchestration", () => {
  it("submits audio/video, saves its ID and returns the R2 key", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ id: "1234", status: "pending" }))
      .mockResolvedValueOnce(Response.json({ id: "1234", status: "done" }));
    const key = await requestOxylabsSource(input);
    expect(key).toMatch(/^oxylabs\/imports\/[a-f0-9]{64}\/abcdefghijk_1234.mp4$/);
    const payload = JSON.parse(String(fetchMock.mock.calls[0]![1]!.body));
    expect(payload.source).toBe("youtube_download");
    expect(payload.context).toContainEqual({ key: "download_type", value: "audio_video" });
    expect(redis.set).toHaveBeenLastCalledWith(expect.any(String), expect.stringContaining('"id":"1234"'), "EX", 604800);
    expect(redis.disconnect).toHaveBeenCalled();
  });

  it("resumes the saved job without submitting another download", async () => {
    redis.get.mockResolvedValue(JSON.stringify({ id: "1234", createdAt: Date.now() }));
    fetchMock.mockResolvedValueOnce(Response.json({ id: "1234", status: "done" }));
    await requestOxylabsSource(input);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]![1]!.method).toBe("GET");
    expect(redis.set).not.toHaveBeenCalled();
  });

  it("keeps an ambiguous submission from generating a duplicate paid request", async () => {
    redis.get.mockResolvedValue(JSON.stringify({ createdAt: Date.now() }));
    await expect(requestOxylabsSource(input)).rejects.toMatchObject({ code: "OXYLABS_SUBMISSION_UNCERTAIN" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a bucket the worker cannot read before contacting the provider", async () => {
    await expect(requestOxylabsSource({ ...input, env: { ...env,
      OXYLABS_STORAGE_URL: "https://access:secret@account.r2.cloudflarestorage.com/other",
    } })).rejects.toMatchObject({ code: "OXYLABS_STORAGE_INVALID" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("redacts provider errors that can contain credentials", async () => {
    fetchMock.mockResolvedValueOnce(new Response("secret-storage-credentials", { status: 401 }));
    await expect(requestOxylabsSource(input)).rejects.toMatchObject({
      code: "OXYLABS_API_FAILED", message: "A Oxylabs respondeu HTTP 401.", retryable: false,
    });
  });
});
