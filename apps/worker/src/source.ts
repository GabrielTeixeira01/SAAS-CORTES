import type { LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import { chmod, open, stat, unlink, writeFile } from "node:fs/promises";
import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import path from "node:path";
import ipaddr from "ipaddr.js";
import { storage } from "@clipforge/storage";
import { CommandExecutionError, runCommand } from "@clipforge/video";
import type { WorkerEnv } from "./env.js";
import { PipelineError } from "./errors.js";
import { requestRapidApiYouTubeDownload } from "./services/rapidapi-youtube.js";

export type SourceDescriptor =
  | { kind: "UPLOAD"; storageKey: string }
  | { kind: "URL"; url: string };

export interface DownloadedSource {
  path: string;
  downloadedFromUrl: boolean;
  contentType: string;
  suggestedFilename: string;
}

const ALLOWED_SOURCE_PROTOCOLS = new Set(["http:", "https:"]);

export function isPrivateIp(address: string): boolean {
  const normalized = address.trim().replace(/^\[|\]$/g, "");
  if (!ipaddr.isValid(normalized)) return true;
  // process() converts every IPv4-mapped IPv6 representation before range checks.
  return ipaddr.process(normalized).range() !== "unicast";
}

interface ResolvedPublicUrl {
  url: URL;
  addresses: LookupAddress[];
}

async function resolvePublicRemoteUrl(value: string): Promise<ResolvedPublicUrl> {
  const url = new URL(value);
  if (!ALLOWED_SOURCE_PROTOCOLS.has(url.protocol)) {
    throw new PipelineError("SOURCE_URL_PROTOCOL", "Only HTTP(S) video URLs are supported");
  }
  if (url.username || url.password) {
    throw new PipelineError("SOURCE_URL_CREDENTIALS", "Source URLs cannot contain credentials");
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (hostname.toLowerCase() === "localhost") {
    throw new PipelineError("SOURCE_URL_PRIVATE", "Private source URLs are not allowed");
  }

  const literalFamily = isIP(hostname);
  const addresses: LookupAddress[] = literalFamily
    ? [{ address: hostname, family: literalFamily }]
    : await lookup(hostname, { all: true, verbatim: true });
  if (addresses.length === 0 || addresses.some(({ address }) => isPrivateIp(address))) {
    throw new PipelineError("SOURCE_URL_PRIVATE", "Private source URLs are not allowed");
  }
  return { url, addresses };
}

function isYouTubeUrl(value: string): boolean {
  const hostname = new URL(value).hostname.toLowerCase().replace(/^www\./, "");
  return (
    hostname === "youtu.be" ||
    hostname === "youtube.com" ||
    hostname.endsWith(".youtube.com") ||
    hostname === "youtube-nocookie.com" ||
    hostname.endsWith(".youtube-nocookie.com")
  );
}

function headerValue(headers: IncomingHttpHeaders, name: string): string | undefined {
  const value = headers[name];
  return Array.isArray(value) ? value[0] : value;
}

async function streamResponseToFile(
  response: IncomingMessage,
  destination: string,
  maxBytes: number,
): Promise<void> {
  const declaredLength = Number(headerValue(response.headers, "content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    response.destroy();
    throw new PipelineError("SOURCE_TOO_LARGE", `Source exceeds the ${maxBytes} byte limit`);
  }
  const file = await open(destination, "wx");
  let received = 0;
  response.setTimeout(30_000, () => {
    response.destroy(new PipelineError("SOURCE_DOWNLOAD_TIMEOUT", "Source download stalled", true));
  });
  try {
    for await (const value of response) {
      const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value as Uint8Array);
      received += chunk.byteLength;
      if (received > maxBytes) {
        throw new PipelineError("SOURCE_TOO_LARGE", `Source exceeds the ${maxBytes} byte limit`);
      }
      await file.write(chunk);
    }
    if (received === 0) throw new PipelineError("SOURCE_EMPTY", "Source response is empty");
  } catch (error) {
    response.destroy();
    await unlink(destination).catch(() => undefined);
    throw error;
  } finally {
    await file.close();
  }
}

function pinnedLookup(addresses: readonly LookupAddress[]): LookupFunction {
  return (_hostname, options, callback) => {
    if (options.all) {
      callback(null, [...addresses]);
      return;
    }
    const requestedFamily = options.family === 4 || options.family === 6 ? options.family : undefined;
    const selected =
      (requestedFamily ? addresses.find((address) => address.family === requestedFamily) : undefined) ??
      addresses[0];
    if (!selected) {
      callback(Object.assign(new Error("No approved address"), { code: "ENOTFOUND" }), "", 0);
      return;
    }
    callback(null, selected.address, selected.family);
  };
}

interface RequestResult {
  statusCode: number;
  headers: IncomingHttpHeaders;
}

async function requestToFile(input: {
  url: URL;
  destination: string;
  maxBytes: number;
  signal: AbortSignal;
  addresses?: readonly LookupAddress[];
}): Promise<RequestResult> {
  return await new Promise<RequestResult>((resolve, reject) => {
    const transport = input.url.protocol === "https:" ? httpsRequest : httpRequest;
    const request = transport(
      input.url,
      {
        method: "GET",
        signal: input.signal,
        headers: { "user-agent": "ClipForge-Worker/0.1" },
        ...(input.addresses ? { lookup: pinnedLookup(input.addresses) } : {}),
      },
      (response) => {
        const statusCode = response.statusCode ?? 0;
        if (statusCode >= 300 && statusCode < 400) {
          response.resume();
          resolve({ statusCode, headers: response.headers });
          return;
        }
        if (statusCode < 200 || statusCode >= 300) {
          response.resume();
          reject(
            new PipelineError(
              "SOURCE_DOWNLOAD_FAILED",
              `Source download failed with HTTP ${statusCode}`,
              statusCode === 408 || statusCode === 429 || statusCode >= 500,
            ),
          );
          return;
        }
        void streamResponseToFile(response, input.destination, input.maxBytes).then(
          () => resolve({ statusCode, headers: response.headers }),
          reject,
        );
      },
    );
    request.setTimeout(30_000, () => {
      request.destroy(new PipelineError("SOURCE_DOWNLOAD_TIMEOUT", "Source connection stalled", true));
    });
    request.once("error", reject);
    request.end();
  });
}

async function fetchToFile(input: {
  url: string;
  destination: string;
  maxBytes: number;
  trustedUrl?: boolean;
  signal?: AbortSignal;
}): Promise<{ contentType: string; finalUrl: URL }> {
  const validateTrustedUrl = (value: string): URL => {
    const url = new URL(value);
    if (!ALLOWED_SOURCE_PROTOCOLS.has(url.protocol) || url.username || url.password) {
      throw new PipelineError("SOURCE_REDIRECT", "Storage returned an unsafe redirect URL");
    }
    return url;
  };
  let resolved = input.trustedUrl ? undefined : await resolvePublicRemoteUrl(input.url);
  let current = input.trustedUrl ? validateTrustedUrl(input.url) : resolved!.url;
  const absoluteTimeout = AbortSignal.timeout(2 * 60 * 60 * 1_000);
  const signal = input.signal
    ? AbortSignal.any([input.signal, absoluteTimeout])
    : absoluteTimeout;
  for (let redirects = 0; redirects <= 5; redirects += 1) {
    const response = await requestToFile({
      url: current,
      destination: input.destination,
      maxBytes: input.maxBytes,
      signal,
      ...(resolved ? { addresses: resolved.addresses } : {}),
    });
    if (response.statusCode >= 300 && response.statusCode < 400) {
      const location = headerValue(response.headers, "location");
      if (!location || redirects === 5) {
        throw new PipelineError("SOURCE_REDIRECT", "Source returned too many or invalid redirects");
      }
      const redirected = new URL(location, current);
      if (input.trustedUrl) {
        current = validateTrustedUrl(redirected.href);
        resolved = undefined;
      } else {
        resolved = await resolvePublicRemoteUrl(redirected.href);
        current = resolved.url;
      }
      continue;
    }
    return {
      contentType: headerValue(response.headers, "content-type")?.split(";", 1)[0] ?? "video/mp4",
      finalUrl: current,
    };
  }
  throw new PipelineError("SOURCE_REDIRECT", "Source returned too many redirects");
}

function filenameFromUrl(url: URL): string {
  const candidate = path.posix.basename(url.pathname);
  if (!candidate || candidate === "/" || candidate.length > 255) return "source.mp4";
  return candidate.replace(/[^A-Za-z0-9._-]+/g, "-") || "source.mp4";
}

async function downloadYouTube(input: {
  url: string;
  destination: string;
  env: WorkerEnv;
  signal?: AbortSignal;
}): Promise<void> {
  let cookiesPath: string | undefined;
  if (input.env.YTDLP_COOKIES_BASE64) {
    try {
      const cookies = Buffer.from(input.env.YTDLP_COOKIES_BASE64, "base64").toString("utf8");
      if (!cookies.includes("# Netscape HTTP Cookie File")) {
        throw new Error("not a Netscape cookie file");
      }
      cookiesPath = path.join(path.dirname(input.destination), ".yt-dlp-cookies.txt");
      await writeFile(cookiesPath, cookies, { encoding: "utf8", mode: 0o600 });
      await chmod(cookiesPath, 0o600);
    } catch (error) {
      throw new PipelineError(
        "YTDLP_COOKIES_INVALID",
        "The configured YouTube cookies are invalid. Export a Netscape cookies.txt file and encode it as Base64.",
        false,
        error,
      );
    }
  }
  try {
    const commonArgs = [
      "--no-playlist",
      "--no-progress",
      "--force-overwrites",
      // Space out extractor requests so a new outbound IP is less likely to
      // hit YouTube's rate limit immediately.
      "--sleep-requests",
      "2",
      // YouTube now requires an external JavaScript runtime for challenge
      // solving. Node is already a runtime dependency of the worker.
      "--js-runtimes",
      "node",
      "--impersonate",
      "chrome",
      "--match-filter",
      `duration <= ${input.env.MAX_SOURCE_DURATION_SECONDS}`,
      "--max-filesize",
      String(input.env.MAX_UPLOAD_BYTES),
      "--format",
      "bestvideo[height<=1080]+bestaudio/best[height<=1080]",
      "--merge-output-format",
      "mp4",
      "--output",
      input.destination,
      "--",
      input.url,
    ];
    const authenticatedArgs = [
      ...(cookiesPath ? ["--cookies", cookiesPath] : []),
      ...commonArgs,
    ];

    // The default client is the broadest option. For logged-out Railway IPs,
    // YouTube occasionally rejects it as automated traffic. yt-dlp documents
    // web_embedded as a public fallback for embeddable videos, so try it
    // automatically before asking the user for authentication.
    const attempts: string[][] = [];
    const potProviderExtractorArg = input.env.YTDLP_POT_PROVIDER_URL
      ? `youtubepot-bgutilhttp:base_url=${input.env.YTDLP_POT_PROVIDER_URL}`
      : input.env.YTDLP_POT_PROVIDER_HOME
        ? `youtubepot-bgutilscript:server_home=${input.env.YTDLP_POT_PROVIDER_HOME}`
        : undefined;
    // Try public clients first. They do not depend on account cookies and can
    // still work when YouTube has challenged the default client on a hosting
    // provider IP. web_embedded is limited to embeddable videos; android_vr is
    // a useful token-free fallback for most other public videos.
    attempts.push([
      "--extractor-args",
      "youtube:player_client=web_embedded",
      ...commonArgs,
    ]);
    attempts.push([
      "--extractor-args",
      "youtube:player_client=android_vr",
      ...commonArgs,
    ]);
    if (potProviderExtractorArg) {
      // Prefer a logged-out session. Account cookies rotate frequently and a
      // stale account session can cause YouTube to reject the request before
      // the PO-token provider is consulted.
      attempts.push([
        "--extractor-args",
        potProviderExtractorArg,
        "--extractor-args",
        "youtube:player_client=mweb;fetch_pot=always",
        ...commonArgs,
      ]);
      attempts.push([
        "--extractor-args",
        potProviderExtractorArg,
        "--extractor-args",
        "youtube:player_client=default,web_embedded;fetch_pot=always",
        ...commonArgs,
      ]);
    }
    if (cookiesPath) attempts.push(authenticatedArgs);
    attempts.push(commonArgs);
    let lastError: unknown;
    let botBlockError: CommandExecutionError | undefined;
    for (const args of attempts) {
      try {
        await runCommand(
          input.env.YTDLP_PATH,
          args,
          { ...(input.signal ? { signal: input.signal } : {}), timeoutMs: 8 * 60 * 60 * 1_000 },
        );
        lastError = undefined;
        break;
      } catch (error) {
        lastError = error;
        if (error instanceof CommandExecutionError && /HTTP Error 429|Too Many Requests|sign in to confirm|not a bot|bot detection/i.test(error.stderr)) {
          botBlockError ??= error;
          // A challenge can be specific to the selected player client. Keep
          // trying the small, bounded fallback list instead of preventing the
          // public embedded/VR clients from getting a chance to succeed.
        }
      }
    }
    if (lastError) {
      if (botBlockError) {
        throw new PipelineError("YTDLP_BOT_BLOCKED", botBlockError.message, false, botBlockError);
      }
      throw lastError;
    }
  } catch (error) {
    if (!(error instanceof CommandExecutionError)) throw error;
    throw new PipelineError(
      "YTDLP_DOWNLOAD_FAILED",
      error.message,
      isRetryableYtDlpFailure(error.stderr),
      error,
    );
  } finally {
    if (cookiesPath) await unlink(cookiesPath).catch(() => undefined);
  }
  const output = await stat(input.destination);
  if (output.size <= 0) throw new PipelineError("SOURCE_EMPTY", "yt-dlp produced an empty file");
  if (output.size > input.env.MAX_UPLOAD_BYTES) {
    await unlink(input.destination).catch(() => undefined);
    throw new PipelineError(
      "SOURCE_TOO_LARGE",
      `Downloaded source exceeds the ${input.env.MAX_UPLOAD_BYTES} byte limit`,
    );
  }
}

export function isRetryableYtDlpFailure(stderr: string): boolean {
  return !/(unsupported url|video unavailable|private video|members[- ]only|sign in to confirm|requested format is not available|does not pass filter)/i.test(
    stderr,
  );
}

export async function downloadSource(input: {
  source: SourceDescriptor;
  existingStorageKey?: string | null;
  workingDirectory: string;
  env: WorkerEnv;
  signal?: AbortSignal;
}): Promise<DownloadedSource> {
  const destination = path.join(input.workingDirectory, "source.mp4");

  const storageKey = input.existingStorageKey ??
    (input.source.kind === "UPLOAD" ? input.source.storageKey : undefined);
  if (storageKey) {
    const signed = await storage.createPresignedDownload({
      key: storageKey,
      expiresInSeconds: 3_600,
      disposition: "inline",
    });
    const downloaded = await fetchToFile({
      url: signed.url,
      destination,
      maxBytes: input.env.MAX_UPLOAD_BYTES,
      trustedUrl: true,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    return {
      path: destination,
      downloadedFromUrl: false,
      contentType: downloaded.contentType,
      suggestedFilename: "source.mp4",
    };
  }

  if (input.source.kind !== "URL") {
    throw new PipelineError("SOURCE_MISSING", "Video has no readable source");
  }
  const publicUrl = (await resolvePublicRemoteUrl(input.source.url)).url;
  if (isYouTubeUrl(publicUrl.href)) {
    let providerFailure: PipelineError | undefined;
    if (input.env.RAPIDAPI_YOUTUBE_KEY) {
      try {
        const providerUrl = await requestRapidApiYouTubeDownload({
          sourceUrl: publicUrl.href,
          apiKey: input.env.RAPIDAPI_YOUTUBE_KEY,
          ...(input.signal ? { signal: input.signal } : {}),
        });
        const downloaded = await fetchToFile({
          url: providerUrl,
          destination,
          maxBytes: input.env.MAX_UPLOAD_BYTES,
          ...(input.signal ? { signal: input.signal } : {}),
        });
        if (downloaded.contentType !== "video/mp4") {
          throw new PipelineError(
            "RAPIDAPI_YOUTUBE_INVALID_MEDIA",
            `YouTube download provider returned ${downloaded.contentType} instead of video/mp4`,
          );
        }
        return {
          path: destination,
          downloadedFromUrl: true,
          contentType: downloaded.contentType,
          suggestedFilename: "youtube-source.mp4",
        };
      } catch (error) {
        await unlink(destination).catch(() => undefined);
        if (input.signal?.aborted) throw error;
        providerFailure =
          error instanceof PipelineError
            ? error
            : new PipelineError(
                "RAPIDAPI_YOUTUBE_FAILED",
                "YouTube download provider request failed",
                true,
                error,
              );
        console.warn(
          JSON.stringify({
            event: "rapidapi_youtube_failed",
            code: providerFailure.code,
            message: providerFailure.message,
            retryable: providerFailure.retryable,
          }),
        );
        // The provider is optional. Quota, outages, or unsupported videos fall
        // back to the existing yt-dlp strategy.
      }
    }
    try {
      await downloadYouTube({
        url: publicUrl.href,
        destination,
        env: input.env,
        ...(input.signal ? { signal: input.signal } : {}),
      });
    } catch (error) {
      // When both methods fail, report the primary provider failure. Otherwise
      // users only see yt-dlp's bot-block message and the actionable provider
      // error is lost.
      if (
        providerFailure &&
        error instanceof PipelineError &&
        error.code === "YTDLP_BOT_BLOCKED"
      ) {
        throw providerFailure;
      }
      throw error;
    }
    return {
      path: destination,
      downloadedFromUrl: true,
      contentType: "video/mp4",
      suggestedFilename: "youtube-source.mp4",
    };
  }

  try {
    const downloaded = await fetchToFile({
      url: publicUrl.href,
      destination,
      maxBytes: input.env.MAX_UPLOAD_BYTES,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    return {
      path: destination,
      downloadedFromUrl: true,
      contentType: downloaded.contentType,
      suggestedFilename: filenameFromUrl(downloaded.finalUrl),
    };
  } catch (error) {
    await unlink(destination).catch(() => undefined);
    throw error;
  }
}
