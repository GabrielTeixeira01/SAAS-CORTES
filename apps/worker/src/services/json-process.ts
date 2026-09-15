import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";

/** Serial requests keep the model resident without mixing jobs. */
export class JsonProcess {
  private child: ChildProcessWithoutNullStreams | undefined;
  private tail: Promise<unknown> = Promise.resolve();
  private active: { message(value: unknown): void; fail(error: Error): void } | undefined;
  private idleTimer?: NodeJS.Timeout;
  private closed = false;

  constructor(private readonly executable: string, private readonly args: string[]) {}

  close(): void {
    this.closed = true;
    this.active?.fail(new Error("Transcription service stopped"));
    this.reset();
  }

  private reset(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    const child = this.child;
    this.child = undefined;
    child?.kill("SIGKILL");
  }

  private start(): ChildProcessWithoutNullStreams {
    if (this.child) return this.child;
    const child = spawn(this.executable, this.args, { stdio: "pipe", windowsHide: true });
    this.child = child;
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-4000); });
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      if (this.child !== child || !line.trim()) return;
      try { this.active?.message(JSON.parse(line)); }
      catch { this.active?.fail(new Error("Invalid JSON from transcription process")); }
    });
    const failed = (error: Error) => {
      if (this.child !== child) return;
      this.child = undefined;
      this.active?.fail(error);
      child.kill("SIGKILL");
    };
    child.on("error", failed);
    child.stdin.on("error", failed);
    child.on("close", (code) => {
      lines.close();
      failed(new Error(`Transcription process exited (${code}): ${stderr}`));
    });
    return child;
  }

  async request(
    payload: unknown,
    onMessage: (message: unknown) => Promise<boolean>,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<void> {
    const operation = this.tail.then(async () => {
      signal?.throwIfAborted();
      if (this.closed) throw new Error("Transcription service stopped");
      if (this.idleTimer) clearTimeout(this.idleTimer);
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        let callbacks = Promise.resolve();
        const finish = (error?: Error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          signal?.removeEventListener("abort", abort);
          this.active = undefined;
          if (error) { this.reset(); reject(error); }
          else {
            this.idleTimer = setTimeout(() => this.reset(), 600_000);
            this.idleTimer.unref();
            resolve();
          }
        };
        const abort = () => finish(new DOMException("Transcription aborted", "AbortError"));
        const timer = setTimeout(() => finish(new Error("Transcription timed out")), timeoutMs);
        timer.unref();
        signal?.addEventListener("abort", abort, { once: true });
        this.active = {
          fail: finish,
          message: (value) => {
            callbacks = callbacks.then(async () => {
              if (!settled && await onMessage(value)) finish();
            }).catch((error: unknown) => finish(error instanceof Error ? error : new Error(String(error))));
          },
        };
        try { this.start().stdin.write(`${JSON.stringify(payload)}\n`); }
        catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
      });
    });
    this.tail = operation.catch(() => undefined);
    if (!signal) return operation;
    // Canceled queued jobs must release their caller without waiting for a
    // different video's transcription; the queued operation checks the signal.
    return new Promise<void>((resolve, reject) => {
      const abort = () => reject(new DOMException("Transcription aborted", "AbortError"));
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
      operation.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    });
  }
}
