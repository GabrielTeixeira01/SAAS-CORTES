import { describe, expect, it, vi } from "vitest";
import { loadWorkerEnv } from "../env.js";
import { OllamaChatClient } from "./ollama.js";

describe("AI provider fallback", () => {
  it("falls back from Ollama API to Groq when Groq is configured", async () => {
    const requests: Array<{ url: string; authorization: string | null }> = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      requests.push({ url, authorization: headers.get("authorization") });

      if (url.endsWith("/chat")) {
        return new Response(JSON.stringify({ error: "temporarily unavailable" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        });
      }

      return new Response(JSON.stringify({
        choices: [{ message: { content: "{\"moments\":[]}" } }],
      }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const env = loadWorkerEnv({
      NODE_ENV: "test",
      AI_PROVIDER: "ollama",
      AI_FALLBACK_ENABLED: "true",
      OLLAMA_API_URL: "https://ollama.example/api",
      OLLAMA_MODEL: "local-model",
      OLLAMA_API_KEY: "ollama-key",
      OLLAMA_MAX_RETRIES: "0",
      GROQ_API_KEY: "groq-key",
      GROQ_API_URL: "https://api.groq.com/openai/v1",
      GROQ_MODEL: "groq-model",
      EMAIL_NOTIFICATIONS_ENABLED: "false",
    });

    const client = new OllamaChatClient(env, {
      fetch: fetchMock as typeof fetch,
      sleep: async () => undefined,
    });
    await expect(client.chat("prompt", "system")).resolves.toBe('{"moments":[]}');
    expect(requests).toEqual([
      { url: "https://ollama.example/api/chat", authorization: "Bearer ollama-key" },
      { url: "https://api.groq.com/openai/v1/chat/completions", authorization: "Bearer groq-key" },
    ]);
  });
});

describe("Groq JSON generation recovery", () => {
  const schema = { name: "result", maxCompletionTokens: 1800, schema: {
    type: "object", properties: { moments: { type: "array" } },
    required: ["moments"], additionalProperties: false,
  } };
  function client(fetchMock: typeof fetch) {
    return new OllamaChatClient(loadWorkerEnv({
      AI_PROVIDER: "groq", GROQ_API_KEY: "test-key", OLLAMA_API_KEY: "test-key",
      AI_FALLBACK_ENABLED: "false", OLLAMA_MAX_RETRIES: "0",
    }), { fetch: fetchMock });
  }
  function failure(message = "Failed to generate JSON. Please adjust your prompt.") {
    return Response.json({ error: { message, code: "json_validate_failed" } }, { status: 400 });
  }
  it("recovers once using JSON object mode and retains the schema in instructions", async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(failure())
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: '{"moments":[]}' } }] }));
    await expect(client(fetchMock).chat("Select clips", "Return JSON", schema)).resolves.toBe('{"moments":[]}');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const first = JSON.parse(String(fetchMock.mock.calls[0]![1]!.body));
    const second = JSON.parse(String(fetchMock.mock.calls[1]![1]!.body));
    expect(first.response_format.type).toBe("json_schema");
    expect(first.max_completion_tokens).toBe(1800);
    expect(second.response_format).toEqual({ type: "json_object" });
    expect(second.messages[0].content).toContain(JSON.stringify(schema.schema));
    expect(second.messages[1].content).toBe("Select clips");
  });
  it("stops after a second generation failure", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => failure());
    await expect(client(fetchMock).chat("Select clips", "Return JSON", schema)).rejects.toMatchObject({ code: "GROQ_REQUEST_REJECTED" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it("does not retry unrelated bad requests", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(failure("Model not found"));
    await expect(client(fetchMock).chat("Select clips", "Return JSON", schema)).rejects.toMatchObject({ code: "GROQ_REQUEST_REJECTED" });
    expect(fetchMock).toHaveBeenCalledOnce();
  });
  it("waits for the duration reported in a Groq rate-limit message", async () => {
    const sleep = vi.fn(async () => undefined);
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ error: { message: "Rate limit reached. Please try again in 1.6425s." } }, { status: 429 }))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: '{"moments":[]}' } }] }));
    const env = loadWorkerEnv({
      AI_PROVIDER: "groq", GROQ_API_KEY: "test-key", OLLAMA_API_KEY: "test-key",
      AI_FALLBACK_ENABLED: "false", OLLAMA_MAX_RETRIES: "1",
    });
    const rateLimitClient = new OllamaChatClient(env, { fetch: fetchMock, sleep, random: () => 0 });
    await expect(rateLimitClient.chat("Select clips", "Return JSON", schema)).resolves.toBe('{"moments":[]}');
    expect(sleep).toHaveBeenCalledWith(1893);
  });
});