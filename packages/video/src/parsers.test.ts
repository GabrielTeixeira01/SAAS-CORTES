import { describe, expect, it } from "vitest";
import { parseFfprobeJson, parseFrameRate } from "./ffmpeg.js";
import { mergeTranscriptChunks } from "./transcript.js";
import { buildViralMomentsPrompt, parseViralAnalysis } from "./viral.js";

describe("ffprobe parser", () => {
  it("extracts media facts and rational frame rate", () => {
    const probe = parseFfprobeJson(
      JSON.stringify({
        format: { duration: "123.456", format_name: "mov,mp4" },
        streams: [
          { codec_type: "video", width: 1920, height: 1080, avg_frame_rate: "30000/1001" },
          { codec_type: "audio" },
        ],
      }),
    );
    expect(probe.durationSeconds).toBe(123.456);
    expect(probe.width).toBe(1920);
    expect(probe.hasAudio).toBe(true);
    expect(probe.frameRate).toBeCloseTo(29.97, 2);
    expect(parseFrameRate("0/0")).toBeNull();
  });
});

describe("timestamped transcript chunk parser", () => {
  it("applies chunk offsets to words and segments", () => {
    const transcript = mergeTranscriptChunks([
      {
        offsetSeconds: 0,
        response: {
          language: "pt",
          duration: 10,
          text: "Primeiro bloco.",
          words: [{ word: "Primeiro", start: 0, end: 0.5 }],
          segments: [{ text: "Primeiro bloco.", start: 0, end: 2 }],
        },
      },
      {
        offsetSeconds: 900,
        response: {
          language: "pt",
          duration: 5,
          text: "Segundo bloco.",
          words: [{ word: " Segundo ", start: 0.2, end: 0.8 }],
          segments: [{ text: "Segundo bloco.", start: 0.2, end: 1.2 }],
        },
      },
    ]);

    expect(transcript.text).toBe("Primeiro bloco. Segundo bloco.");
    expect(transcript.words[1]).toEqual({ word: "Segundo", start: 900.2, end: 900.8 });
    expect(transcript.segments[1]?.start).toBe(900.2);
    expect(transcript.duration).toBe(905);
  });
});

describe("viral analysis response parser", () => {
  const moments = Array.from({ length: 5 }, (_, index) => ({
    start_timestamp: index * 100,
    end_timestamp: index * 100 + 45,
    score: 90 - index,
    title: `Momento ${index + 1}`,
    hook: `Gancho ${index + 1}`,
    justification: "Possui gancho, desenvolvimento e payoff claros.",
  }));

  it("extracts fenced JSON and validates 30-90 second intervals", () => {
    const result = parseViralAnalysis(`\n\`\`\`json\n${JSON.stringify({ moments })}\n\`\`\``, {
      videoDurationSeconds: 500,
    });
    expect(result).toHaveLength(5);
    expect(result[0]?.startTimestamp).toBe(0);
  });

  it("accepts HH:MM:SS timestamps", () => {
    const clockMoments = moments.map((moment, index) => ({
      ...moment,
      start_timestamp: `00:0${index}:00.000`,
      end_timestamp: `00:0${index}:45.000`,
    }));
    const result = parseViralAnalysis(JSON.stringify(clockMoments), {
      videoDurationSeconds: 300,
    });
    expect(result[1]?.startTimestamp).toBe(60);
  });

  it("rejects a clip shorter than 30 seconds", () => {
    const invalid = structuredClone(moments);
    invalid[0]!.end_timestamp = 12;
    expect(() =>
      parseViralAnalysis(JSON.stringify({ moments: invalid }), { videoDurationSeconds: 500 }),
    ).toThrow("invalid duration");
  });

  it("rejects substantially duplicated moments", () => {
    const invalid = structuredClone(moments);
    invalid[1]!.start_timestamp = 10;
    invalid[1]!.end_timestamp = 55;
    expect(() =>
      parseViralAnalysis(JSON.stringify({ moments: invalid }), { videoDurationSeconds: 500 }),
    ).toThrow("overlap too heavily");
  });
});

describe("viral analysis prompt", () => {
  it("requests all 12 moments supported by the processing job", () => {
    const prompt = buildViralMomentsPrompt({
      transcript: "[0.000-45.000] Conteudo de teste.",
      videoDurationSeconds: 500,
      requestedMoments: 12,
    });

    expect(prompt).toContain("Select exactly 12 non-overlapping, self-contained excerpts");
    expect(prompt).toContain("Hook strength and immediacy: 0-25");
    expect(prompt).toContain("target duration of 35-60 seconds");
    expect(prompt).toContain("A compelling interviewer question is a valid opening");
    expect(prompt).toContain("Preserve negations, conditions, attribution, and qualifications");
    expect(prompt).toContain("only from timestamp boundaries explicitly supplied");
    expect(prompt).toContain("Return exactly 12 moments ordered by score descending");
  });

  it("requires a title and literal opening hook for every moment", () => {
    const missingHook = Array.from({ length: 5 }, (_, index) => ({
      start_timestamp: index * 100,
      end_timestamp: index * 100 + 45,
      score: 90 - index,
      title: `Momento ${index + 1}`,
      hook: `Gancho ${index + 1}`,
      justification: "Possui gancho, desenvolvimento e payoff claros.",
    }));
    delete (missingHook[0] as Partial<(typeof missingHook)[number]>).hook;

    expect(() =>
      parseViralAnalysis(JSON.stringify({ moments: missingHook }), {
        videoDurationSeconds: 500,
      }),
    ).toThrow();
  });
});

it("rejects even small overlaps between otherwise valid clips", () => {
  const moments = [0, 44].map((start) => ({
    start_timestamp: start, end_timestamp: start + 45,
    score: 80, title: "Exemplo", hook: "Uma ideia",
    justification: "Uma ideia com uma conclusao completa.",
  }));
  expect(() => parseViralAnalysis(JSON.stringify({ moments }), {
    videoDurationSeconds: 100, minimumMoments: 2, maximumMoments: 2,
  })).toThrow("overlap");
  moments[1]!.start_timestamp = 45;
  expect(parseViralAnalysis(JSON.stringify({ moments }), {
    videoDurationSeconds: 100, minimumMoments: 2, maximumMoments: 2,
  })).toHaveLength(2);
});