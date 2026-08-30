import { describe, expect, it, vi } from "vitest";
import type { TimedTranscript } from "@clipforge/video";
import { loadWorkerEnv } from "../env.js";
import { OllamaTranscriptTranslationService } from "./transcript-translation.js";

const englishTranscript: TimedTranscript = {
  language: "en",
  duration: 2,
  text: "Hello world. How are you?",
  words: [
    { word: "Hello", start: 0, end: 0.4 },
    { word: "world.", start: 0.4, end: 0.9 },
    { word: "How", start: 1, end: 1.2 },
    { word: "are", start: 1.2, end: 1.5 },
    { word: "you?", start: 1.5, end: 2 },
  ],
  segments: [
    { id: 0, text: "Hello world.", start: 0, end: 0.9 },
    { id: 1, text: "How are you?", start: 1, end: 2 },
  ],
};

function testEnv() {
  return loadWorkerEnv({ OLLAMA_API_KEY: "test-key", OLLAMA_MAX_RETRIES: "0" });
}

describe("Ollama transcript translation", () => {
  it("returns only the selected language while preserving segment boundaries", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        message: {
          role: "assistant",
          content: JSON.stringify({
            translations: [
              { id: 0, text: "Olá, mundo." },
              { id: 1, text: "Como você está?" },
            ],
          }),
        },
      }),
    );
    const progress = vi.fn();
    const service = new OllamaTranscriptTranslationService(testEnv(), { fetch: fetchMock });

    const translated = await service.translate(englishTranscript, "pt", progress);

    expect(translated).toMatchObject({
      language: "pt",
      text: "Olá, mundo. Como você está?",
      segments: [
        { text: "Olá, mundo.", start: 0, end: 0.9 },
        { text: "Como você está?", start: 1, end: 2 },
      ],
    });
    expect(translated.text).not.toContain("Hello");
    expect(translated.words[0]?.start).toBe(0);
    expect(translated.words.at(-1)?.end).toBe(2);
    expect(progress).toHaveBeenCalledWith(1);
  });

  it("does not call the translator when the transcript already uses the target language", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const service = new OllamaTranscriptTranslationService(testEnv(), { fetch: fetchMock });

    const translated = await service.translate({ ...englishTranscript, language: "pt" }, "pt");

    expect(translated.language).toBe("pt");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects responses that omit requested segments", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () =>
      Response.json({
        message: {
          role: "assistant",
          content: JSON.stringify({ translations: [{ id: 0, text: "Olá, mundo." }] }),
        },
      }),
    );
    const service = new OllamaTranscriptTranslationService(testEnv(), { fetch: fetchMock });

    await expect(service.translate(englishTranscript, "pt")).rejects.toMatchObject({
      code: "INVALID_TRANSCRIPT_TRANSLATION",
      retryable: true,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
