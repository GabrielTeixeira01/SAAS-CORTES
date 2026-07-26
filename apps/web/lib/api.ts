import type {
  BillingSummary,
  Clip,
  CheckoutSession,
  ProcessingJob,
  Project,
  SubtitleStyle,
  UploadTicket,
  Video,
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
};

type ApiErrorBody = {
  message?: string;
  error?: string | { message?: string };
};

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
  progress?: number | { percent?: number; stage?: string | null; message?: string | null };
  error?: { code?: string | null; message?: string | null } | null;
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

const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3333").replace(
  /\/$/,
  "",
);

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
    typeof job.progress === "number" ? job.progress : (job.progress?.percent ?? 0);
  const progressObject = typeof job.progress === "object" ? job.progress : undefined;
  const errorCode = job.errorCode ?? job.error?.code ?? null;
  const rawErrorMessage = job.errorMessage ?? job.error?.message ?? null;
  const friendlyErrorMessage = errorCode === "YTDLP_DOWNLOAD_FAILED"
    ? "Não foi possível baixar o vídeo pela plataforma de origem. Verifique o link ou tente enviar o arquivo diretamente."
    : rawErrorMessage;
  return {
    id: job.id,
    videoId: job.videoId ?? null,
    clipId: job.clipId ?? null,
    status: job.status,
    progress,
    stage: job.stage ?? progressObject?.message ?? progressObject?.stage ?? null,
    errorCode,
    errorMessage: friendlyErrorMessage,
  };
}

function normalizeClip(clip: ApiClip): Clip {
  return {
    id: clip.id,
    videoId: clip.videoId,
    title: clip.title ?? `Clip ${clip.ordinal ?? ""}`.trim(),
    startMs: clip.startMs ?? Math.round((clip.startSeconds ?? 0) * 1_000),
    endMs: clip.endMs ?? Math.round((clip.endSeconds ?? 0) * 1_000),
    score: clip.score ?? clip.viralScore ?? 0,
    rationale: clip.rationale ?? clip.justification ?? null,
    status: clip.status,
    subtitleStyle: clip.subtitleStyle ?? null,
  };
}

export class ApiClient {
  constructor(private readonly auth: RequestAuth) {}

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const token = await this.auth.getToken();
    const headers = new Headers(init.headers);
    headers.set("accept", "application/json");
    if (init.body && !(init.body instanceof FormData)) {
      headers.set("content-type", "application/json");
    }
    if (token) headers.set("authorization", `Bearer ${token}`);
    if (!token && this.auth.devUserId) headers.set("x-dev-user-id", this.auth.devUserId);

    let response: Response;
    try {
      response = await fetch(`${API_URL}${path}`, {
        ...init,
        headers,
        cache: "no-store",
      });
    } catch (cause) {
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
      const nested = typeof body?.error === "object" ? body.error.message : body?.error;
      throw new Error(body?.message ?? nested ?? `A API respondeu com HTTP ${response.status}.`);
    }

    if (response.status === 204) return undefined as T;
    return unwrap((await response.json()) as T | { data: T });
  }

  async createProject(name: string): Promise<Project> {
    const response = await this.request<Project | { project: Project }>("/v1/projects", {
      method: "POST",
      body: JSON.stringify({ name }),
    });
    return "project" in response ? response.project : response;
  }

  async listProjects(): Promise<Project[]> {
    const response = await this.request<{ projects?: Project[] } | Project[]>("/v1/projects");
    if (Array.isArray(response)) return response;
    return response.projects ?? [];
  }

  async deleteProject(projectId: string): Promise<void> {
    await this.request<void>(`/v1/projects/${projectId}`, { method: "DELETE" });
  }

  async getProject(projectId: string): Promise<{ project: Project; videos: Video[] }> {
    const response = await this.request<{ project: Project; videos?: ApiVideo[] }>(
      `/v1/projects/${projectId}`,
    );
    return {
      project: response.project,
      videos: (response.videos ?? []).map(normalizeVideo),
    };
  }

  async getVideo(videoId: string): Promise<Video> {
    const response = await this.request<ApiVideo | { video: ApiVideo }>(`/v1/videos/${videoId}`);
    return normalizeVideo("video" in response ? response.video : response);
  }

  async createUpload(
    projectId: string,
    file: Pick<File, "name" | "size" | "type">,
  ): Promise<UploadTicket> {
    const response = await this.request<
      UploadTicket | { video: ApiVideo; upload: { url: string; headers?: Record<string, string> } }
    >(`/v1/projects/${projectId}/videos/upload-url`, {
      method: "POST",
      body: JSON.stringify({
        filename: file.name,
        sizeBytes: file.size,
        mimeType: file.type || "video/mp4",
      }),
    });

    if ("upload" in response) {
      return {
        video: normalizeVideo(response.video),
        uploadUrl: response.upload.url,
        ...(response.upload.headers ? { headers: response.upload.headers } : {}),
      };
    }
    return response;
  }

  async uploadFile(ticket: UploadTicket, file: File, onProgress: (value: number) => void) {
    await new Promise<void>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("PUT", ticket.uploadUrl);
      const headers = ticket.headers ?? { "content-type": file.type || "video/mp4" };
      Object.entries(headers).forEach(([key, value]) => xhr.setRequestHeader(key, value));
      xhr.upload.addEventListener("progress", (event) => {
        if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
      });
      xhr.addEventListener("load", () => {
        if (xhr.status >= 200 && xhr.status < 300) resolve();
        else reject(new Error(`O storage recusou o upload (HTTP ${xhr.status}).`));
      });
      xhr.addEventListener("error", () => reject(new Error("O upload foi interrompido.")));
      xhr.send(file);
    });
  }

  async completeUpload(projectId: string, videoId: string, options: ProcessingOptions = {}): Promise<ProcessingJob> {
    const response = await this.request<ApiJob | { job: ApiJob }>(
      `/v1/projects/${projectId}/videos/${videoId}/complete`,
      { method: "POST", body: JSON.stringify({ requestedClipCount: 5, ...options }) },
    );
    return normalizeJob("job" in response ? response.job : response);
  }

  async createFromUrl(projectId: string, url: string, options: ProcessingOptions = {}): Promise<{ video: Video; job: ProcessingJob }> {
    const response = await this.request<{ video: ApiVideo; job: ApiJob }>(`/v1/projects/${projectId}/videos/from-url`, {
      method: "POST",
      body: JSON.stringify({ url, requestedClipCount: 5, ...options }),
    });
    return { video: normalizeVideo(response.video), job: normalizeJob(response.job) };
  }

  async getJob(jobId: string): Promise<ProcessingJob> {
    const response = await this.request<ApiJob | { job: ApiJob }>(`/v1/jobs/${jobId}`);
    return normalizeJob("job" in response ? response.job : response);
  }

  async cancelJob(jobId: string): Promise<ProcessingJob> {
    const response = await this.request<ApiJob | { job: ApiJob }>(`/v1/jobs/${jobId}/cancel`, { method: "POST" });
    return normalizeJob("job" in response ? response.job : response);
  }

  async listClips(projectId: string): Promise<Clip[]> {
    const response = await this.request<ApiClip[] | { clips: ApiClip[] }>(
      `/v1/projects/${projectId}/clips`,
    );
    const clips = Array.isArray(response) ? response : response.clips;
    return clips.map(normalizeClip).sort((a, b) => b.score - a.score);
  }

  async getSourceUrl(videoId: string): Promise<string> {
    const response = await this.request<{ url: string }>(`/v1/videos/${videoId}/source-url`);
    return response.url;
  }

  async getDownloadUrl(clipId: string): Promise<string> {
    const response = await this.request<{ url: string }>(`/v1/clips/${clipId}/download-url`);
    return response.url;
  }

  async updateClip(
    clipId: string,
    input: { startMs: number; endMs: number; subtitleStyle: SubtitleStyle },
  ): Promise<Clip> {
    const response = await this.request<ApiClip | { clip: ApiClip }>(`/v1/clips/${clipId}`, {
      method: "PATCH",
      body: JSON.stringify({
        startSeconds: input.startMs / 1_000,
        endSeconds: input.endMs / 1_000,
        subtitleStyle: input.subtitleStyle,
      }),
    });
    return normalizeClip("clip" in response ? response.clip : response);
  }

  async exportClip(clipId: string): Promise<ProcessingJob> {
    const response = await this.request<ApiJob | { job: ApiJob }>(
      `/v1/clips/${clipId}/export`,
      { method: "POST" },
    );
    return normalizeJob("job" in response ? response.job : response);
  }

  async getBillingSummary(): Promise<BillingSummary> {
    return this.request<BillingSummary>("/v1/billing/subscription");
  }

  async createCheckout(priceId: string, returnOrigin: string): Promise<CheckoutSession> {
    const origin = new URL(returnOrigin).origin;
    return this.request<CheckoutSession>("/v1/billing/checkout", {
      method: "POST",
      body: JSON.stringify({
        priceId,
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
