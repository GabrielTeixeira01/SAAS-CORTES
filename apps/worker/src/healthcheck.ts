import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { disconnectDatabase, prisma } from "@clipforge/database";
import { checkQueueConnection, closeQueueConnections } from "@clipforge/queue";
import { closeStorageConnection, storage } from "@clipforge/storage";

const execFileAsync = promisify(execFile);

async function checkExecutable(command: string, args: string[]): Promise<void> {
  await execFileAsync(command, args, {
    timeout: 8_000,
    windowsHide: true,
  });
}

async function checkDependencies(): Promise<void> {
  await Promise.all([
    prisma.$queryRawUnsafe("SELECT 1"),
    checkQueueConnection(),
    storage.checkConnection(),
    checkExecutable(process.env.FFMPEG_PATH ?? "ffmpeg", ["-version"]),
    checkExecutable(process.env.FFPROBE_PATH ?? "ffprobe", ["-version"]),
    checkExecutable(process.env.YTDLP_PATH ?? "yt-dlp", ["--version"]),
    checkExecutable(process.env.PYTHON_PATH ?? "python3", [
      "-c",
      "import faster_whisper",
    ]),
  ]);
}

const timeout = new Promise<never>((_resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("Worker readiness check timed out")), 10_000);
  timer.unref();
});

try {
  await Promise.race([checkDependencies(), timeout]);
  process.stdout.write("worker-ready\n");
} catch (error) {
  console.error("worker-not-ready", error);
  process.exitCode = 1;
} finally {
  await Promise.allSettled([
    disconnectDatabase(),
    closeQueueConnections(),
  ]);
  closeStorageConnection();
}
