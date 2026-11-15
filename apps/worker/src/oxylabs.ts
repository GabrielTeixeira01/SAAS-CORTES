import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { createQueueConnection } from "@clipforge/queue";
import { storageConfigFromEnv } from "@clipforge/storage";
import { z } from "zod";
import type { WorkerEnv } from "./env.js";
import { PipelineError } from "./errors.js";

const apiUrl = "https://data.oxylabs.io/v1/queries";
const jobSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]+$/),
  status: z.string(),
});
const checkpointSchema = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]+$/), createdAt: z.number() });
const deadlineMs = 65 * 60_000;

/** Persist the provider job ID so a worker restart resumes polling, not billing. */
export async function requestOxylabsSource(input: {
  url: string;
  jobId: string;
  env: WorkerEnv;
  signal?: AbortSignal;
}): Promise<string> {
  const url = new URL(input.url);
  const videoId = url.hostname === "youtu.be"
    ? url.pathname.slice(1)
    : url.searchParams.get("v") ?? url.pathname.split("/")[2];
  if (!videoId || !/^[A-Za-z0-9_-]{6,64}$/.test(videoId)) {
    throw new PipelineError("OXYLABS_URL_INVALID", "O link do YouTube não contém um ID válido.");
  }

  const config = storageConfigFromEnv();
  let target: URL;
  try {
    target = new URL(input.env.OXYLABS_STORAGE_URL!);
    const endpoint = new URL(config.endpoint ?? `https://${config.accountId}.r2.cloudflarestorage.com`);
    const bucket = target.pathname.split("/")[1];
    if (target.protocol !== "https:" || target.host !== endpoint.host || bucket !== config.bucket ||
        !target.username || !target.password || target.search || target.hash) throw new Error();
  } catch {
    throw new PipelineError("OXYLABS_STORAGE_INVALID", "Configure OXYLABS_STORAGE_URL com credenciais e o endpoint/bucket R2 usados pelo worker.");
  }

  const token = createHash("sha256").update(`${input.jobId}:${videoId}:${target.host}${target.pathname}`).digest("hex");
  const prefix = `${target.pathname.replace(/^\/+|\/+$/g, "").split("/").slice(1).join("/")}/imports/${token}`.replace(/^\/+/, "");
  target.pathname = `/${config.bucket}/${prefix}/`;
  const redis = createQueueConnection();
  const checkpointKey = `youtube:oxylabs:${token}`;
  const authorization = `Basic ${Buffer.from(`${input.env.OXYLABS_USERNAME}:${input.env.OXYLABS_PASSWORD}`).toString("base64")}`;
  const signal = input.signal
    ? AbortSignal.any([input.signal, AbortSignal.timeout(deadlineMs)])
    : AbortSignal.timeout(deadlineMs);

  async function query(suffix: string, body?: object) {
    let response: Response;
    try {
      response = await fetch(`${apiUrl}${suffix}`, {
        method: body ? "POST" : "GET",
        headers: { Authorization: authorization, "Content-Type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
      });
    } catch {
      input.signal?.throwIfAborted();
      throw new PipelineError("OXYLABS_CONNECTION_FAILED", "Falha de conexão com a Oxylabs. Consulte o job antes de reenviar.", !body);
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new PipelineError("OXYLABS_API_FAILED", `A Oxylabs respondeu HTTP ${response.status}.`, !body && (response.status === 429 || response.status >= 500));
    }
    // Never propagate provider payloads: they can include storage credentials.
    try { return jobSchema.parse(await response.json()); }
    catch { throw new PipelineError("OXYLABS_RESPONSE_INVALID", "A Oxylabs retornou uma resposta inesperada."); }
  }

  try {
    const existing = await redis.get(checkpointKey);
    let checkpoint: z.infer<typeof checkpointSchema>;
    if (existing) {
      const parsed = checkpointSchema.safeParse(JSON.parse(existing));
      if (!parsed.success) {
        throw new PipelineError("OXYLABS_SUBMISSION_UNCERTAIN", "Existe um envio Oxylabs sem confirmação. Confira o painel do provedor antes de reenviar.");
      }
      checkpoint = parsed.data;
    } else {
      const createdAt = Date.now();
      // A submission may be accepted even if the HTTP response is lost. Keep
      // this marker until reconciled, rather than creating another paid job.
      const claimed = await redis.set(checkpointKey, JSON.stringify({ createdAt }), "EX", 7 * 86_400, "NX");
      if (!claimed) throw new PipelineError("OXYLABS_ALREADY_SUBMITTING", "Outro processo está enviando esta importação.", true);
      const job = await query("", {
        source: "youtube_download", query: videoId,
        context: [
          { key: "download_type", value: "audio_video" },
          { key: "video_quality", value: String([1080, 720, 480, 360].find((height) => height <= input.env.YTDLP_MAX_HEIGHT)) },
          { key: "audio_language", value: "original" },
        ],
        storage_type: "s3_compatible", storage_url: target.href,
      });
      checkpoint = { id: job.id, createdAt };
      await redis.set(checkpointKey, JSON.stringify(checkpoint), "EX", 7 * 86_400);
    }

    while (Date.now() - checkpoint.createdAt < deadlineMs) {
      signal.throwIfAborted();
      const job = await query(`/${checkpoint.id}`);
      if (job.status === "done") return `${prefix}/${videoId}_${checkpoint.id}.mp4`;
      if (job.status === "faulted") {
        throw new PipelineError("OXYLABS_DOWNLOAD_FAILED", "A Oxylabs não concluiu o download. Consulte o job no painel do provedor.");
      }
      if (!["pending", "processing"].includes(job.status)) {
        throw new PipelineError("OXYLABS_STATUS_UNKNOWN", "A Oxylabs retornou um status de importação inesperado.");
      }
      await delay(10_000, undefined, { signal });
    }
    throw new PipelineError("OXYLABS_DOWNLOAD_TIMEOUT", "O download da Oxylabs ultrapassou o prazo de conclusão.");
  } finally {
    redis.disconnect();
  }
}
