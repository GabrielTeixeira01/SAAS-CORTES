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

const maximumMetadataOutputBytes = 1024 * 1024;
let activeInspections = 0;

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
    timeoutMs?: number;
    maxConcurrency?: number;
    runner?: YtDlpRunner;
    resolveUrl?: typeof resolveYouTubeMetadataUrl;
  } = {},
): Promise<RemoteVideoMetadata> {
  const maxConcurrency = Math.max(1, Math.floor(options.maxConcurrency ?? 2));
  if (activeInspections >= maxConcurrency) throw new MetadataInspectionBusyError();
  activeInspections += 1;
  try {
    const safeUrl = await (options.resolveUrl ?? resolveYouTubeMetadataUrl)(url);
    const output = await (options.runner ?? runYtDlp)({
      executable: options.executable ?? process.env.YTDLP_PATH ?? "yt-dlp",
      url: safeUrl.href,
      timeoutMs: Math.max(1_000, Math.min(options.timeoutMs ?? 15_000, 60_000)),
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
