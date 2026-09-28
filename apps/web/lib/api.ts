import type {
  BillingSummary,
  BackgroundMusic,
  CaptionLanguage,
  CaptionPosition,
  CaptionSelection,
  CaptionWord,
  Clip,
  CheckoutSession,
  ProcessingJob,
  Project,
  MusicUploadTicket,
  SubtitleStyle,
  UploadTicket,
  Video,
  VideoEffects,
} from "./types";

type RequestAuth = {
  getToken: () => Promise<string | null>;
  devUserId?: string;
};

export type ProcessingOptions = {
  outputWidth?: number;
  outputHeight?: number;
  trimStartSeconds?: number;
  trimEndSeconds?: number;
  backgroundMusic?: BackgroundMusic | null;
  captions?: CaptionSelection;
  captionLanguage?: CaptionLanguage;
  captionFontSize?: number;
  captionPosition?: CaptionPosition;
};

export type RemoteVideoMetadata = {
  durationSeconds: number;
  title: string | null;
  thumbnailUrl: string | null;
};

type ApiErrorBody = {
  code?: string;
  message?: string;
  error?: string | { code?: string; message?: string };
};

export class ApiRequestError extends Error {
  constructor(
    message: string,
    readonly code: string | undefined,
    readonly status: number,
  ) {
    super(message);
    this.name = "ApiRequestError";
  }
}

type ApiVideo = Partial<Video> & {
  id: string;
  projectId: string;
  filename?: string | null;
  durationSeconds?: number | null;
  status: string;
};

type ApiJob = Omit<Partial<ProcessingJob>, "progress"> & {
  id: string;
  status: string;
  progress?:
    | number
    | { percent?: number; stage?: string | null; message?: string | null };
  error?: { code?: string | null; message?: string | null } | null;
  queue?: {
    position?: number | null;
    estimatedWaitSeconds?: number | null;
  } | null;
};

type ApiClip = Partial<Clip> & {
  id: string;
  videoId: string;
  ordinal?: number;
  startSeconds?: number;
  endSeconds?: number;
  viralScore?: number;
  justification?: string | null;
  status: string;
};

export type CursorPage<T> = {
  items: T[];
  nextCursor: string | null;
};

const API_URL = "/api";

function abortedUploadError(): DOMException {
  return new DOMException("Upload cancelado.", "AbortError");
}

async function uploadWithXhr({
  url,
  headers,
  file,
  onProgress,
  rejectedMessage,
  interruptedMessage,
  signal,
}: {
  url: string;
  headers: Record<string, string>;
  file: File;
  onProgress: (value: number) => void;
  rejectedMessage: (status: number) => string;
  interruptedMessage: string;
  signal?: AbortSignal;
}): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortedUploadError());
      return;
    }

    const xhr = new XMLHttpRequest();
    let settled = false;
    const abortUpload = () => xhr.abort();
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", abortUpload);
      callback();
    };

    xhr.open("PUT", url);
    Object.entries(headers).forEach(([key, value]) =>
      xhr.setRequestHeader(key, value),
    );
    xhr.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable)
        onProgress(Math.round((event.loaded / event.total) * 100));
    });
    xhr.addEventListener("load", () => {
      if (xhr.status >= 200 && xhr.status < 300) finish(resolve);
      else finish(() => reject(new Error(rejectedMessage(xhr.status))));
    });
    xhr.addEventListener("error", () =>
      finish(() => reject(new Error(interruptedMessage))),
    );
    xhr.addEventListener("abort", () =>
      finish(() => reject(abortedUploadError())),
    );
    signal?.addEventListener("abort", abortUpload, { once: true });
    xhr.send(file);
  });
}

async function uploadPartWithXhr(input: {
  url: string;
  body: Blob;
  signal?: AbortSignal;
  onProgress?: (bytes: number) => void;
}): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    if (input.signal?.aborted) return reject(abortedUploadError());
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    xhr.open("PUT", input.url);
    xhr.timeout = 10 * 60 * 1000;
    xhr.addEventListener("loadend", () => input.signal?.removeEventListener("abort", abort));
    xhr.upload.addEventListener("progress", (event) => input.onProgress?.(event.loaded));
    xhr.addEventListener("timeout", () => reject(new Error("O envio desta parte demorou demais. Tentando novamente.")));
    xhr.addEventListener("load", () => {
      input.signal?.removeEventListener("abort", abort);
      if (xhr.status < 200 || xhr.status >= 300) {
        reject(new Error(`O storage recusou uma parte do upload (HTTP ${xhr.status}).`));
        return;
      }
      const etag = xhr.getResponseHeader("etag");
      if (!etag) {
        reject(new Error("O storage não expôs o ETag necessário para concluir o upload."));
        return;
      }
      resolve(etag);
    });
    xhr.addEventListener("error", () => reject(new Error("Uma parte do upload foi interrompida.")));
    xhr.addEventListener("abort", () => reject(abortedUploadError()));
    input.signal?.addEventListener("abort", abort, { once: true });
    xhr.send(input.body);
  });
}

async function retryUploadPart(input: {
  url: string;
  body: Blob;
  signal?: AbortSignal;
  onProgress?: (bytes: number) => void;
  refreshUrl?: () => Promise<string>;
}): Promise<string> {
  let lastError: unknown;
  let url = input.url;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      if (attempt > 0 && input.refreshUrl) url = await input.refreshUrl();
      input.onProgress?.(0);
      return await uploadPartWithXhr({ ...input, url });
    } catch (error) {
      if (input.signal?.aborted) throw error;
      lastError = error;
      if (attempt < 2) await new Promise((resolve) => window.setTimeout(resolve, 500 * 2 ** attempt));
    }
  }
  throw lastError;
}

function unwrap<T>(payload: T | { data: T }): T {
  if (
    payload &&
    typeof payload === "object" &&
    "data" in payload &&
    (payload as { data?: T }).data !== undefined
  ) {
    return (payload as { data: T }).data;
  }
  return payload as T;
}

function normalizeVideo(video: ApiVideo): Video {
  return {
    id: video.id,
    projectId: video.projectId,
    originalName: video.originalName ?? video.filename ?? null,
    sourceUrl: video.sourceUrl ?? null,
    durationMs:
      video.durationMs ??
      (video.durationSeconds === null || video.durationSeconds === undefined
        ? null
        : Math.round(video.durationSeconds * 1_000)),
    status: video.status,
  };
}

function normalizeJob(job: ApiJob): ProcessingJob {
  const progress =
    typeof job.progress === "number"
      ? job.progress
      : (job.progress?.percent ?? 0);
  const progressObject =
    typeof job.progress === "object" ? job.progress : undefined;
  const errorCode = job.errorCode ?? job.error?.code ?? null;
  const rawErrorMessage = job.errorMessage ?? job.error?.message ?? null;
  const friendlyErrorMessage =
    errorCode === "AI_PROVIDERS_FAILED" || errorCode === "AI_PROVIDER_COOLDOWN"
      ? "A análise por IA está temporariamente indisponível. Tente novamente mais tarde ou entre em contato com o suporte."
      : errorCode === "SOURCE_TOO_LONG"
      ? "A duração do vídeo excede o limite configurado para processamento. Envie um trecho menor."
      : errorCode === "SOURCE_TOO_LARGE"
      ? "O arquivo excede o limite de tamanho configurado no servidor. Envie uma versão menor."
      : errorCode === "YTDLP_BOT_BLOCKED"
      ? "O YouTube exigiu uma verificação ou limitou esta tentativa de download. Você pode enviar o arquivo diretamente para processá-lo."
      : errorCode === "YTDLP_DOWNLOAD_FAILED"
      ? "O servidor não conseguiu baixar este vídeo do YouTube. Consulte o suporte com o horário da tentativa para identificar a causa."
      : errorCode === "APIFY_TIMEOUT"
      ? "O serviço de download demorou mais que o limite para preparar este vídeo. Tente novamente mais tarde ou envie o arquivo diretamente."
      : errorCode === "APIFY_DOWNLOAD_FAILED"
      ? "O serviço alternativo de download não conseguiu preparar este vídeo. Consulte o suporte com o horário da tentativa."
      : errorCode === "APIFY_REQUEST_FAILED"
      ? "O serviço de download está temporariamente indisponível. Tente novamente em alguns minutos."
      : rawErrorMessage;
  return {
    id: job.id,
    projectId: job.projectId ?? null,
    videoId: job.videoId ?? null,
    clipId: job.clipId ?? null,
    status: job.status,
    progress,
    stage:
      job.stage ?? progressObject?.message ?? progressObject?.stage ?? null,
    errorCode,
    errorMessage: friendlyErrorMessage,
    queuePosition: job.queue?.position ?? null,
    estimatedWaitSeconds: job.queue?.estimatedWaitSeconds ?? null,
  };
}

function normalizeClip(clip: ApiClip): Clip {
  return {
    id: clip.id,
    projectId: clip.projectId ?? "",
    videoId: clip.videoId,
    title: clip.title ?? `Clip ${clip.ordinal ?? ""}`.trim(),
    startMs: clip.startMs ?? Math.round((clip.startSeconds ?? 0) * 1_000),
    endMs: clip.endMs ?? Math.round((clip.endSeconds ?? 0) * 1_000),
    score: clip.score ?? clip.viralScore ?? 0,
    rationale: clip.rationale ?? clip.justification ?? null,
    status: clip.status,
    output: clip.output ?? null,
    subtitleStyle: clip.subtitleStyle ?? null,
    captions: clip.captions ?? { enabled: true, presetId: "KARAOKE" },
    backgroundMusic: clip.backgroundMusic ?? null,
    effects: clip.effects,
    reframe: clip.reframe,
    cropTrack: clip.cropTrack,
  };
}

export class ApiClient {
  constructor(private readonly auth: RequestAuth) {}

  private async fetchResponse(
    path: string,
    init: RequestInit = {},
  ): Promise<Response> {
    const token = await this.auth.getToken();
    const headers = new Headers(init.headers);
    headers.set("accept", "application/json");
    if (init.body && !(init.body instanceof FormData)) {
      headers.set("content-type", "application/json");
    }
    if (token) headers.set("authorization", `Bearer ${token}`);
    if (!token && this.auth.devUserId)
      headers.set("x-dev-user-id", this.auth.devUserId);

    let response: Response;
    try {
      response = await fetch(`${API_URL}${path}`, {
        ...init,
        headers,
        cache: "no-store",
        credentials: "include",
      });
    } catch (cause) {
      if (init.signal?.aborted) throw cause;
      throw new Error(
        "Não foi possível conectar ao servidor de processamento. Aguarde alguns segundos e tente novamente.",
        { cause },
      );
    }

    if (!response.ok) {
      let body: ApiErrorBody | undefined;
      try {
        body = (await response.json()) as ApiErrorBody;
      } catch {
        // Keep the HTTP fallback below when a proxy returns plain text.
      }
      const nested =
        typeof body?.error === "object" ? body.error.message : body?.error;
      const code =
        typeof body?.error === "object" ? body.error.code : body?.code;
      const message =
        response.status === 401
          ? "Sua sessão expirou ou não está disponível neste domínio. Entre novamente para continuar."
          : body?.message ??
            nested ??
            `A API respondeu com HTTP ${response.status}.`;
      if (response.status === 401 && typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent("clipforge:auth-expired", { detail: { code } }),
        );
      }
      throw new ApiRequestError(
        message,
        code,
        response.status,
      );
    }

    return response;
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await this.fetchResponse(path, init);

    if (response.status === 204) return undefined as T;
    return unwrap((await response.json()) as T | { data: T });
  }

  async createProject(name: string, signal?: AbortSignal): Promise<Project> {
    const response = await this.request<Project | { project: Project }>(
      "/v1/projects",
      {
        method: "POST",
        body: JSON.stringify({ name }),
        signal,
      },
    );
    return "project" in response ? response.project : response;
  }

  async listProjects(input: { cursor?: string; search?: string; limit?: number } = {}): Promise<CursorPage<Project>> {
    const params = new URLSearchParams();
    if (input.cursor) params.set("cursor", input.cursor);
    if (input.search?.trim()) params.set("search", input.search.trim());
    if (input.limit) params.set("limit", String(input.limit));
    const response = await this.request<
      { projects?: Project[]; nextCursor?: string | null } | Project[]
    >(
      `/v1/projects${params.size ? `?${params.toString()}` : ""}`,
    );
    if (Array.isArray(response)) return { items: response, nextCursor: null };
    return { items: response.projects ?? [], nextCursor: response.nextCursor ?? null };
  }

  async cleanupCanceledArtifacts(): Promise<{ videos: number; clips: number }> {
    const response = await this.request<{ cleanup: { videos: number; clips: number } }>(
      "/v1/projects/cleanup-canceled",
      { method: "POST" },
    );
    return response.cleanup;
  }

  async renameProject(projectId: string, name: string): Promise<Project> {
    const response = await this.request<Project | { project: Project }>(
      `/v1/projects/${projectId}`,
      {
        method: "PATCH",
        body: JSON.stringify({ name }),
      },
    );
    return "project" in response ? response.project : response;
  }

  async deleteProject(projectId: string): Promise<void> {
    await this.request<void>(`/v1/projects/${projectId}`, { method: "DELETE" });
  }

  async getProject(
    projectId: string,
  ): Promise<{ project: Project; videos: Video[] }> {
    const response = await this.request<{
      project: Project;
      videos?: ApiVideo[];
    }>(`/v1/projects/${projectId}`);
    return {
      project: response.project,
      videos: (response.videos ?? []).map(normalizeVideo),
    };
  }

  async getVideo(videoId: string): Promise<Video> {
    const response = await this.request<ApiVideo | { video: ApiVideo }>(
      `/v1/videos/${videoId}`,
    );
    return normalizeVideo("video" in response ? response.video : response);
  }

  async createUpload(
    projectId: string,
    file: Pick<File, "name" | "size" | "type">,
    signal?: AbortSignal,
  ): Promise<UploadTicket> {
    const response = await this.request<
      | UploadTicket
      | {
          video: ApiVideo;
          upload:
            | { method: "PUT"; url: string; headers?: Record<string, string> }
            | { method: "MULTIPART"; uploadId: string; partSize: number; parts: Array<{ partNumber: number; url: string }> };
        }
    >(`/v1/projects/${projectId}/videos/upload-url`, {
      method: "POST",
      body: JSON.stringify({
        filename: file.name,
        sizeBytes: file.size,
        mimeType: ({ mp4: "video/mp4", mov: "video/quicktime", mkv: "video/x-matroska", webm: "video/webm" } as Record<string, string>)[file.name.split(".").pop()?.toLowerCase() ?? ""] ?? file.type ?? "video/mp4",
      }),
      signal,
    });

    if ("upload" in response) {
      if (response.upload.method === "MULTIPART") {
        return {
          video: normalizeVideo(response.video),
          multipart: {
            uploadId: response.upload.uploadId,
            partSize: response.upload.partSize,
            parts: response.upload.parts,
          },
        };
      }
      return {
        video: normalizeVideo(response.video),
        uploadUrl: response.upload.url,
        ...(response.upload.headers
          ? { headers: response.upload.headers }
          : {}),
      };
    }
    return response;
  }

  async uploadFile(
    ticket: UploadTicket,
    file: File,
    onProgress: (value: number) => void,
    signal?: AbortSignal,
  ) {
    if (ticket.multipart) {
      const completed: Array<{ partNumber: number; etag: string }> = [];
      const partProgress = new Map<number, number>();
      const startedAt = Date.now();
      const controller = new AbortController();
      const abort = () => controller.abort();
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) controller.abort();
      let nextIndex = 0;
      const workers = Array.from({ length: Math.min(3, ticket.multipart.parts.length) }, async () => {
        while (nextIndex < ticket.multipart!.parts.length) {
          const part = ticket.multipart!.parts[nextIndex++];
          if (!part) return;
          const start = (part.partNumber - 1) * ticket.multipart!.partSize;
          const body = file.slice(start, Math.min(file.size, start + ticket.multipart!.partSize));
          const refreshUrl = async () => {
            const response = await this.request<{ url: string }>(
              `/v1/projects/${ticket.video.projectId}/videos/${ticket.video.id}/multipart-part-url`,
              { method: "POST", body: JSON.stringify({ uploadId: ticket.multipart!.uploadId, partNumber: part.partNumber }), signal: controller.signal },
            );
            return response.url;
          };
          const url = Date.now() - startedAt > 60_000 ? await refreshUrl() : part.url;
          const etag = await retryUploadPart({ url, body, signal: controller.signal, refreshUrl,
            onProgress: (bytes) => {
              partProgress.set(part.partNumber, Math.min(bytes, body.size));
              const uploaded = Array.from(partProgress.values()).reduce((sum, value) => sum + value, 0);
              onProgress(Math.min(99, Math.round(uploaded / file.size * 100)));
            },
          });
          completed.push({ partNumber: part.partNumber, etag });
          partProgress.set(part.partNumber, body.size);
        }
      });
      try {
        await Promise.all(workers);
      } catch (error) {
        controller.abort();
        await Promise.allSettled(workers);
        throw error;
      } finally {
        signal?.removeEventListener("abort", abort);
      }
      completed.sort((a, b) => a.partNumber - b.partNumber);
      await this.request(
        `/v1/projects/${ticket.video.projectId}/videos/${ticket.video.id}/multipart-complete`,
        { method: "POST", body: JSON.stringify({ uploadId: ticket.multipart.uploadId, parts: completed }), signal },
      );
      onProgress(100);
      return;
    }
    if (!ticket.uploadUrl) throw new Error("A API não retornou uma URL de upload.");
    await uploadWithXhr({
      url: ticket.uploadUrl,
      headers: ticket.headers ?? { "content-type": file.type || "video/mp4" },
      file,
      onProgress,
      rejectedMessage: (status) =>
        `O storage recusou o upload (HTTP ${status}).`,
      interruptedMessage: "O upload foi interrompido.",
      signal,
    });
  }

  async inspectVideoUrl(url: string): Promise<RemoteVideoMetadata> {
    return this.request<RemoteVideoMetadata>("/v1/videos/url-metadata", {
      method: "POST",
      body: JSON.stringify({ url }),
    });
  }

  async getUploadLimits(): Promise<{ maxBytes: number; maxDurationSeconds: number }> {
    return this.request("/v1/videos/upload-limits");
  }

  async createMusicUpload(
    projectId: string,
    file: File,
    signal?: AbortSignal,
  ): Promise<MusicUploadTicket> {
    const lowerName = file.name.toLowerCase();
    const fallbackType = lowerName.endsWith(".wav")
      ? "audio/wav"
      : lowerName.endsWith(".m4a")
        ? "audio/mp4"
        : lowerName.endsWith(".ogg")
          ? "audio/ogg"
          : "audio/mpeg";
    const response = await this.request<{
      music: { storageKey: string; filename: string };
      upload: { url: string; headers?: Record<string, string> };
    }>(`/v1/projects/${projectId}/music/upload-url`, {
      method: "POST",
      body: JSON.stringify({
        filename: file.name,
        sizeBytes: file.size,
        mimeType: file.type || fallbackType,
      }),
      signal,
    });
    return {
      storageKey: response.music.storageKey,
      filename: response.music.filename,
      uploadUrl: response.upload.url,
      ...(response.upload.headers ? { headers: response.upload.headers } : {}),
    };
  }

  async uploadMusicFile(
    ticket: MusicUploadTicket,
    file: File,
    onProgress: (value: number) => void = () => undefined,
    signal?: AbortSignal,
  ): Promise<void> {
    await uploadWithXhr({
      url: ticket.uploadUrl,
      headers: ticket.headers ?? { "content-type": file.type || "audio/mpeg" },
      file,
      onProgress,
      rejectedMessage: (status) =>
        `O storage recusou a música (HTTP ${status}).`,
      interruptedMessage: "O upload da música foi interrompido.",
      signal,
    });
  }

  async completeUpload(
    projectId: string,
    videoId: string,
    options: ProcessingOptions = {},
    signal?: AbortSignal,
  ): Promise<ProcessingJob> {
    const response = await this.request<ApiJob | { job: ApiJob }>(
      `/v1/projects/${projectId}/videos/${videoId}/complete`,
      {
        method: "POST",
        body: JSON.stringify({ requestedClipCount: 6, ...options }),
        signal,
      },
    );
    return normalizeJob("job" in response ? response.job : response);
  }

  async createFromUrl(
    projectId: string,
    url: string,
    options: ProcessingOptions = {},
    signal?: AbortSignal,
  ): Promise<{ video: Video; job: ProcessingJob }> {
    const response = await this.request<{ video: ApiVideo; job: ApiJob }>(
      `/v1/projects/${projectId}/videos/from-url`,
      {
        method: "POST",
        body: JSON.stringify({ url, requestedClipCount: 6, ...options }),
        signal,
      },
    );
    return {
      video: normalizeVideo(response.video),
      job: normalizeJob(response.job),
    };
  }

  async getJob(jobId: string): Promise<ProcessingJob> {
    const response = await this.request<ApiJob | { job: ApiJob }>(
      `/v1/jobs/${jobId}`,
    );
    return normalizeJob("job" in response ? response.job : response);
  }

  async cancelJob(jobId: string): Promise<ProcessingJob> {
    const response = await this.request<ApiJob | { job: ApiJob }>(
      `/v1/jobs/${jobId}/cancel`,
      { method: "POST" },
    );
    return normalizeJob("job" in response ? response.job : response);
  }

  async listClips(
    projectId: string,
    input: { cursor?: string; status?: string; limit?: number } = {},
  ): Promise<CursorPage<Clip>> {
    const params = new URLSearchParams();
    if (input.cursor) params.set("cursor", input.cursor);
    if (input.status) params.set("status", input.status);
    if (input.limit) params.set("limit", String(input.limit));
    const response = await this.request<
      ApiClip[] | { clips: ApiClip[]; nextCursor?: string | null }
    >(
      `/v1/projects/${projectId}/clips${params.size ? `?${params.toString()}` : ""}`,
    );
    const clips = Array.isArray(response) ? response : response.clips;
    return {
      items: clips.map(normalizeClip).sort((a, b) => b.score - a.score),
      nextCursor: Array.isArray(response) ? null : response.nextCursor ?? null,
    };
  }

  async getSourceUrl(videoId: string): Promise<string> {
    const response = await this.request<{ url: string }>(
      `/v1/videos/${videoId}/source-url`,
    );
    return response.url;
  }

  async getDownloadUrl(clipId: string): Promise<string> {
    const response = await this.request<{ url: string }>(
      `/v1/clips/${clipId}/download-url`,
    );
    return response.url;
  }

  async getClipPreviewUrl(clipId: string): Promise<string> {
    const response = await this.request<{ url: string }>(
      `/v1/clips/${clipId}/preview-url`,
    );
    return response.url;
  }

  getProjectClipsDownloadUrl(projectId: string): string {
    return `${API_URL}/v1/projects/${encodeURIComponent(projectId)}/clips/download-all`;
  }
  async getShareFile(clipId: string, filename: string): Promise<File> {
    const response = await this.fetchResponse(`/v1/clips/${clipId}/share-file`);
    const blob = await response.blob();
    return new File([blob], filename, { type: blob.type || "video/mp4" });
  }

  async listActiveJobs(): Promise<ProcessingJob[]> {
    const response = await this.request<{ jobs?: ApiJob[] } | ApiJob[]>(
      "/v1/jobs/active",
    );
    const jobs = Array.isArray(response) ? response : (response.jobs ?? []);
    return jobs.map(normalizeJob);
  }

  async listProjectJobs(projectId: string): Promise<ProcessingJob[]> {
    const response = await this.request<{ jobs?: ApiJob[] } | ApiJob[]>(
      `/v1/projects/${projectId}/jobs`,
    );
    const jobs = Array.isArray(response) ? response : (response.jobs ?? []);
    return jobs.map(normalizeJob);
  }

  async getCaptionWords(clipId: string): Promise<CaptionWord[]> {
    const response = await this.request<{ words: CaptionWord[] }>(
      `/v1/clips/${clipId}/caption-words`,
    );
    return response.words;
  }

  async updateClip(
    clipId: string,
    input: {
      startMs: number;
      endMs: number;
      subtitleStyle: SubtitleStyle;
      backgroundMusic: BackgroundMusic | null;
      captions: CaptionSelection;
      effects?: VideoEffects;
      reframe?: import("./types").Reframe;
    },
  ): Promise<Clip> {
    const response = await this.request<ApiClip | { clip: ApiClip }>(
      `/v1/clips/${clipId}`,
      {
        method: "PATCH",
        body: JSON.stringify({
          startSeconds: input.startMs / 1_000,
          endSeconds: input.endMs / 1_000,
          subtitleStyle: input.subtitleStyle,
          backgroundMusic: input.backgroundMusic,
          captions: input.captions,
          ...(input.effects ? { effects: input.effects } : {}),
          ...(input.reframe ? { reframe: input.reframe } : {}),
        }),
      },
    );
    return normalizeClip("clip" in response ? response.clip : response);
  }

  async renameClip(clipId: string, title: string): Promise<Clip> {
    const response = await this.request<ApiClip | { clip: ApiClip }>(
      `/v1/clips/${clipId}`,
      {
        method: "PATCH",
        body: JSON.stringify({ title }),
      },
    );
    return normalizeClip("clip" in response ? response.clip : response);
  }

  async exportClip(clipId: string): Promise<ProcessingJob> {
    const response = await this.request<ApiJob | { job: ApiJob }>(
      `/v1/clips/${clipId}/export`,
      { method: "POST" },
    );
    return normalizeJob("job" in response ? response.job : response);
  }

  async splitClip(
    clipId: string,
    positionMs: number,
  ): Promise<{ left: Clip; right: Clip }> {
    const response = await this.request<{ left: ApiClip; right: ApiClip }>(
      `/v1/clips/${clipId}/split`,
      {
        method: "POST",
        body: JSON.stringify({ positionSeconds: positionMs / 1_000 }),
      },
    );
    return {
      left: normalizeClip(response.left),
      right: normalizeClip(response.right),
    };
  }

  async getBillingSummary(): Promise<BillingSummary> {
    return this.request<BillingSummary>("/v1/billing/subscription");
  }

  async getBillingPlans(): Promise<{ plans: import("./types").BillingPlan[] }> {
    return this.request<{ plans: import("./types").BillingPlan[] }>(
      "/v1/billing/plans",
    );
  }

  async createCheckout(
    plan: "STARTER" | "PRO",
    billingCycle: "MONTHLY" | "ANNUAL",
    returnOrigin: string,
  ): Promise<CheckoutSession> {
    const origin = new URL(returnOrigin).origin;
    return this.request<CheckoutSession>("/v1/billing/checkout", {
      method: "POST",
      body: JSON.stringify({
        plan,
        billingCycle,
        successUrl: `${origin}/?checkout=success`,
        cancelUrl: `${origin}/?checkout=canceled`,
      }),
    });
  }

  async createBillingPortal(returnOrigin: string): Promise<{ url: string }> {
    const origin = new URL(returnOrigin).origin;
    return this.request<{ url: string }>("/v1/billing/portal", {
      method: "POST",
      body: JSON.stringify({ returnUrl: `${origin}/?checkout=portal` }),
    });
  }
}
