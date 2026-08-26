import { z } from "zod";
import type { WorkerEnv } from "../env.js";
import { PipelineError } from "../errors.js";

const ollamaResponseSchema = z.object({
  message: z.object({
    content: z.string(),
  }),
});

interface OllamaConfig {
  apiKey: string;
  apiUrl: string;
  model: string;
  requestTimeoutMs: number;
  maxRetries: number;
}

export interface OllamaClientDependencies {
  fetch?: typeof fetch;
  sleep?: (milliseconds: number) => Promise<void>;
  random?: () => number;
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function retryAfterMilliseconds(response: Response): number | null {
  const header = response.headers.get("retry-after");
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1_000;
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : null;
}

async function responseError(response: Response): Promise<string> {
  const body = (await response.text()).slice(0, 2_000);
  try {
    const parsed = z.object({ error: z.string() }).safeParse(JSON.parse(body));
    if (parsed.success) return parsed.data.error;
  } catch {
    // Use the bounded response body below.
  }
  return body.trim() || response.statusText || `HTTP ${response.status}`;
}

export class OllamaChatClient {
  private readonly config: OllamaConfig;
  private readonly fetchImplementation: typeof fetch;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly random: () => number;

  constructor(env: WorkerEnv, dependencies: OllamaClientDependencies = {}) {
    this.config = {
      apiKey: env.OLLAMA_API_KEY,
      apiUrl: env.OLLAMA_API_URL.replace(/\/+$/, ""),
      model: env.OLLAMA_MODEL,
      requestTimeoutMs: env.OLLAMA_REQUEST_TIMEOUT_MS,
      maxRetries: env.OLLAMA_MAX_RETRIES,
    };
    this.fetchImplementation = dependencies.fetch ?? fetch;
    this.sleep = dependencies.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
    this.random = dependencies.random ?? Math.random;
  }

  async chat(prompt: string, systemMessage: string): Promise<string> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.config.maxRetries; attempt += 1) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this.config.requestTimeoutMs);
      timeout.unref();
      let retryAfter: number | null = null;
      try {
        const response = await this.fetchImplementation(`${this.config.apiUrl}/chat`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.config.apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: this.config.model,
            messages: [
              { role: "system", content: systemMessage },
              { role: "user", content: prompt },
            ],
            stream: false,
            options: { temperature: 0.15 },
          }),
          signal: controller.signal,
        });
        if (!response.ok) {
          const message = await responseError(response);
          retryAfter = retryAfterMilliseconds(response);
          if (!isRetryableStatus(response.status)) {
            throw new PipelineError(
              "OLLAMA_REQUEST_REJECTED",
              `Ollama request failed with HTTP ${response.status}: ${message}`,
              false,
            );
          }
          lastError = new Error(`Ollama request failed with HTTP ${response.status}: ${message}`);
        } else {
          const parsed = ollamaResponseSchema.parse(await response.json());
          return parsed.message.content;
        }
      } catch (error) {
        if (error instanceof PipelineError && !error.retryable) throw error;
        lastError = error;
      } finally {
        clearTimeout(timeout);
      }

      if (attempt < this.config.maxRetries) {
        const exponentialDelay = Math.min(30_000, 1_000 * 2 ** attempt);
        const jitter = Math.round(exponentialDelay * 0.2 * this.random());
        await this.sleep(Math.min(60_000, retryAfter ?? exponentialDelay + jitter));
      }
    }

    throw new PipelineError(
      "OLLAMA_REQUEST_FAILED",
      lastError instanceof Error ? lastError.message : "Ollama request failed after retries",
      true,
      lastError,
    );
  }
}
