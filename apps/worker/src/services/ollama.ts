import { z } from "zod";
import type { WorkerEnv } from "../env.js";
import { PipelineError } from "../errors.js";

const ollamaResponseSchema = z.object({
  message: z.object({ content: z.string() }),
});

const groqResponseSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({ content: z.string().nullable() }),
      }),
    )
    .min(1),
});

type Provider = "ollama" | "groq";

interface ChatEndpoint {
  provider: Provider;
  apiKey: string;
  apiUrl: string;
  model: string;
}

interface ChatConfig {
  primary: ChatEndpoint;
  fallback?: ChatEndpoint;
  requestTimeoutMs: number;
  maxRetries: number;
}

export interface StructuredOutput {
  name: string;
  schema: Record<string, unknown>;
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
    const parsed = z
      .object({
        error: z.union([z.string(), z.object({ message: z.string() })]),
      })
      .safeParse(JSON.parse(body));
    if (parsed.success) {
      return typeof parsed.data.error === "string"
        ? parsed.data.error
        : parsed.data.error.message;
    }
  } catch {
    // Use the bounded response body below.
  }
  return body.trim() || response.statusText || `HTTP ${response.status}`;
}

function endpointFromEnv(env: WorkerEnv, provider: Provider): ChatEndpoint {
  if (provider === "groq") {
    if (!env.GROQ_API_KEY) {
      throw new PipelineError(
        "GROQ_CONFIGURATION_ERROR",
        "GROQ_API_KEY is required",
        false,
      );
    }
    return {
      provider,
      apiKey: env.GROQ_API_KEY,
      apiUrl: env.GROQ_API_URL.replace(/\/+$/, ""),
      model: env.GROQ_MODEL,
    };
  }
  return {
    provider,
    apiKey: env.OLLAMA_API_KEY,
    apiUrl: env.OLLAMA_API_URL.replace(/\/+$/, ""),
    model: env.OLLAMA_MODEL,
  };
}

export class OllamaChatClient {
  private readonly config: ChatConfig;
  private readonly fetchImplementation: typeof fetch;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly random: () => number;

  constructor(env: WorkerEnv, dependencies: OllamaClientDependencies = {}) {
    const primary = endpointFromEnv(env, env.AI_PROVIDER);
    const fallbackProvider: Provider | undefined = env.AI_FALLBACK_ENABLED
      ? env.AI_PROVIDER === "groq"
        ? "ollama"
        : env.GROQ_API_KEY
          ? "groq"
          : undefined
      : undefined;
    this.config = {
      primary,
      ...(fallbackProvider
        ? { fallback: endpointFromEnv(env, fallbackProvider) }
        : {}),
      requestTimeoutMs: env.OLLAMA_REQUEST_TIMEOUT_MS,
      maxRetries: env.OLLAMA_MAX_RETRIES,
    };
    this.fetchImplementation = dependencies.fetch ?? fetch;
    this.sleep =
      dependencies.sleep ??
      ((milliseconds) =>
        new Promise((resolve) => setTimeout(resolve, milliseconds)));
    this.random = dependencies.random ?? Math.random;
  }

  async chat(
    prompt: string,
    systemMessage: string,
    structuredOutput?: StructuredOutput,
  ): Promise<string> {
    try {
      return await this.request(
        this.config.primary,
        prompt,
        systemMessage,
        structuredOutput,
      );
    } catch (primaryError) {
      if (!this.config.fallback) throw primaryError;
      try {
        return await this.request(
          this.config.fallback,
          prompt,
          systemMessage,
          structuredOutput,
        );
      } catch (fallbackError) {
        const primaryName =
          this.config.primary.provider === "groq" ? "Groq" : "Ollama";
        const fallbackName =
          this.config.fallback.provider === "groq" ? "Groq" : "Ollama";
        throw new PipelineError(
          "AI_PROVIDERS_FAILED",
          `${primaryName} failed: ${primaryError instanceof Error ? primaryError.message : "unknown error"}; ${fallbackName} fallback failed: ${fallbackError instanceof Error ? fallbackError.message : "unknown error"}`,
          true,
          fallbackError,
        );
      }
    }
  }

  private async request(
    endpoint: ChatEndpoint,
    prompt: string,
    systemMessage: string,
    structuredOutput?: StructuredOutput,
  ): Promise<string> {
    let lastError: unknown;
    const providerName = endpoint.provider === "groq" ? "Groq" : "Ollama";
    const errorPrefix = endpoint.provider.toUpperCase();

    for (let attempt = 0; attempt <= this.config.maxRetries; attempt += 1) {
      const controller = new AbortController();
      const timeout = setTimeout(
        () => controller.abort(),
        this.config.requestTimeoutMs,
      );
      timeout.unref();
      let retryAfter: number | null = null;

      try {
        const response = await this.fetchImplementation(
          endpoint.provider === "groq"
            ? `${endpoint.apiUrl}/chat/completions`
            : `${endpoint.apiUrl}/chat`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${endpoint.apiKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(
              endpoint.provider === "groq"
                ? {
                    model: endpoint.model,
                    messages: [
                      { role: "system", content: systemMessage },
                      { role: "user", content: prompt },
                    ],
                    stream: false,
                    temperature: 0.15,
                    reasoning_effort: "low",
                    reasoning_format: "hidden",
                    response_format: structuredOutput
                      ? {
                          type: "json_schema",
                          json_schema: {
                            name: structuredOutput.name,
                            strict: true,
                            schema: structuredOutput.schema,
                          },
                        }
                      : { type: "json_object" },
                  }
                : {
                    model: endpoint.model,
                    messages: [
                      { role: "system", content: systemMessage },
                      { role: "user", content: prompt },
                    ],
                    stream: false,
                    options: { temperature: 0.15 },
                  },
            ),
            signal: controller.signal,
          },
        );

        if (!response.ok) {
          const message = await responseError(response);
          retryAfter = retryAfterMilliseconds(response);
          if (!isRetryableStatus(response.status)) {
            throw new PipelineError(
              `${errorPrefix}_REQUEST_REJECTED`,
              `${providerName} request failed with HTTP ${response.status}: ${message}`,
              false,
            );
          }
          lastError = new Error(
            `${providerName} request failed with HTTP ${response.status}: ${message}`,
          );
        } else if (endpoint.provider === "groq") {
          const parsed = groqResponseSchema.parse(await response.json());
          return parsed.choices[0]!.message.content ?? "";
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
        await this.sleep(
          Math.min(60_000, retryAfter ?? exponentialDelay + jitter),
        );
      }
    }

    throw new PipelineError(
      `${errorPrefix}_REQUEST_FAILED`,
      lastError instanceof Error
        ? lastError.message
        : `${providerName} request failed after retries`,
      true,
      lastError,
    );
  }
}
