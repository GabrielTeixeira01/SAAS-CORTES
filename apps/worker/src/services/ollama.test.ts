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
