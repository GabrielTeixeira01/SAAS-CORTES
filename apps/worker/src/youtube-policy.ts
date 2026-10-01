import { CommandExecutionError, runCommand, type CommandRunner } from "@clipforge/video";
import type { WorkerEnv } from "./env.js";
import { PipelineError } from "./errors.js";

export interface YouTubeAttempt {
  profile: "mweb-pot" | "default";
  args: string[];
}

export interface DownloadEvent {
  profile: YouTubeAttempt["profile"];
  outcome: "started" | "completed" | "failed";
  elapsedMs: number;
  code?: string;
}

/** Diagnostics contain categories, never raw extractor output or signed URLs. */
export function classifyYouTubeFailure(output: string): PipelineError {
  if (/Command timed out/i.test(output))
    return new PipelineError("SOURCE_DOWNLOAD_TIMEOUT", "O download ultrapassou o tempo máximo. Tente novamente mais tarde.");
  if (/HTTP Error 429|Too Many Requests/i.test(output))
    return new PipelineError("YTDLP_RATE_LIMITED", "O YouTube limitou temporariamente as solicitações. Aguarde antes de tentar novamente.");
  if (/not a bot|bot detection/i.test(output))
    return new PipelineError("YTDLP_BOT_BLOCKED", "O YouTube exigiu uma verificação nesta conexão.");
  if (/larger than max-filesize|exceeds.*byte limit|maximum file size|max-filesize/i.test(output))
    return new PipelineError("SOURCE_TOO_LARGE", "O vídeo excede o limite de tamanho configurado.");
  if (/does not pass filter|does not pass.*duration|rejected by filter/i.test(output))
    return new PipelineError("SOURCE_TOO_LONG", "A duração do vídeo excede o limite configurado.");
  if (/private video|members[- ]only|join this channel|sign in.*age|age.restricted|sign in to confirm/i.test(output))
    return new PipelineError("YTDLP_RESTRICTED", "Este vídeo exige acesso à conta, confirmação de idade ou assinatura do canal.");
  if (/not available in your country|geo.restricted|blocked.*country/i.test(output))
    return new PipelineError("YTDLP_REGION_RESTRICTED", "Este vídeo não está disponível na região do serviço de importação.");
  if (/video unavailable|video has been removed|copyright|unsupported url/i.test(output))
    return new PipelineError("YTDLP_UNAVAILABLE", "O vídeo está indisponível ou o link não é compatível.");
  if (/No space left|ENOSPC/i.test(output))
    return new PipelineError("SOURCE_DISK_FULL", "O serviço de importação está sem espaço temporário disponível.");
  if (/requested format is not available|HTTP Error 403|signature|nsig|PO Token|challenge solving|no supported JavaScript/i.test(output))
    return new PipelineError("YTDLP_EXTRACTOR_FAILED", "O extrator não conseguiu obter um formato disponível deste vídeo.");
  const transient = /timed? out|timeout|connection reset|connection refused|temporary failure|HTTP Error (408|5\d\d)|incomplete read|remote end closed/i.test(output);
  return new PipelineError("YTDLP_DOWNLOAD_FAILED", "Não foi possível concluir a importação do YouTube.", transient);
}

export function youtubeAttempts(input: {
  env: WorkerEnv;
  url: string;
  destination: string;
  cookiesPath?: string;
}): YouTubeAttempt[] {
  const common = [
    "--ignore-config", "--no-playlist", "--no-progress",
    ...(input.env.YTDLP_PROXY_URL ? ["--proxy", input.env.YTDLP_PROXY_URL] : []),
    "--continue", "--part", "--no-force-overwrites",
    "--socket-timeout", "30",
    "--retries", "3", "--fragment-retries", "3", "--extractor-retries", "1",
    "--retry-sleep", "http:exp=2:20", "--retry-sleep", "fragment:exp=2:20",
    "--abort-on-unavailable-fragments", "--concurrent-fragments", "1",
    "--sleep-requests", "2", "--sleep-interval", "5", "--max-sleep-interval", "10",
    "--js-runtimes", "node", "--impersonate", "chrome",
    "--match-filter", `duration <= ${input.env.MAX_SOURCE_DURATION_SECONDS}`,
    "--max-filesize", String(input.env.MAX_UPLOAD_BYTES),
    "--format", `bestvideo[height<=${input.env.YTDLP_MAX_HEIGHT}]+bestaudio/best[height<=${input.env.YTDLP_MAX_HEIGHT}]`,
    "--merge-output-format", "mp4", "--output", input.destination,
    "--", input.url,
  ];
  const provider = input.env.YTDLP_POT_PROVIDER_URL
    ? `youtubepot-bgutilhttp:base_url=${input.env.YTDLP_POT_PROVIDER_URL}`
    : input.env.YTDLP_POT_PROVIDER_HOME
      ? `youtubepot-bgutilscript:server_home=${input.env.YTDLP_POT_PROVIDER_HOME}`
      : undefined;
  return [
    ...(provider ? [{ profile: "mweb-pot" as const, args: [
      "--extractor-args", provider,
      "--extractor-args", "youtube:player_client=mweb;fetch_pot=always", ...common,
    ] }] : []),
    { profile: "default", args: [
      ...(input.cookiesPath ? ["--cookies", input.cookiesPath] : []), ...common,
    ] },
  ];
}

/** One deadline for the whole import. Native retries resume within a profile. */
export async function runYouTubeAttempts(input: {
  executable: string;
  attempts: YouTubeAttempt[];
  timeoutMs: number;
  signal?: AbortSignal;
  validateOutput: () => Promise<void>;
  onEvent?: (event: DownloadEvent) => void;
  runner?: CommandRunner;
}): Promise<void> {
  const startedAt = Date.now();
  const deadline = startedAt + input.timeoutMs;
  for (let index = 0; index < input.attempts.length; index++) {
    input.signal?.throwIfAborted();
    const attempt = input.attempts[index]!;
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw classifyYouTubeFailure("Command timed out");
    const emit = (outcome: DownloadEvent["outcome"], code?: string) =>
      input.onEvent?.({ profile: attempt.profile, outcome, elapsedMs: Date.now() - startedAt, ...(code ? { code } : {}) });
    emit("started");
    try {
      const result = await (input.runner ?? runCommand)(input.executable, attempt.args, {
        timeoutMs: remaining, maxCaptureBytes: 64 * 1024,
        ...(input.signal ? { signal: input.signal } : {}),
      });
      // yt-dlp can return exit 0 when a size/duration filter skipped the file.
      const skipped = /does not pass filter|rejected by filter|larger than max-filesize/i;
      if (skipped.test(result.stdout + result.stderr))
        throw classifyYouTubeFailure(result.stdout + result.stderr);
      await input.validateOutput();
      emit("completed");
      return;
    } catch (error) {
      input.signal?.throwIfAborted();
      if (error instanceof Error && error.name === "AbortError") throw error;
      const failure = error instanceof CommandExecutionError
        ? classifyYouTubeFailure(error.stderr)
        : error;
      emit("failed", failure instanceof PipelineError ? failure.code : "SOURCE_OUTPUT_INVALID");
      // Stop terminal errors and explicit challenges instead of multiplying
      // requests. A different client is not a reliable fix for a challenge.
      if (!(failure instanceof PipelineError) || failure.code !== "YTDLP_EXTRACTOR_FAILED" || index === input.attempts.length - 1)
        throw failure;
    }
  }
  throw new PipelineError("YTDLP_DOWNLOAD_FAILED", "Nenhuma estratégia de importação foi configurada.");
}
