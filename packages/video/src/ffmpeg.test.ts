import { describe, expect, it } from "vitest";
import { resolveRenderFilter, resolveVerticalOutputDimensions } from "./ffmpeg.js";

describe("resolveVerticalOutputDimensions", () => {
  it("keeps a valid Shorts canvas", () => {
    expect(resolveVerticalOutputDimensions(1080, 1920)).toEqual({ width: 1080, height: 1920 });
    expect(resolveVerticalOutputDimensions(720, 1280)).toEqual({ width: 720, height: 1280 });
  });

  it("keeps a requested horizontal canvas", () => {
    expect(resolveVerticalOutputDimensions(1920, 1080)).toEqual({ width: 1920, height: 1080 });
  });

  it("normalizes invalid clip settings to 1080x1920", () => {
    expect(resolveVerticalOutputDimensions(0, 0)).toEqual({ width: 1080, height: 1920 });
  });

  it("does not rotate the decoded video while fitting it to the output canvas", () => {
    expect(resolveRenderFilter(1080, 1920)).toBe(
      "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1",
    );
    expect(resolveRenderFilter(1080, 1920)).not.toContain("transpose");
  });
});
