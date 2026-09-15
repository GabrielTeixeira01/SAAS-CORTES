import { z } from "zod";
import { setTimeout as delay } from "node:timers/promises";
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
  maxCompletionTokens?: number;
}

export interface OllamaClientDependencies {
  fetch?: typeof fetch;
  sleep?: (milliseconds: number) => Promise<void>;
  random?: () => number;
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function retryAfterMilliseconds(response: Response, message?: string): number | null {
  const header = response.headers.get("retry-after");
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1_000) + 250;
    const date = Date.parse(header);
    if (Number.isFinite(date)) return Math.max(0, date - Date.now()) + 250;
  }

  const reset = response.headers.get("x-ratelimit-reset-tokens");
  const waitText = reset ?? message?.match(/try again in\s+([\d.]+\s*(?:ms|s))/i)?.[1];
  const waitMatch = waitText?.trim().match(/^([\d.]+)\s*(ms|s)$/i);
  if (!waitMatch) return null;
  const value = Number(waitMatch[1]);
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.ceil(value * (waitMatch[2]!.toLowerCase() === "s" ? 1_000 : 1)) + 250;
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
  private readonly sleep: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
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
      ((milliseconds, signal) => delay(milliseconds, undefined, { signal }));
    this.random = dependencies.random ?? Math.random;
  }

  async chat(
    prompt: string,
    systemMessage: string,
    structuredOutput?: StructuredOutput,
    signal?: AbortSignal,
  ): Promise<string> {
    try {
      return await this.request(
        this.config.primary,
        prompt,
        systemMessage,
        structuredOutput,
        signal,
      );
    } catch (primaryError) {
      signal?.throwIfAborted();
      if (!this.config.fallback) throw primaryError;
      try {
        return await this.request(
          this.config.fallback,
          prompt,
          systemMessage,
          structuredOutput,
          signal,
        );
      } catch (fallbackError) {
        signal?.throwIfAborted();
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
    signal?: AbortSignal,
  ): Promise<string> {
    let lastError: unknown;
    let recoveringJson = false;
    let maximumAttempts = this.config.maxRetries + 1;
    const providerName = endpoint.provider === "groq" ? "Groq" : "Ollama";
    const errorPrefix = endpoint.provider.toUpperCase();

    for (let attempt = 0; attempt < maximumAttempts; attempt += 1) {
      signal?.throwIfAborted();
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
                      { role: "system", content: recoveringJson
                        ? `${systemMessage}\nThe previous generation failed JSON validation. Return a single complete JSON object, no Markdown or commentary. Escape quotes inside strings.${structuredOutput ? ` Match this JSON schema exactly: ${JSON.stringify(structuredOutput.schema)}` : ""}`
                        : systemMessage },
                      { role: "user", content: prompt },
                    ],
                    stream: false,
                    temperature: 0.15,
                    reasoning_effort: "low",
                    reasoning_format: "hidden",
                    ...(structuredOutput?.maxCompletionTokens
                      ? { max_completion_tokens: structuredOutput.maxCompletionTokens }
                      : {}),
                    response_format: structuredOutput && !recoveringJson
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
                      { role: "system", content: recoveringJson
                        ? `${systemMessage}\nThe previous generation failed JSON validation. Return a single complete JSON object, no Markdown or commentary. Escape quotes inside strings.${structuredOutput ? ` Match this JSON schema exactly: ${JSON.stringify(structuredOutput.schema)}` : ""}`
                        : systemMessage },
                      { role: "user", content: prompt },
                    ],
                    stream: false,
                    options: { temperature: 0.15 },
                  },
            ),
            signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal,
          },
        );

        if (!response.ok) {
          const message = await responseError(response);
          // One bounded recovery for generation failures, not for arbitrary 400s.
          // Consumers still validate the complete application contract.
          if (endpoint.provider === "groq" && response.status === 400 &&
              !recoveringJson && /failed to generate json/i.test(message)) {
            recoveringJson = true;
            maximumAttempts += 1;
            continue;
          }
          retryAfter = retryAfterMilliseconds(response, message);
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
        signal?.throwIfAborted();
        if (error instanceof PipelineError && !error.retryable) throw error;
        lastError = error;
      } finally {
        clearTimeout(timeout);
      }

      if (attempt + 1 < maximumAttempts) {
        const exponentialDelay = Math.min(30_000, 1_000 * 2 ** attempt);
        const jitter = Math.round(exponentialDelay * 0.2 * this.random());
        const milliseconds = Math.min(60_000, retryAfter ?? exponentialDelay + jitter);
        await (signal ? this.sleep(milliseconds, signal) : this.sleep(milliseconds));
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
