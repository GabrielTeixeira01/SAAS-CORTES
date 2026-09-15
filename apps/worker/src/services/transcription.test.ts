import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadWorkerEnv } from "../env.js";
import { LocalTranscriptionService } from "./transcription.js";

const temporaryDirectories: string[] = [];
const services: LocalTranscriptionService[] = [];

afterEach(async () => {
  services.splice(0).forEach((service) => service.close());
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe("local transcription process adapter", () => {
  it("preserves words, segments, language and global chunk offsets", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "clipforge-transcription-test-"));
    temporaryDirectories.push(directory);
    const scriptPath = path.join(directory, "fake-transcriber.cjs");
    await writeFile(
      scriptPath,
      `require("node:readline").createInterface({ input: process.stdin }).on("line", () => {
  console.log(JSON.stringify({ type: "status", phase: "loading-model" }));
  console.log(JSON.stringify({ type: "status", phase: "transcribing" }));
  console.log(JSON.stringify({ type: "progress", phase: "transcribing", ratio: 0.5 }));
  const responses = [
    { offsetSeconds: 0, text: "Primeiro", word: "Primeiro" },
    { offsetSeconds: 600, text: "Segundo", word: "Segundo" }
  ];
  for (const item of responses) console.log(JSON.stringify({
    type: "chunk",
    offsetSeconds: item.offsetSeconds,
    response: {
      language: "pt",
      duration: 10,
      text: item.text,
      words: [{ word: item.word, start: 0.2, end: 0.8 }],
      segments: [{ id: 0, text: item.text, start: 0.2, end: 1, words: [{ word: item.word, start: 0.2, end: 0.8 }] }]
    }
  }));
  console.log(JSON.stringify({ type: "complete", device: "cpu", computeType: "int8" }));
});`,
      "utf8",
    );
    const env = loadWorkerEnv({
      OLLAMA_API_KEY: "test-key",
      PYTHON_PATH: process.execPath,
      WHISPER_SCRIPT_PATH: scriptPath,
      WHISPER_DEVICE: "cpu",
      WHISPER_COMPUTE_TYPE: "int8",
    });
    const service = new LocalTranscriptionService(env);
    services.push(service);
    const onChunkComplete = vi.fn();
    const onProgress = vi.fn();

    const result = await service.transcribe(
      [
        { path: "first.mp3", index: 0, offsetSeconds: 0, durationSeconds: 10 },
        { path: "second.mp3", index: 1, offsetSeconds: 600, durationSeconds: 10 },
      ],
      onChunkComplete,
      onProgress,
    );

    expect(result).toMatchObject({
      language: "pt",
      duration: 610,
      text: "Primeiro Segundo",
      words: [
        { word: "Primeiro", start: 0.2, end: 0.8 },
        { word: "Segundo", start: 600.2, end: 600.8 },
      ],
    });
    expect(result.segments[1]).toMatchObject({ start: 600.2, end: 601 });
    expect(onChunkComplete).toHaveBeenNthCalledWith(1, 1, 2);
    expect(onChunkComplete).toHaveBeenNthCalledWith(2, 2, 2);
    expect(onProgress).toHaveBeenNthCalledWith(1, { type: "status", phase: "loading-model" });
    expect(onProgress).toHaveBeenNthCalledWith(2, { type: "status", phase: "transcribing" });
    expect(onProgress).toHaveBeenNthCalledWith(3, {
      type: "progress",
      phase: "transcribing",
      ratio: 0.5,
    });
  });

  it("propagates progress callback failures without an unhandled rejection", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "clipforge-transcription-test-"));
    temporaryDirectories.push(directory);
    const scriptPath = path.join(directory, "fake-transcriber.cjs");
    await writeFile(
      scriptPath,
      `require("node:readline").createInterface({ input: process.stdin }).on("line", () => {
  console.log(JSON.stringify({ type: "status", phase: "loading-model" }));
  setTimeout(() => {}, 1000);
});`,
      "utf8",
    );
    const env = loadWorkerEnv({
      OLLAMA_API_KEY: "test-key",
      PYTHON_PATH: process.execPath,
      WHISPER_SCRIPT_PATH: scriptPath,
      WHISPER_DEVICE: "cpu",
      WHISPER_COMPUTE_TYPE: "int8",
    });
    const service = new LocalTranscriptionService(env);
    services.push(service);
    const callbackFailure = new Error("processing canceled");

    await expect(
      service.transcribe(
        [{ path: "first.mp3", index: 0, offsetSeconds: 0, durationSeconds: 10 }],
        undefined,
        async () => {
          throw callbackFailure;
        },
      ),
    ).rejects.toBe(callbackFailure);
  });

  it("requests Whisper translation when English captions are selected", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "clipforge-transcription-test-"));
    temporaryDirectories.push(directory);
    const scriptPath = path.join(directory, "fake-transcriber.cjs");
    await writeFile(
      scriptPath,
      `require("node:readline").createInterface({ input: process.stdin }).on("line", (input) => {
  const request = JSON.parse(input);
  console.log(JSON.stringify({
    type: "chunk",
    offsetSeconds: 0,
    response: {
      language: request.task === "translate" ? "en" : "pt",
      duration: 1,
      text: request.task,
      words: [{ word: request.task, start: 0, end: 1 }],
      segments: [{ id: 0, text: request.task, start: 0, end: 1 }]
    }
  }));
  console.log(JSON.stringify({ type: "complete", device: "cpu", computeType: "int8" }));
});`,
      "utf8",
    );
    const env = loadWorkerEnv({
      OLLAMA_API_KEY: "test-key",
      PYTHON_PATH: process.execPath,
      WHISPER_SCRIPT_PATH: scriptPath,
      WHISPER_DEVICE: "cpu",
      WHISPER_COMPUTE_TYPE: "int8",
    });
    const service = new LocalTranscriptionService(env);
    services.push(service);

    const result = await service.transcribe(
      [{ path: "first.mp3", index: 0, offsetSeconds: 0, durationSeconds: 1 }],
      undefined,
      undefined,
      "en",
    );

    expect(result).toMatchObject({ language: "en", text: "translate" });
  });
});
