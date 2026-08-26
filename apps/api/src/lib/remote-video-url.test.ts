import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  canonicalizeYouTubeVideoUrl,
  isPublicIpAddress,
  resolvePublicRemoteVideoUrl,
  resolveYouTubeMetadataUrl,
} from "./remote-video-url.js";

describe("remote video URL safety", () => {
  it("rejects private, reserved and IPv4-mapped addresses", () => {
    for (const address of [
      "127.0.0.1",
      "10.0.0.1",
      "100.64.0.1",
      "169.254.169.254",
      "192.0.2.1",
      "224.0.0.1",
      "::1",
      "fc00::1",
      "fe80::1",
      "::ffff:127.0.0.1",
    ]) {
      assert.equal(isPublicIpAddress(address), false, address);
    }
    assert.equal(isPublicIpAddress("8.8.8.8"), true);
    assert.equal(isPublicIpAddress("2606:4700:4700::1111"), true);
  });

  it("rejects a hostname if any DNS answer is private", async () => {
    await assert.rejects(
      resolvePublicRemoteVideoUrl("https://example.com/video.mp4", {
        lookupAll: async () => [
          { address: "93.184.216.34", family: 4 },
          { address: "127.0.0.1", family: 4 },
        ],
      }),
      /Private or reserved network URLs/,
    );
  });

  it("allows only HTTPS public hosts on the default port", async () => {
    const lookupAll = async () => [{ address: "93.184.216.34", family: 4 as const }];
    assert.equal(
      (await resolvePublicRemoteVideoUrl("https://example.com/video.mp4", { lookupAll })).href,
      "https://example.com/video.mp4",
    );
    await assert.rejects(
      resolvePublicRemoteVideoUrl("https://example.com:8443/video.mp4", { lookupAll }),
      /custom port/,
    );
    await assert.rejects(
      resolvePublicRemoteVideoUrl("http://example.com/video.mp4", { lookupAll }),
      /Only HTTPS/,
    );
  });

  it("canonicalizes supported YouTube video shapes and discards extra parameters", () => {
    assert.equal(
      canonicalizeYouTubeVideoUrl("https://youtu.be/abcdefghijk?t=10")?.href,
      "https://www.youtube.com/watch?v=abcdefghijk",
    );
    assert.equal(
      canonicalizeYouTubeVideoUrl("https://www.youtube.com/shorts/abcdefghijk?feature=share")?.href,
      "https://www.youtube.com/watch?v=abcdefghijk",
    );
    assert.equal(canonicalizeYouTubeVideoUrl("https://example.com/video"), null);
    assert.throws(
      () => canonicalizeYouTubeVideoUrl("https://youtube.com/redirect?q=https://127.0.0.1"),
      /valid YouTube video URL/,
    );
  });

  it("resolves only the canonical YouTube host for metadata", async () => {
    const seen: string[] = [];
    const result = await resolveYouTubeMetadataUrl("https://youtu.be/abcdefghijk", {
      lookupAll: async (hostname) => {
        seen.push(hostname);
        return [{ address: "142.250.219.78", family: 4 }];
      },
    });
    assert.deepEqual(seen, ["www.youtube.com"]);
    assert.equal(result.href, "https://www.youtube.com/watch?v=abcdefghijk");
  });
});
