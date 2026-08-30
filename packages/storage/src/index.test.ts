import { describe, expect, it } from "vitest";

import {
  buildMusicKey,
  buildUserStoragePrefix,
  isProjectMusicKey,
  isUserStorageKey,
} from "./index.js";

describe("project music keys", () => {
  const owner = {
    userId: "3425e439-c8e4-49a4-a541-d8f265c794f5",
    projectId: "41ee8c1b-e877-4ba9-8735-e635f15b0038",
  };

  it("accepts the exact key generated for a project upload", () => {
    const key = buildMusicKey({
      ...owner,
      musicId: "09f909dd-b3e4-4dc0-9b9e-bdf85bddcbe2",
      filename: "soundtrack.mp3",
    });
    expect(isProjectMusicKey({ ...owner, key })).toBe(true);
  });

  it("rejects music from another project or a nested key", () => {
    const key = buildMusicKey({
      ...owner,
      musicId: "09f909dd-b3e4-4dc0-9b9e-bdf85bddcbe2",
      filename: "soundtrack.mp3",
    });
    expect(isProjectMusicKey({ ...owner, projectId: "another-project", key })).toBe(false);
    expect(isProjectMusicKey({ ...owner, key: `${key}/nested` })).toBe(false);
  });
});

describe("user storage prefix", () => {
  const userId = "3425e439-c8e4-49a4-a541-d8f265c794f5";

  it("accepts only keys nested below the exact user prefix", () => {
    const prefix = buildUserStoragePrefix(userId);
    expect(isUserStorageKey({ userId, key: `${prefix}projects/project/video.mp4` })).toBe(true);
    expect(isUserStorageKey({ userId, key: prefix })).toBe(false);
    expect(isUserStorageKey({ userId, key: `${prefix.slice(0, -1)}-other/video.mp4` })).toBe(false);
    expect(isUserStorageKey({ userId: "another-user", key: `${prefix}video.mp4` })).toBe(false);
  });
});
