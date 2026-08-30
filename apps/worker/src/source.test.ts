import { describe, expect, it } from "vitest";
import { isPrivateIp, isRetryableYtDlpFailure } from "./source.js";

describe("source IP policy", () => {
  it.each([
    "127.0.0.1",
    "10.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "192.168.0.1",
    "::1",
    "[::1]",
    "fc00::1",
    "::ffff:7f00:1",
    "::ffff:a9fe:a9fe",
    "::ffff:ac10:1",
  ])("blocks private or special address %s", (address) => {
    expect(isPrivateIp(address)).toBe(true);
  });

  it.each(["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"])(
    "allows globally routable address %s",
    (address) => {
      expect(isPrivateIp(address)).toBe(false);
    },
  );

  it("fails closed for invalid input", () => {
    expect(isPrivateIp("not-an-ip")).toBe(true);
  });
});

describe("yt-dlp retry policy", () => {
  it("retries transient network failures", () => {
    expect(isRetryableYtDlpFailure("ERROR: HTTP Error 503: Service Unavailable")).toBe(true);
  });

  it("does not retry deterministic availability failures", () => {
    expect(isRetryableYtDlpFailure("ERROR: Video unavailable")).toBe(false);
  });
});
