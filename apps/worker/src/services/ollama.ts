import { z } from "zod";
import { createHash } from "node:crypto";
import { getAiCooldown, setAiCooldown } from "@clipforge/queue";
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
  textOnly?: boolean;
  name: string;
  schema: Record<string, unknown>;
  maxCompletionTokens?: number;
}

export interface OllamaClientDependencies {
  fetch?: typeof fetch;
  sleep?: (milliseconds: number) => Promise<void>;
  random?: () => number;
  cooldown?: { get(key: string): Promise<number>; set(key: string, until: number): Promise<void> };
}

const cooldowns = new Map<string, number>();

export function parseRetryDuration(value: string): number | null {
  const parts = [...value.trim().matchAll(/(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)/g)];
  if (!parts.length || value.replace(/(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)/g, "").trim()) return null;
  const units: Record<string, number> = { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000 };
  return Math.ceil(parts.reduce((sum, part) => sum + Number(part[1]) * units[part[2]!]!, 0)) + 250;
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
  const waitText = message?.match(/try again in\s+((?:\d+(?:\.\d+)?\s*(?:ms|s|m|h|d))+)/i)?.[1];
  const durations = [reset, waitText].flatMap((value) => value ? [parseRetryDuration(value.toLowerCase())] : []).filter((value): value is number => value !== null);
  return durations.length ? Math.max(...durations) : null;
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
  private readonly cooldown: NonNullable<OllamaClientDependencies["cooldown"]>;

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
    // Tests use isolated state. Production shares cooldowns through Redis.
    const local = dependencies.fetch ? new Map<string, number>() : cooldowns;
    this.cooldown = dependencies.cooldown ?? {
      get: async (key) => {
        const cached = local.get(key) ?? 0;
        if (dependencies.fetch || !env.REDIS_URL) return cached;
        return Math.max(cached, await getAiCooldown(key).catch(() => 0));
      },
      set: async (key, until) => {
        local.set(key, Math.max(local.get(key) ?? 0, until));
        if (!dependencies.fetch && env.REDIS_URL) await setAiCooldown(key, until).catch(() => {
          console.warn(JSON.stringify({ event: "ai_cooldown_storage_unavailable" }));
        });
      },
    };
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
          [primaryError, fallbackError].some(
            (error) => !(error instanceof PipelineError) || error.retryable,
          ),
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
    const cooldownKey = createHash("sha256").update(`${endpoint.apiUrl}:${endpoint.model}:${endpoint.apiKey}`).digest("hex");

    for (let attempt = 0; attempt < maximumAttempts; attempt += 1) {
      signal?.throwIfAborted();
      const until = await this.cooldown.get(cooldownKey);
      if (until > Date.now()) throw new PipelineError("AI_PROVIDER_COOLDOWN",
        `${providerName}: cota temporariamente indisponível. Tente após ${new Date(until).toISOString()}.`, false);
      const started = Date.now();
      let httpStatus: number | undefined;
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
                    ...(structuredOutput && !structuredOutput.textOnly && !recoveringJson
                      ? { response_format: {
                          type: "json_schema",
                          json_schema: {
                            name: structuredOutput.name,
                            strict: true,
                            schema: structuredOutput.schema,
                          },
                        } }
                      : {}),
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

        httpStatus = response.status;
        if (!response.ok) {
          const message = await responseError(response);
          // One bounded recovery for generation failures, not for arbitrary 400s.
          // Consumers still validate the complete application contract.
          if (endpoint.provider === "groq" && response.status === 400 &&
              !recoveringJson &&
              /failed to (?:generate|validate) json|generated json does not match/i.test(message)) {
            recoveringJson = true;
            maximumAttempts += 1;
            continue;
          }
          retryAfter = retryAfterMilliseconds(response, message);
          if (response.status === 429 && (retryAfter === null || retryAfter > 5000 || /tokens per day|\bTPD\b/i.test(message))) {
            const blockedUntil = Date.now() + (retryAfter ?? 60_000);
            await this.cooldown.set(cooldownKey, blockedUntil);
            throw new PipelineError("AI_PROVIDER_COOLDOWN",
              `${providerName}: cota esgotada. Tente após ${new Date(blockedUntil).toISOString()}.`, false);
          }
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
        console.info(JSON.stringify({ event: "ai_request_timing", provider: endpoint.provider,
          model: endpoint.model, elapsedMs: Date.now() - started, status: httpStatus ?? "network_error" }));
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
