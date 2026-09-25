import { z } from "zod";
import { PipelineError } from "../errors.js";

const startSchema = z.object({
  success: z.union([z.boolean(), z.number()]),
  progress_url: z.string().url(),
});

const progressSchema = z.object({
  success: z.union([z.boolean(), z.number()]).optional(),
  // Pending responses may have an empty URL. Informational progress/text
  // fields are deliberately ignored: they do not determine readiness.
  download_url: z.union([z.string().url(), z.literal("")]).nullish(),
});

const API_HOST = "youtube-info-download-api.p.rapidapi.com";
const API_URL = `https://${API_HOST}/ajax/download.php`;
const PROGRESS_HOSTS = new Set(["p.savenow.to"]);
const DOWNLOAD_HOST_SUFFIX = ".savenow.to";

function providerError(status: number): PipelineError {
  return new PipelineError(
    "RAPIDAPI_YOUTUBE_FAILED",
    `YouTube download provider returned HTTP ${status}`,
    status === 408 || status === 429 || status >= 500,
  );
}

async function readJson(response: Response): Promise<unknown> {
  if (!response.ok) throw providerError(response.status);
  try {
    return await response.json();
  } catch (error) {
    throw new PipelineError(
      "RAPIDAPI_YOUTUBE_INVALID_RESPONSE",
      "YouTube download provider returned invalid JSON",
      true,
      error,
    );
  }
}

function requireProviderUrl(value: string, kind: "progress" | "download"): string {
  const url = new URL(value);
  const allowed =
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    (!url.port || url.port === "443") &&
    (kind === "progress"
      ? PROGRESS_HOSTS.has(url.hostname)
      : url.hostname.endsWith(DOWNLOAD_HOST_SUFFIX));
  if (!allowed) {
    throw new PipelineError(
      "RAPIDAPI_YOUTUBE_UNSAFE_URL",
      `YouTube download provider returned an unexpected ${kind} URL`,
    );
  }
  return url.href;
}

export async function requestRapidApiYouTubeDownload(input: {
  sourceUrl: string;
  apiKey: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  pollIntervalMs?: number;
  maxPolls?: number;
}): Promise<string> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const query = new URLSearchParams({
    // 360p is the format verified end-to-end in the provider playground.
    // Higher qualities can use a different conversion path and are enabled
    // only after separate production validation.
    format: "360",
    add_info: "0",
    url: input.sourceUrl,
    allow_extended_duration: "false",
    no_merge: "false",
  });
  const startResponse = await fetchImpl(`${API_URL}?${query}`, {
    headers: {
      "content-type": "application/json",
      "x-rapidapi-host": API_HOST,
      "x-rapidapi-key": input.apiKey,
    },
    ...(input.signal ? { signal: input.signal } : {}),
  });
  const started = startSchema.safeParse(await readJson(startResponse));
  if (!started.success || !started.data.success) {
    throw new PipelineError(
      "RAPIDAPI_YOUTUBE_INVALID_RESPONSE",
      "YouTube download provider did not start the download",
      true,
    );
  }

  const progressUrl = requireProviderUrl(started.data.progress_url, "progress");
  // Do not leave a queue slot looking active forever when the provider stalls.
  const maxPolls = input.maxPolls ?? 90;
  const pollIntervalMs = input.pollIntervalMs ?? 2_000;
  for (let attempt = 0; attempt < maxPolls; attempt += 1) {
    if (pollIntervalMs > 0) {
      await new Promise<void>((resolve, reject) => {
        const completed = () => {
          input.signal?.removeEventListener("abort", aborted);
          resolve();
        };
        const timer = setTimeout(completed, pollIntervalMs);
        const aborted = () => {
          clearTimeout(timer);
          input.signal?.removeEventListener("abort", aborted);
          reject(input.signal?.reason ?? new DOMException("Aborted", "AbortError"));
        };
        input.signal?.addEventListener("abort", aborted, { once: true });
        if (input.signal?.aborted) aborted();
      });
    }
    const progressResponse = await fetchImpl(progressUrl, {
      ...(input.signal ? { signal: input.signal } : {}),
    });
    const parsed = progressSchema.safeParse(await readJson(progressResponse));
    if (!parsed.success) {
      throw new PipelineError(
        "RAPIDAPI_YOUTUBE_INVALID_RESPONSE",
        `YouTube download provider returned invalid progress data (${parsed.error.issues.map((issue) => issue.path.join(".") || "response").join(", ")})`,
        false,
      );
    }
    if (parsed.data.download_url) {
      return requireProviderUrl(parsed.data.download_url, "download");
    }
    if (parsed.data.success === false || parsed.data.success === 0) {
      throw new PipelineError(
        "RAPIDAPI_YOUTUBE_FAILED",
        "YouTube download provider could not prepare this video",
      );
    }
  }
  throw new PipelineError(
    "RAPIDAPI_YOUTUBE_TIMEOUT",
    "YouTube download provider did not finish in time",
    true,
  );
}
