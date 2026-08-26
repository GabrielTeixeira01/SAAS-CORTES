import { describe, expect, it, vi } from "vitest";
import type { TimedTranscript } from "@clipforge/video";
import { loadWorkerEnv } from "../env.js";
import { OllamaMomentDetectionService } from "./moment-detection.js";

const transcript: TimedTranscript = {
  language: "pt",
  duration: 500,
  text: "Transcrição para teste",
  words: [{ word: "Teste", start: 0, end: 0.5 }],
  segments: [{ text: "Teste", start: 0, end: 0.5 }],
};

const moments = Array.from({ length: 5 }, (_, index) => ({
  start_timestamp: index * 100,
  end_timestamp: index * 100 + 45,
  score: 90 - index,
  title: `Momento ${index + 1}`,
  hook: `Gancho ${index + 1}`,
  justification: "Possui gancho, desenvolvimento e payoff claros.",
}));

function successResponse(): Response {
  return Response.json({
    message: { role: "assistant", content: JSON.stringify({ moments }) },
  });
}

function testEnv() {
  return loadWorkerEnv({
    OLLAMA_API_KEY: "test-key",
    OLLAMA_MAX_RETRIES: "2",
  });
}

describe("Ollama moment detection", () => {
  it("sends the existing prompt and parses the expected moments contract", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(successResponse());
    const service = new OllamaMomentDetectionService(testEnv(), { fetch: fetchMock });

    const result = await service.selectViralMoments({
      transcript,
      durationSeconds: 500,
      count: 5,
    });

    expect(result).toHaveLength(5);
    expect(result[0]).toMatchObject({ startTimestamp: 0, endTimestamp: 45, score: 90 });
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, request] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://ollama.com/api/chat");
    expect(request?.headers).toMatchObject({ Authorization: "Bearer test-key" });
    const body = JSON.parse(String(request?.body));
    expect(body).toMatchObject({ model: "gpt-oss:120b", stream: false });
    expect(body.messages[1].content).toContain("Required JSON shape");
  });

  it("retries rate limits and honors Retry-After", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json(
          { error: "rate limited" },
          { status: 429, headers: { "Retry-After": "0" } },
        ),
      )
      .mockResolvedValueOnce(successResponse());
    const sleep = vi.fn(async () => undefined);
    const service = new OllamaMomentDetectionService(testEnv(), {
      fetch: fetchMock,
      sleep,
      random: () => 0,
    });

    await expect(
      service.selectViralMoments({ transcript, durationSeconds: 500, count: 5 }),
    ).resolves.toHaveLength(5);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(0);
  });

  it("does not retry authentication failures", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ error: "invalid key" }, { status: 401 }));
    const sleep = vi.fn(async () => undefined);
    const service = new OllamaMomentDetectionService(testEnv(), { fetch: fetchMock, sleep });

    await expect(
      service.selectViralMoments({ transcript, durationSeconds: 500, count: 5 }),
    ).rejects.toMatchObject({
      code: "OLLAMA_REQUEST_REJECTED",
      retryable: false,
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(sleep).not.toHaveBeenCalled();
  });
});
