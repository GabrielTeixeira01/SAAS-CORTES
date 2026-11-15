import { execFile } from "node:child_process";
import { resolveYouTubeMetadataUrl } from "./remote-video-url.js";

export interface RemoteVideoMetadata {
  durationSeconds: number;
  title: string | null;
  thumbnailUrl: string | null;
}

type YtDlpMetadata = {
  duration?: unknown;
  title?: unknown;
  thumbnail?: unknown;
};

type YouTubeVideoResource = {
  snippet?: {
    title?: unknown;
    thumbnails?: Record<string, { url?: unknown }>;
  };
  contentDetails?: { duration?: unknown };
  status?: { privacyStatus?: unknown; uploadStatus?: unknown };
};

type YouTubeVideosListResponse = {
  items?: YouTubeVideoResource[];
  error?: { message?: unknown };
};

export class YouTubeVideoUnavailableError extends Error {
  constructor(
    message = "O vídeo não existe, é privado ou não está disponível.",
  ) {
    super(message);
    this.name = "YouTubeVideoUnavailableError";
  }
}

export class YouTubeApiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "YouTubeApiError";
  }
}

export class MetadataInspectionBusyError extends Error {
  constructor() {
    super("Remote video metadata inspection capacity is exhausted");
    this.name = "MetadataInspectionBusyError";
  }
}

export class MetadataInspectionTimeoutError extends Error {
  constructor() {
    super("Remote video metadata inspection timed out");
    this.name = "MetadataInspectionTimeoutError";
  }
}

type YtDlpRunner = (input: {
  executable: string;
  url: string;
  timeoutMs: number;
}) => Promise<string>;

const maximumMetadataOutputBytes = 8 * 1024 * 1024;
let activeInspections = 0;

function parseIso8601Duration(value: unknown): number {
  if (typeof value !== "string") return Number.NaN;
  const match = value.match(
    /^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/,
  );
  if (!match) return Number.NaN;
  const [, days = "0", hours = "0", minutes = "0", seconds = "0"] = match;
  return (
    Number(days) * 86_400 +
    Number(hours) * 3_600 +
    Number(minutes) * 60 +
    Number(seconds)
  );
}

function videoIdFromCanonicalUrl(url: URL): string {
  const videoId = url.searchParams.get("v");
  if (!videoId) throw new YouTubeVideoUnavailableError();
  return videoId;
}

function bestThumbnail(
  thumbnails: Record<string, { url?: unknown }> | undefined,
): string | null {
  if (!thumbnails || typeof thumbnails !== "object") return null;
  for (const quality of ["maxres", "standard", "high", "medium", "default"]) {
    const value = thumbnails[quality]?.url;
    if (typeof value === "string" && value.startsWith("https://")) return value;
  }
  return null;
}

async function inspectWithYouTubeApi(input: {
  url: URL;
  apiKey: string;
  timeoutMs: number;
  fetchImpl: typeof fetch;
}): Promise<RemoteVideoMetadata> {
  const endpoint = new URL("https://www.googleapis.com/youtube/v3/videos");
  endpoint.searchParams.set("part", "snippet,contentDetails,status");
  endpoint.searchParams.set("id", videoIdFromCanonicalUrl(input.url));
  endpoint.searchParams.set("key", input.apiKey);

  let response: Response;
  try {
    response = await input.fetchImpl(endpoint, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(input.timeoutMs),
    });
  } catch (error) {
    if (
      error instanceof Error &&
      (error.name === "TimeoutError" || error.name === "AbortError")
    ) {
      throw new MetadataInspectionTimeoutError();
    }
    throw new YouTubeApiError("Não foi possível consultar a API do YouTube.");
  }

  const body = (await response
    .json()
    .catch(() => ({}))) as YouTubeVideosListResponse;
  if (!response.ok) {
    const detail =
      typeof body.error?.message === "string" ? body.error.message : null;
    throw new YouTubeApiError(
      detail
        ? `YouTube Data API: ${detail}`
        : `YouTube Data API retornou HTTP ${response.status}.`,
    );
  }

  const video = body.items?.[0];
  if (!video) throw new YouTubeVideoUnavailableError();
  if (
    video.status?.privacyStatus === "private" ||
    ["deleted", "failed", "rejected"].includes(
      String(video.status?.uploadStatus ?? ""),
    )
  ) {
    throw new YouTubeVideoUnavailableError();
  }

  const durationSeconds = parseIso8601Duration(video.contentDetails?.duration);
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    throw new YouTubeVideoUnavailableError(
      "A API do YouTube não informou uma duração válida.",
    );
  }

  return {
    durationSeconds,
    title:
      typeof video.snippet?.title === "string" && video.snippet.title.trim()
        ? video.snippet.title.trim()
        : null,
    thumbnailUrl: bestThumbnail(video.snippet?.thumbnails),
  };
}

const runYtDlp: YtDlpRunner = ({ executable, url, timeoutMs }) => {
  return new Promise((resolve, reject) => {
    execFile(
      executable,
      [
        "--ignore-config",
        "--dump-single-json",
        "--skip-download",
        "--no-playlist",
        "--no-warnings",
        "--retries",
        "0",
        "--extractor-retries",
        "0",
        "--fragment-retries",
        "0",
        "--socket-timeout",
        String(Math.max(1, Math.ceil(timeoutMs / 1_000))),
        "--",
        url,
      ],
      {
        windowsHide: true,
        timeout: timeoutMs,
        killSignal: "SIGKILL",
        maxBuffer: maximumMetadataOutputBytes,
      },
      (error, stdout) => {
        if (error) {
          if (error.killed || error.code === "ETIMEDOUT") {
            reject(new MetadataInspectionTimeoutError());
            return;
          }
          reject(error);
          return;
        }
        resolve(stdout);
      },
    );
  });
};

export async function inspectRemoteVideo(
  url: string,
  options: {
    executable?: string;
    youtubeApiKey?: string;
    timeoutMs?: number;
    maxConcurrency?: number;
    runner?: YtDlpRunner;
    resolveUrl?: typeof resolveYouTubeMetadataUrl;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<RemoteVideoMetadata> {
  const maxConcurrency = Math.max(1, Math.floor(options.maxConcurrency ?? 2));
  if (activeInspections >= maxConcurrency) throw new MetadataInspectionBusyError();
  activeInspections += 1;
  try {
    const safeUrl = await (options.resolveUrl ?? resolveYouTubeMetadataUrl)(url);
    const timeoutMs = Math.max(
      1_000,
      Math.min(options.timeoutMs ?? 15_000, 60_000),
    );
    if (options.youtubeApiKey) {
      return inspectWithYouTubeApi({
        url: safeUrl,
        apiKey: options.youtubeApiKey,
        timeoutMs,
        fetchImpl: options.fetchImpl ?? fetch,
      });
    }
    const output = await (options.runner ?? runYtDlp)({
      executable: options.executable ?? process.env.YTDLP_PATH ?? "yt-dlp",
      url: safeUrl.href,
      timeoutMs,
    });
    const metadata = JSON.parse(output) as YtDlpMetadata;
    const durationSeconds = Number(metadata.duration);

    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
      throw new Error("The remote source did not provide a valid video duration");
    }

    return {
      durationSeconds,
      title:
        typeof metadata.title === "string" && metadata.title.trim()
          ? metadata.title.trim()
          : null,
      thumbnailUrl:
        typeof metadata.thumbnail === "string" && metadata.thumbnail.startsWith("https://")
          ? metadata.thumbnail
          : null,
    };
  } finally {
    activeInspections -= 1;
  }
}
