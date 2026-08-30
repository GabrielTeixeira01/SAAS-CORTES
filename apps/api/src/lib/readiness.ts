export type DependencyReadinessChecks = Record<string, () => Promise<unknown>>;

export class DependencyReadinessError extends Error {
  constructor(readonly failedDependencies: readonly string[]) {
    super(`Dependencies unavailable: ${failedDependencies.join(", ")}`);
    this.name = "DependencyReadinessError";
  }
}

async function runWithTimeout(
  check: () => Promise<unknown>,
  timeoutMs: number,
): Promise<void> {
  let timeout: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      check(),
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error("Readiness check timed out")), timeoutMs);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

export async function assertDependenciesReady(
  checks: DependencyReadinessChecks,
  timeoutMs = 5_000,
): Promise<void> {
  const results = await Promise.all(
    Object.entries(checks).map(async ([name, check]) => {
      try {
        await runWithTimeout(check, timeoutMs);
        return null;
      } catch {
        return name;
      }
    }),
  );
  const failed = results.filter((name): name is string => name !== null);
  if (failed.length > 0) throw new DependencyReadinessError(failed);
}
