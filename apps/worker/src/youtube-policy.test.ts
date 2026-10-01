import { afterEach, describe, expect, it, vi } from "vitest";
import { CommandExecutionError, type CommandRunner } from "@clipforge/video";
import { loadWorkerEnv } from "./env.js";
import { PipelineError } from "./errors.js";
import { classifyYouTubeFailure, runYouTubeAttempts, youtubeAttempts } from "./youtube-policy.js";

const env = loadWorkerEnv({ OLLAMA_API_KEY: "test", YTDLP_POT_PROVIDER_HOME: "/opt/provider" });
const attempts = youtubeAttempts({ env, url: "https://www.youtube.com/watch?v=example", destination: "/tmp/source.mp4" });
const success = { exitCode: 0, stdout: "", stderr: "" };
const commandError = (stderr: string) => new CommandExecutionError({ executable: "yt-dlp", args: [], exitCode: 1, stderr });
afterEach(() => vi.restoreAllMocks());

describe("YouTube import policy", () => {
  it.each([
    ["Sign in to confirm you're not a bot", "YTDLP_BOT_BLOCKED"],
    ["HTTP Error 429: Too Many Requests", "YTDLP_RATE_LIMITED"],
    ["Private video", "YTDLP_RESTRICTED"],
    ["Sign in to confirm your age", "YTDLP_RESTRICTED"],
    ["Command timed out. WARNING: signature extraction failed", "SOURCE_DOWNLOAD_TIMEOUT"],
    ["not available in your country", "YTDLP_REGION_RESTRICTED"],
    ["does not pass filter (duration <= 7200), skipping", "SOURCE_TOO_LONG"],
    ["File is larger than max-filesize", "SOURCE_TOO_LARGE"],
    ["No space left on device", "SOURCE_DISK_FULL"],
  ])("stops after a terminal error: %s", async (message, code) => {
    const runner = vi.fn<CommandRunner>().mockRejectedValue(commandError(message));
    await expect(runYouTubeAttempts({ executable: "yt-dlp", attempts, timeoutMs: 60000, runner, validateOutput: vi.fn() }))
      .rejects.toMatchObject({ code, retryable: false });
    expect(runner).toHaveBeenCalledTimes(1);
  });

  it("uses the token provider first, resumes fragments and rejects missing fragments", () => {
    expect(attempts.map(a => a.profile)).toEqual(["mweb-pot", "default"]);
    expect(attempts[0]!.args).toContain("youtube:player_client=mweb;fetch_pot=always");
    for (const attempt of attempts) {
      expect(attempt.args).toContain("--continue");
      expect(attempt.args).toContain("--abort-on-unavailable-fragments");
      expect(attempt.args).not.toContain("--force-overwrites");
    }
  });

  it("routes every extractor request through the configured proxy", () => {
    const proxyUrl = "http://customer:test-secret@unblock.oxylabs.io:60000";
    const proxyAttempts = youtubeAttempts({
      env: loadWorkerEnv({ OLLAMA_API_KEY: "test", YTDLP_PROXY_URL: proxyUrl }),
      url: "https://www.youtube.com/watch?v=example",
      destination: "/tmp/source.mp4",
    });
    for (const attempt of proxyAttempts) {
      const proxyIndex = attempt.args.indexOf("--proxy");
      expect(proxyIndex).toBeGreaterThanOrEqual(0);
      expect(attempt.args[proxyIndex + 1]).toBe(proxyUrl);
    }
  });

  it("falls back on extractor incompatibility and shares the original deadline", async () => {
    let now = 1000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const runner = vi.fn<CommandRunner>()
      .mockImplementationOnce(async () => { now += 10000; throw commandError("Requested format is not available"); })
      .mockResolvedValueOnce(success);
    const validateOutput = vi.fn().mockResolvedValue(undefined);
    await runYouTubeAttempts({ executable: "yt-dlp", attempts, timeoutMs: 60000, runner, validateOutput });
    expect(runner.mock.calls[0]![2]!.timeoutMs).toBe(60000);
    expect(runner.mock.calls[1]![2]!.timeoutMs).toBe(50000);
    expect(validateOutput).toHaveBeenCalledTimes(1);
  });

  it("does not accept a zero exit status when yt-dlp skipped an oversized video", async () => {
    const runner = vi.fn<CommandRunner>().mockResolvedValue({ ...success, stdout: "File is larger than max-filesize. Aborting." });
    const validateOutput = vi.fn();
    await expect(runYouTubeAttempts({ executable: "yt-dlp", attempts, timeoutMs: 60000, runner, validateOutput }))
      .rejects.toMatchObject({ code: "SOURCE_TOO_LARGE" });
    expect(validateOutput).not.toHaveBeenCalled();
  });

  it("does not continue to another client after cancellation", async () => {
    const controller = new AbortController();
    const runner = vi.fn<CommandRunner>().mockImplementation(async () => {
      controller.abort();
      throw new DOMException("Canceled", "AbortError");
    });
    await expect(runYouTubeAttempts({ executable: "yt-dlp", attempts, timeoutMs: 60000, runner, validateOutput: vi.fn(), signal: controller.signal }))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(runner).toHaveBeenCalledTimes(1);
  });

  it("does not announce completion until the output is verified", async () => {
    const onEvent = vi.fn();
    await expect(runYouTubeAttempts({ executable: "yt-dlp", attempts, timeoutMs: 60000,
      runner: vi.fn<CommandRunner>().mockResolvedValue(success), onEvent,
      validateOutput: async () => { throw new PipelineError("SOURCE_EMPTY", "empty"); },
    })).rejects.toMatchObject({ code: "SOURCE_EMPTY" });
    expect(onEvent.mock.calls.map(([event]) => event.outcome)).toEqual(["started", "failed"]);
  });

  it("keeps raw URLs and secrets out of failure messages", () => {
    const failure = classifyYouTubeFailure("HTTP Error 403 https://video.example/?secret=sensitive");
    expect(failure.message).not.toContain("sensitive");
    expect(classifyYouTubeFailure("HTTP Error 503").retryable).toBe(true);
  });

  it("does not start another attempt after the total deadline", async () => {
    let now = 0;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const runner = vi.fn<CommandRunner>().mockImplementation(async () => {
      now = 60001;
      throw commandError("Requested format is not available");
    });
    await expect(runYouTubeAttempts({ executable: "yt-dlp", attempts, timeoutMs: 60000, runner, validateOutput: vi.fn() }))
      .rejects.toMatchObject({ code: "SOURCE_DOWNLOAD_TIMEOUT" });
    expect(runner).toHaveBeenCalledTimes(1);
  });
});
