import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assertDependenciesReady,
  DependencyReadinessError,
} from "./readiness.js";

describe("dependency readiness", () => {
  it("runs all dependency checks", async () => {
    const calls: string[] = [];
    await assertDependenciesReady({
      database: async () => calls.push("database"),
      redis: async () => calls.push("redis"),
      storage: async () => calls.push("storage"),
    });
    assert.deepEqual(calls.sort(), ["database", "redis", "storage"]);
  });

  it("reports failed and timed-out dependencies only internally", async () => {
    await assert.rejects(
      assertDependenciesReady(
        {
          database: async () => undefined,
          redis: async () => {
            throw new Error("secret connection details");
          },
          storage: async () => new Promise(() => undefined),
        },
        10,
      ),
      (error) => {
        assert.equal(error instanceof DependencyReadinessError, true);
        assert.deepEqual(
          [...(error as DependencyReadinessError).failedDependencies].sort(),
          ["redis", "storage"],
        );
        return true;
      },
    );
  });
});
