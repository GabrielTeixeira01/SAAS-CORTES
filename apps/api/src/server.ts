import { disconnectDatabase } from "@clipforge/database";
import { closeQueueConnections } from "@clipforge/queue";
import { closeStorageConnection } from "@clipforge/storage";
import { buildApp } from "./app.js";
import { getEnv } from "./config/env.js";

const env = getEnv();
const app = await buildApp();
let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, "Graceful shutdown started");
  const forced = setTimeout(() => {
    app.log.error("Graceful shutdown timed out");
    process.exit(1);
  }, 15_000);
  forced.unref();
  try {
    await app.close();
    await Promise.allSettled([closeQueueConnections(), disconnectDatabase()]);
    closeStorageConnection();
  } finally {
    clearTimeout(forced);
  }
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

try {
  await app.listen({ host: env.HOST, port: env.PORT });
} catch (error) {
  app.log.fatal({ err: error }, "API failed to start");
  await shutdown("startup-error");
  process.exitCode = 1;
}
