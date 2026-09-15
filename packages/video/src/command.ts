import { spawn } from "node:child_process";

export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface RunCommandOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxCaptureBytes?: number;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
}

export type CommandRunner = (
  executable: string,
  args: readonly string[],
  options?: RunCommandOptions,
) => Promise<CommandResult>;

export class CommandExecutionError extends Error {
  readonly executable: string;
  readonly args: readonly string[];
  readonly exitCode: number | null;
  readonly stderr: string;

  constructor(input: {
    executable: string;
    args: readonly string[];
    exitCode: number | null;
    stderr: string;
    cause?: unknown;
  }) {
    const detail = input.stderr.trim().slice(-2_000);
    super(
      `${input.executable} failed${input.exitCode === null ? " to start" : ` with exit code ${input.exitCode}`}${detail ? `: ${detail}` : ""}`,
      { cause: input.cause },
    );
    this.name = "CommandExecutionError";
    this.executable = input.executable;
    this.args = [...input.args];
    this.exitCode = input.exitCode;
    this.stderr = input.stderr;
  }
}

function appendCaptured(current: string, chunk: string, maxBytes: number): string {
  const combined = current + chunk;
  if (Buffer.byteLength(combined) <= maxBytes) return combined;

  const buffer = Buffer.from(combined);
  return buffer.subarray(buffer.length - maxBytes).toString("utf8");
}

/** Runs an executable directly. Arguments never pass through a command shell. */
export const runCommand: CommandRunner = async (executable, args, options = {}) => {
  options.signal?.throwIfAborted();
  const maxCaptureBytes = options.maxCaptureBytes ?? 2 * 1024 * 1024;

  return await new Promise<CommandResult>((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;

    const child = spawn(executable, [...args], {
      ...(options.cwd ? { cwd: options.cwd } : {}),
      ...(options.env ? { env: options.env } : {}),
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const abort = () => child.kill("SIGTERM");
    options.signal?.addEventListener("abort", abort, { once: true });

    const timeout = options.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          child.kill("SIGKILL");
        }, options.timeoutMs)
      : undefined;
    timeout?.unref();

    child.stdout.on("data", (value: Buffer) => {
      const chunk = value.toString("utf8");
      stdout = appendCaptured(stdout, chunk, maxCaptureBytes);
      options.onStdout?.(chunk);
    });
    child.stderr.on("data", (value: Buffer) => {
      const chunk = value.toString("utf8");
      stderr = appendCaptured(stderr, chunk, maxCaptureBytes);
      options.onStderr?.(chunk);
    });

    child.once("error", (cause) => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      options.signal?.removeEventListener("abort", abort);
      reject(
        new CommandExecutionError({
          executable,
          args,
          exitCode: null,
          stderr: timedOut ? "Command timed out" : stderr,
          cause,
        }),
      );
    });

    child.once("close", (exitCode) => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      options.signal?.removeEventListener("abort", abort);

      if (options.signal?.aborted) {
        reject(new DOMException("Command aborted", "AbortError"));
        return;
      }
      if (timedOut || exitCode !== 0) {
        reject(
          new CommandExecutionError({
            executable,
            args,
            exitCode,
            stderr: timedOut ? `Command timed out. ${stderr}` : stderr,
          }),
        );
        return;
      }
      resolve({ exitCode: 0, stdout, stderr });
    });
  });
};
