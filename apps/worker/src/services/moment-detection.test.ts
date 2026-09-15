import { describe, expect, it, vi } from "vitest";
import type { TimedTranscript } from "@clipforge/video";
import { loadWorkerEnv } from "../env.js";
import { OllamaMomentDetectionService } from "./moment-detection.js";

const transcript: TimedTranscript = {
  language: "pt",
  duration: 500,
  text: "TranscriÃ§Ã£o para teste",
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
  it("analyzes long videos in bounded windows and ranks candidates globally", async () => {
    const segments = Array.from({ length: 180 }, (_, i) => ({ start: i * 10, end: (i + 1) * 10, text: `Speech ${i}.` }));
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (_url, request) => {
      const body = JSON.parse(String(request?.body));
      const prompt = body.messages[1].content as string;
      const time = /<transcript>\s*\[(\d+):(\d+):([\d.]+)/.exec(prompt);
      const start = Number(time?.[1]) * 3600 + Number(time?.[2]) * 60 + Number(time?.[3]);
      const count = Number(/Select exactly (\d+)/.exec(prompt)?.[1]);
      return Response.json({ message: { content: JSON.stringify({ moments: Array.from({ length: count }, (_, i) => ({
        start_timestamp: start + i * 45, end_timestamp: start + (i + 1) * 45,
        score: 90 - i, title: "Candidate", hook: "Speech", justification: "Complete standalone idea.",
      })) }) } });
    });
    const service = new OllamaMomentDetectionService(testEnv(), { fetch: fetchMock });
    const result = await service.selectViralMoments({ transcript: { text: "", words: [], segments }, durationSeconds: 1800, count: 5 });
    expect(fetchMock.mock.calls.length).toBeGreaterThan(1);
    expect(result).toHaveLength(5);
    expect(result.some((moment) => moment.startTimestamp >= 810)).toBe(true);
  });
  it("sends the existing prompt and parses the expected moments contract", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(successResponse());
    const service = new OllamaMomentDetectionService(testEnv(), {
      fetch: fetchMock,
    });

    const result = await service.selectViralMoments({
      transcript,
      durationSeconds: 500,
      count: 5,
    });

    expect(result).toHaveLength(5);
    expect(result[0]).toMatchObject({
      startTimestamp: 0,
      endTimestamp: 45,
      score: 90,
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, request] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://ollama.com/api/chat");
    expect(request?.headers).toMatchObject({
      Authorization: "Bearer test-key",
    });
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
      service.selectViralMoments({
        transcript,
        durationSeconds: 500,
        count: 5,
      }),
    ).resolves.toHaveLength(5);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(250);
  });

  it("does not retry authentication failures", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ error: "invalid key" }, { status: 401 }),
      );
    const sleep = vi.fn(async () => undefined);
    const service = new OllamaMomentDetectionService(testEnv(), {
      fetch: fetchMock,
      sleep,
    });

    await expect(
      service.selectViralMoments({
        transcript,
        durationSeconds: 500,
        count: 5,
      }),
    ).rejects.toMatchObject({
      code: "OLLAMA_REQUEST_REJECTED",
      retryable: false,
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(sleep).not.toHaveBeenCalled();
  });
});

describe("Groq moment detection", () => {
  it("uses Groq as primary provider with the OpenAI-compatible contract", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        choices: [
          {
            message: {
              role: "assistant",
              content: JSON.stringify({ moments }),
            },
          },
        ],
      }),
    );
    const env = loadWorkerEnv({
      AI_PROVIDER: "groq",
      AI_FALLBACK_ENABLED: "true",
      GROQ_API_KEY: "groq-key",
      OLLAMA_API_KEY: "ollama-key",
      OLLAMA_MAX_RETRIES: "0",
    });
    const service = new OllamaMomentDetectionService(env, { fetch: fetchMock });

    await expect(
      service.selectViralMoments({
        transcript,
        durationSeconds: 500,
        count: 5,
      }),
    ).resolves.toHaveLength(5);

    const [url, request] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.groq.com/openai/v1/chat/completions");
    expect(request?.headers).toMatchObject({
      Authorization: "Bearer groq-key",
    });
    expect(JSON.parse(String(request?.body))).toMatchObject({
      model: "openai/gpt-oss-20b",
      reasoning_effort: "low",
      reasoning_format: "hidden",
      max_completion_tokens: 1300,
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "viral_moments",
          strict: true,
          schema: {
            properties: {
              moments: { minItems: 5, maxItems: 5 },
            },
          },
        },
      },
    });
  });

  it("falls back to Ollama when Groq rejects the request", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json(
          { error: { message: "temporary Groq failure" } },
          { status: 401 },
        ),
      )
      .mockResolvedValueOnce(successResponse());
    const env = loadWorkerEnv({
      AI_PROVIDER: "groq",
      GROQ_API_KEY: "groq-key",
      OLLAMA_API_KEY: "ollama-key",
      AI_FALLBACK_ENABLED: "true",
      OLLAMA_MAX_RETRIES: "0",
    });
    const service = new OllamaMomentDetectionService(env, { fetch: fetchMock });

    await expect(
      service.selectViralMoments({
        transcript,
        durationSeconds: 500,
        count: 5,
      }),
    ).resolves.toHaveLength(5);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "https://api.groq.com/openai/v1/chat/completions",
      "https://ollama.com/api/chat",
    ]);
  });
});

describe("speech boundary precision", () => {
  async function select(words: TimedTranscript["words"], selected = moments) {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      message: { content: JSON.stringify({ moments: selected }) },
    }));
    const service = new OllamaMomentDetectionService(testEnv(), { fetch: fetchMock });
    const result = await service.selectViralMoments({
      transcript: { ...transcript, words }, durationSeconds: 500, count: 5,
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    return result;
  }

  it("does not shorten the selected payoff to a previous sentence", async () => {
    const result = await select([{ word: "Antes.", start: 43, end: 44.5 }]);
    expect(result[0]!.endTimestamp).toBe(45);
  });

  it("extends to the following sentence ending when it fits", async () => {
    const result = await select([{ word: "Conclusao.", start: 45, end: 46 }]);
    expect(result[0]!.endTimestamp).toBe(46);
  });

  it("does not extend into the next selected clip", async () => {
    const selected = moments.map((moment, index) => index === 1
      ? { ...moment, start_timestamp: 45, end_timestamp: 90 } : moment);
    const result = await select([{ word: "Conclusao.", start: 45, end: 46 }], selected);
    expect(result[0]!.endTimestamp).toBe(45);
  });

  it("does not move the opening to an unrelated nearby word", async () => {
    const result = await select([{ word: "Outra", start: 0.8, end: 1 }]);
    expect(result[0]!.startTimestamp).toBe(0);
  });

  it("aligns the opening with the literal hook", async () => {
    const result = await select([
      { word: "Gancho", start: 0.2, end: 0.5 },
      { word: "1", start: 0.6, end: 0.8 },
    ]);
    expect(result[0]!.startTimestamp).toBe(0.2);
  });
});
