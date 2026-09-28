import { PipelineError } from "./errors.js";

const APIFY_API_ORIGIN = "https://api.apify.com";

interface ApifyRun {
  id: string;
  status: string;
  defaultDatasetId?: string;
}

interface ApifyDatasetItem {
  downloadedFileUrl?: string;
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new PipelineError("APIFY_INVALID_RESPONSE", `Apify did not return ${field}`, false);
  }
  return value;
}

async function apifyRequest<T>(input: {
  token: string;
  path: string;
  method?: "GET" | "POST";
  body?: unknown;
  signal?: AbortSignal;
}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${APIFY_API_ORIGIN}${input.path}`, {
      method: input.method ?? "GET",
      headers: {
        authorization: `Bearer ${input.token}`,
        ...(input.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
      ...(input.signal ? { signal: input.signal } : {}),
    });
  } catch (error) {
    throw new PipelineError(
      "APIFY_REQUEST_FAILED",
      "Não foi possível conectar ao serviço de download agora.",
      true,
      error,
    );
  }
  if (!response.ok) {
    throw new PipelineError(
      "APIFY_REQUEST_FAILED",
      response.status === 401 || response.status === 403
        ? "A chave do serviço de download está inválida ou sem acesso ao Actor configurado."
        : "O serviço de download recusou a solicitação. Tente novamente mais tarde.",
      response.status === 408 || response.status === 429 || response.status >= 500,
    );
  }
  return (await response.json()) as T;
}

function abortableDelay(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(resolve, milliseconds);
    const abort = () => {
      clearTimeout(timeout);
      reject(new PipelineError("PROCESSING_CANCELED", "Processing was canceled", false));
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
}

function actorPath(actorId: string): string {
  return `/v2/acts/${encodeURIComponent(actorId.replace("/", "~"))}/runs`;
}

function apifyDownloadUrl(value: string, token: string): string {
  const url = new URL(value);
  if (url.protocol !== "https:") {
    throw new PipelineError("APIFY_INVALID_RESPONSE", "Apify returned an unsafe file URL", false);
  }
  if (url.hostname === "api.apify.com" || url.hostname.endsWith(".apify.com")) {
    url.searchParams.set("token", token);
  }
  return url.toString();
}

export async function obtainYouTubeVideoFromApify(input: {
  token: string;
  actorId: string;
  sourceUrl: string;
  preferredQuality: string;
  timeoutMs: number;
  pollIntervalMs: number;
  signal?: AbortSignal;
}): Promise<string> {
  const started = await apifyRequest<{ data?: ApifyRun }>({
    token: input.token,
    path: actorPath(input.actorId),
    method: "POST",
    body: {
      // The Streamers Actor schema expects an array of URL objects, not raw
      // strings. Sending a string makes Apify reject the run with HTTP 400.
      videos: [{ url: input.sourceUrl }],
      storeInKVStore: true,
      preferredQuality: input.preferredQuality,
      preferredFormat: "mp4",
    },
    ...(input.signal ? { signal: input.signal } : {}),
  });
  const runId = requireString(started.data?.id, "a run id");
  const deadline = Date.now() + input.timeoutMs;
  let run = started.data;

  while (run?.status !== "SUCCEEDED") {
    if (Date.now() >= deadline) {
      throw new PipelineError(
        "APIFY_TIMEOUT",
        "O serviço de download demorou mais que o limite permitido para preparar o vídeo.",
        false,
      );
    }
    if (["FAILED", "ABORTED", "TIMED-OUT"].includes(run?.status ?? "")) {
      throw new PipelineError(
        "APIFY_DOWNLOAD_FAILED",
        "O serviço alternativo de download não conseguiu preparar este vídeo. Consulte o suporte com o horário da tentativa.",
        false,
      );
    }
    await abortableDelay(input.pollIntervalMs, input.signal);
    const fetched = await apifyRequest<{ data?: ApifyRun }>({
      token: input.token,
      path: `/v2/actor-runs/${encodeURIComponent(runId)}`,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    run = fetched.data;
  }

  const datasetId = requireString(run.defaultDatasetId, "a dataset id");
  const result = await apifyRequest<{ data?: ApifyDatasetItem[] }>({
    token: input.token,
    path: `/v2/datasets/${encodeURIComponent(datasetId)}/items?clean=true`,
    ...(input.signal ? { signal: input.signal } : {}),
  });
  const fileUrl = result.data?.find((item) => typeof item.downloadedFileUrl === "string")?.downloadedFileUrl;
  return apifyDownloadUrl(requireString(fileUrl, "a downloaded MP4"), input.token);
}
