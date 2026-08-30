import assert from "node:assert/strict";
import test from "node:test";
import { MAX_AVATAR_BYTES, normalizeAvatarDataUrl } from "./avatar.js";

function jpegDataUrl(size = 128) {
  const bytes = Buffer.alloc(size);
  bytes.set([0xff, 0xd8, 0xff], 0);
  bytes.set([0xff, 0xd9], size - 2);
  return `data:image/jpeg;base64,${bytes.toString("base64")}`;
}

test("normalizes a small JPEG avatar", () => {
  assert.equal(normalizeAvatarDataUrl(jpegDataUrl()), jpegDataUrl());
});

test("rejects non-JPEG avatar data", () => {
  assert.throws(() => normalizeAvatarDataUrl("data:image/png;base64,aGVsbG8="));
});

test("rejects avatars above the stored size limit", () => {
  assert.throws(() => normalizeAvatarDataUrl(jpegDataUrl(MAX_AVATAR_BYTES + 1)));
});