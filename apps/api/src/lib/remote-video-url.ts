import type { LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";
import { AppError } from "@clipforge/shared";

const dnsLookupTimeoutMs = 3_000;
const youtubeHosts = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtube-nocookie.com",
  "www.youtube-nocookie.com",
]);
const youtubeVideoIdPattern = /^[A-Za-z0-9_-]{6,64}$/;

export type LookupAll = (hostname: string) => Promise<readonly LookupAddress[]>;

function normalizedHostname(url: URL): string {
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  return hostname.startsWith("[") && hostname.endsWith("]")
    ? hostname.slice(1, -1)
    : hostname;
}

export function isPublicIpAddress(address: string): boolean {
  const normalized = address.trim().replace(/^\[|\]$/g, "");
  if (!ipaddr.isValid(normalized)) return false;
  // process() first converts every representation of IPv4-mapped IPv6.
  // ipaddr's `unicast` range is the globally routable remainder after
  // loopback, link-local, private, CGNAT, documentation and reserved ranges.
  return ipaddr.process(normalized).range() === "unicast";
}

function parseHttpsUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new AppError("VALIDATION_ERROR", "A valid video URL is required", 400);
  }
  if (url.protocol !== "https:") {
    throw new AppError("VALIDATION_ERROR", "Only HTTPS video URLs are accepted", 400);
  }
  if (url.username || url.password) {
    throw new AppError("VALIDATION_ERROR", "URLs with embedded credentials are not accepted", 400);
  }
  if (url.port && url.port !== "443") {
    throw new AppError("VALIDATION_ERROR", "Video URLs cannot use a custom port", 400);
  }
  return url;
}

async function defaultLookupAll(hostname: string): Promise<readonly LookupAddress[]> {
  return lookup(hostname, { all: true, verbatim: true });
}

async function lookupWithTimeout(
  hostname: string,
  lookupAll: LookupAll,
  timeoutMs: number,
): Promise<readonly LookupAddress[]> {
  let timeout: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      lookupAll(hostname),
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error("DNS lookup timed out")), timeoutMs);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

export async function resolvePublicRemoteVideoUrl(
  value: string,
  options: { lookupAll?: LookupAll; timeoutMs?: number } = {},
): Promise<URL> {
  const url = parseHttpsUrl(value);
  const hostname = normalizedHostname(url);
  if (
    !hostname ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname === "metadata.google.internal"
  ) {
    throw new AppError("VALIDATION_ERROR", "Private network URLs are not accepted", 400);
  }

  let addresses: readonly LookupAddress[];
  const literalFamily = isIP(hostname);
  try {
    addresses = literalFamily
      ? [{ address: hostname, family: literalFamily }]
      : await lookupWithTimeout(
          hostname,
          options.lookupAll ?? defaultLookupAll,
          options.timeoutMs ?? dnsLookupTimeoutMs,
        );
  } catch {
    throw new AppError("VALIDATION_ERROR", "The video hostname could not be resolved", 422);
  }

  // Reject the entire hostname when even one answer is non-public. This also
  // closes mixed-answer tricks where a client retries until it reaches a LAN IP.
  if (addresses.length === 0 || addresses.some(({ address }) => !isPublicIpAddress(address))) {
    throw new AppError("VALIDATION_ERROR", "Private or reserved network URLs are not accepted", 400);
  }
  return url;
}

export function canonicalizeYouTubeVideoUrl(value: string): URL | null {
  const url = parseHttpsUrl(value);
  const hostname = normalizedHostname(url);
  let videoId: string | null = null;

  if (hostname === "youtu.be") {
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length === 1) videoId = parts[0] ?? null;
  } else if (youtubeHosts.has(hostname)) {
    const parts = url.pathname.split("/").filter(Boolean);
    if (url.pathname === "/watch") {
      videoId = url.searchParams.get("v");
    } else if (
      parts.length === 2 &&
      ["shorts", "embed", "live"].includes(parts[0] ?? "")
    ) {
      videoId = parts[1] ?? null;
    }
  } else {
    return null;
  }

  if (!videoId || !youtubeVideoIdPattern.test(videoId)) {
    throw new AppError("VALIDATION_ERROR", "A valid YouTube video URL is required", 400);
  }
  const canonical = new URL("https://www.youtube.com/watch");
  canonical.searchParams.set("v", videoId);
  return canonical;
}

export async function resolveYouTubeMetadataUrl(
  value: string,
  options: { lookupAll?: LookupAll; timeoutMs?: number } = {},
): Promise<URL> {
  const canonical = canonicalizeYouTubeVideoUrl(value);
  if (!canonical) {
    throw new AppError("VALIDATION_ERROR", "Only YouTube video URLs are accepted", 400);
  }
  return resolvePublicRemoteVideoUrl(canonical.href, options);
}
