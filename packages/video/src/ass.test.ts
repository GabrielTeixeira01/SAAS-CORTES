import { describe, expect, it } from "vitest";
import {
  cssHexToAss,
  escapeAssText,
  formatAssTimestamp,
  generateKaraokeAss,
  resolveCaptionMarginV,
} from "./ass.js";

describe("ASS helpers", () => {
  it("converts CSS RGB to ASS BGR", () => {
    expect(cssHexToAss("#12ABEF")).toBe("&H00EFAB12");
    expect(() => cssHexToAss("red")).toThrow("Invalid RGB color");
  });

  it("formats centisecond timestamps with carry", () => {
    expect(formatAssTimestamp(61.239)).toBe("0:01:01.24");
    expect(formatAssTimestamp(-2)).toBe("0:00:00.00");
  });

  it("neutralizes ASS override injection", () => {
    expect(escapeAssText("hello {\\pos(0,0)}\nworld")).toBe("hello ｛＼pos(0,0)｝ world");
  });
});

describe("generateKaraokeAss", () => {
  it.each([
    [1080, 1920, 270],
    [1080, 1080, 152],
    [1920, 1080, 152],
    [1080, 1350, 190],
  ])("uses a proportional caption safe area for %ix%i", (width, height, margin) => {
    expect(resolveCaptionMarginV(height)).toBe(margin);
    const ass = generateKaraokeAss(
      [{ word: "teste", start: 0, end: 1 }],
      { width, height, position: "BOTTOM" },
    );
    expect(ass).toContain(`PlayResX: ${width}`);
    expect(ass).toContain(`PlayResY: ${height}`);
    expect(ass).toContain(`,2,60,60,${margin},1`);
  });

  it("keeps an explicitly selected caption margin", () => {
    const ass = generateKaraokeAss(
      [{ word: "teste", start: 0, end: 1 }],
      { height: 1080, marginV: 90 },
    );
    expect(ass).toContain(",2,60,60,90,1");
  });

  it("highlights only the active word, adds a pop and wraps long captions", () => {
    const ass = generateKaraokeAss(
      [
        { word: "Uma", start: 0, end: 0.2 },
        { word: "ideia", start: 0.2, end: 0.65 },
        { word: "surpreendente", start: 0.65, end: 1.3 },
        { word: "agora", start: 1.3, end: 1.7 },
      ],
      {
        fontFamily: "Inter",
        primaryColor: "#FFFFFF",
        highlightColor: "#FFD400",
        position: "CENTER",
        maxCharactersPerLine: 12,
      },
    );

    expect(ass).toContain("PlayResX: 1080");
    expect(ass).toContain("Style: Karaoke,Inter,48,&H00FFFFFF,&H0000D4FF");
    expect(ass).toContain(",5,60,60,270,1");
    expect(ass).toContain("{\\b900}{\\c&H0000D4FF\\fscx112\\fscy112\\t(0,120,\\fscx100\\fscy100)}UMA{\\c&H00FFFFFF\\fscx100\\fscy100} IDEIA");
    expect(ass).toContain("SURPREENDENTE");
    expect(ass).not.toContain("{\\k");
    expect(ass.match(/^Dialogue:/gm)).toHaveLength(4);
  });

  it("starts a new cue after a long silence", () => {
    const ass = generateKaraokeAss([
      { word: "antes", start: 0, end: 0.4 },
      { word: "depois", start: 2, end: 2.4 },
    ]);
    expect(ass.match(/^Dialogue:/gm)).toHaveLength(2);
  });
});
