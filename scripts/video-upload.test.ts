import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiClient } from "../apps/web/lib/api.ts";

test("multipart upload renews rejected URLs and reports progress before a part finishes", async () => {
  const originalFetch = globalThis.fetch;
  const originalXhr = globalThis.XMLHttpRequest;
  const originalWindow = globalThis.window;
  const urls: string[] = [];
  const progress: number[] = [];
  const requests: string[] = [];
  class MockXhr extends EventTarget {
    upload = new EventTarget();
    status = 200;
    timeout = 0;
    url = "";
    open(_method: string, url: string) { this.url = url; urls.push(url); }
    getResponseHeader() { return '"part-etag"'; }
    abort() { this.dispatchEvent(new Event("abort")); this.dispatchEvent(new Event("loadend")); }
    send(body: Blob) {
      queueMicrotask(() => {
        const event = Object.assign(new Event("progress"), { loaded: body.size / 2 });
        this.upload.dispatchEvent(event);
        this.status = this.url === "expired" ? 403 : 200;
        this.dispatchEvent(new Event("load"));
        this.dispatchEvent(new Event("loadend"));
      });
    }
  }
  try {
    globalThis.XMLHttpRequest = MockXhr as unknown as typeof XMLHttpRequest;
    globalThis.window = { setTimeout: (callback: () => void) => setTimeout(callback, 0) } as unknown as Window & typeof globalThis;
    globalThis.fetch = async (input) => {
      requests.push(String(input));
      return new Response(JSON.stringify(String(input).endsWith("multipart-part-url") ? { url: "renewed" } : { completed: true }), { status: 200 });
    };
    const api = new ApiClient({ getToken: async () => "test" });
    await api.uploadFile({
      video: { id: "video", projectId: "project", status: "UPLOADING" },
      multipart: { uploadId: "upload", partSize: 10, parts: [{ partNumber: 1, url: "expired" }] },
    } as Parameters<ApiClient["uploadFile"]>[0], new File(["1234567890"], "clip.mp4"), (value) => progress.push(value));
    assert.deepEqual(urls, ["expired", "renewed"]);
    assert.ok(progress.includes(50));
    assert.equal(progress.at(-1), 100);
    assert.ok(requests.some((url) => url.endsWith("multipart-part-url")));
    assert.ok(requests.at(-1)?.endsWith("multipart-complete"));
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.XMLHttpRequest = originalXhr;
    globalThis.window = originalWindow;
  }
});

test("MKV uploads use supported MIME even when the browser reports an alias", async () => {
  const originalFetch = globalThis.fetch;
  try {
    let payload: { mimeType?: string } = {};
    globalThis.fetch = async (_url, options) => {
      payload = JSON.parse(String(options?.body));
      return new Response(JSON.stringify({ video: { id: "v", projectId: "p", status: "UPLOADING" }, upload: { method: "PUT", url: "signed" } }));
    };
    await new ApiClient({ getToken: async () => "test" }).createUpload("p", { name: "video.MKV", size: 100, type: "video/matroska" });
    assert.equal(payload.mimeType, "video/x-matroska");
  } finally { globalThis.fetch = originalFetch; }
});
