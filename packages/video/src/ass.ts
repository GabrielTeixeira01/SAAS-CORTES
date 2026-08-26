import type { WordTimestamp } from "./types.js";

export type CaptionPosition = "TOP" | "CENTER" | "BOTTOM";

export interface AssStyleOptions {
  fontFamily?: string;
  fontSize?: number;
  primaryColor?: string;
  highlightColor?: string;
  outlineColor?: string;
  position?: CaptionPosition;
  marginV?: number;
  outline?: number;
  shadow?: number;
  bold?: boolean;
  maxWordsPerCue?: number;
  maxCharactersPerLine?: number;
  maxCueDurationSeconds?: number;
  maxGapSeconds?: number;
  uppercase?: boolean;
  activeWordScale?: number;
  activeWordPopMs?: number;
  fontWeight?: number;
}

export interface GenerateAssOptions extends AssStyleOptions {
  width?: number;
  height?: number;
  title?: string;
}

interface Cue {
  words: WordTimestamp[];
  start: number;
  end: number;
}

const DEFAULTS = {
  width: 1080,
  height: 1920,
  fontFamily: "Montserrat Black",
  fontSize: 48,
  primaryColor: "#FFFFFF",
  highlightColor: "#32FF4D",
  outlineColor: "#000000",
  position: "BOTTOM" as CaptionPosition,
  marginV: 270,
  outline: 5,
  shadow: 2,
  bold: true,
  maxWordsPerCue: 4,
  maxCharactersPerLine: 16,
  maxCueDurationSeconds: 2.8,
  maxGapSeconds: 0.85,
  uppercase: true,
  activeWordScale: 112,
  activeWordPopMs: 120,
  fontWeight: 900,
};

const CAPTION_SAFE_AREA_RATIO = 270 / 1920;

/** Keeps top/bottom captions in the same relative safe area on every canvas. */
export function resolveCaptionMarginV(height: number): number {
  finiteInRange(height, "height", 2, 8_192);
  return Math.round(height * CAPTION_SAFE_AREA_RATIO);
}

function finiteInRange(value: number, name: string, minimum: number, maximum: number): number {
  if (!Number.isFinite(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be between ${minimum} and ${maximum}`);
  }
  return value;
}

export function cssHexToAss(color: string): string {
  const match = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(color.trim());
  if (!match) throw new Error(`Invalid RGB color: ${color}`);
  return `&H00${match[3]!.toUpperCase()}${match[2]!.toUpperCase()}${match[1]!.toUpperCase()}`;
}

export function formatAssTimestamp(seconds: number): string {
  const centiseconds = Math.max(0, Math.round(seconds * 100));
  const hours = Math.floor(centiseconds / 360_000);
  const minutes = Math.floor((centiseconds % 360_000) / 6_000);
  const secs = Math.floor((centiseconds % 6_000) / 100);
  const cents = centiseconds % 100;
  return `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(cents).padStart(2, "0")}`;
}

export function escapeAssText(text: string): string {
  return text
    .replace(/\\/g, "＼")
    .replace(/\{/g, "｛")
    .replace(/\}/g, "｝")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function buildCues(words: readonly WordTimestamp[], options: typeof DEFAULTS): Cue[] {
  const validWords = words
    .map((word) => ({ ...word, word: escapeAssText(word.word) }))
    .filter(
      (word) =>
        word.word &&
        Number.isFinite(word.start) &&
        Number.isFinite(word.end) &&
        word.start >= 0 &&
        word.end > word.start,
    )
    .sort((a, b) => a.start - b.start || a.end - b.end);

  const cues: Cue[] = [];
  let current: WordTimestamp[] = [];
  let characterCount = 0;

  const flush = () => {
    if (current.length === 0) return;
    cues.push({ words: current, start: current[0]!.start, end: current.at(-1)!.end });
    current = [];
    characterCount = 0;
  };

  for (const word of validWords) {
    const first = current[0];
    const previous = current.at(-1);
    const nextCharacters = characterCount + (current.length > 0 ? 1 : 0) + word.word.length;
    const shouldBreak =
      current.length >= options.maxWordsPerCue ||
      (first !== undefined && word.end - first.start > options.maxCueDurationSeconds) ||
      (previous !== undefined && word.start - previous.end > options.maxGapSeconds) ||
      (current.length >= 3 && nextCharacters > options.maxCharactersPerLine * 2);
    if (shouldBreak) flush();

    current.push(word);
    characterCount += (current.length > 1 ? 1 : 0) + word.word.length;
  }
  flush();
  return cues;
}

function interactiveText(
  cue: Cue,
  activeWordIndex: number,
  options: typeof DEFAULTS,
): string {
  let lineCharacters = 0;
  return cue.words
    .map((word, index) => {
      const text = options.uppercase ? word.word.toLocaleUpperCase("pt-BR") : word.word;
      const separator =
        index === 0
          ? ""
          : lineCharacters + 1 + text.length > options.maxCharactersPerLine
            ? "\\N"
            : " ";
      lineCharacters =
        separator === "\\N" ? text.length : lineCharacters + separator.length + text.length;
      if (index !== activeWordIndex) return `${separator}${text}`;
      return `${separator}{\\c${cssHexToAss(options.highlightColor)}\\fscx${options.activeWordScale}\\fscy${options.activeWordScale}\\t(0,${options.activeWordPopMs},\\fscx100\\fscy100)}${text}{\\c${cssHexToAss(options.primaryColor)}\\fscx100\\fscy100}`;
    })
    .join("");
}

export function generateKaraokeAss(
  words: readonly WordTimestamp[],
  input: GenerateAssOptions = {},
): string {
  const outputHeight = input.height ?? DEFAULTS.height;
  const options = {
    ...DEFAULTS,
    ...input,
    marginV: input.marginV ?? resolveCaptionMarginV(outputHeight),
  };
  finiteInRange(options.width, "width", 2, 8_192);
  finiteInRange(options.height, "height", 2, 8_192);
  finiteInRange(options.fontSize, "fontSize", 8, 400);
  finiteInRange(options.marginV, "marginV", 0, options.height);
  finiteInRange(options.maxWordsPerCue, "maxWordsPerCue", 1, 30);
  finiteInRange(options.maxCharactersPerLine, "maxCharactersPerLine", 5, 100);
  finiteInRange(options.maxCueDurationSeconds, "maxCueDurationSeconds", 0.5, 15);
  finiteInRange(options.maxGapSeconds, "maxGapSeconds", 0, 10);
  finiteInRange(options.activeWordScale, "activeWordScale", 100, 160);
  finiteInRange(options.activeWordPopMs, "activeWordPopMs", 0, 1_000);
  finiteInRange(options.fontWeight, "fontWeight", 100, 900);

  const alignment = options.position === "TOP" ? 8 : options.position === "CENTER" ? 5 : 2;
  const header = `[Script Info]
; Generated by ClipForge
Title: ${escapeAssText(input.title ?? "ClipForge captions")}
ScriptType: v4.00+
WrapStyle: 2
ScaledBorderAndShadow: yes
YCbCr Matrix: TV.709
PlayResX: ${options.width}
PlayResY: ${options.height}

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Karaoke,${escapeAssText(options.fontFamily)},${options.fontSize},${cssHexToAss(options.primaryColor)},${cssHexToAss(options.highlightColor)},${cssHexToAss(options.outlineColor)},&H80000000,${options.bold ? -1 : 0},0,0,0,100,100,0,0,1,${options.outline},${options.shadow},${alignment},60,60,${options.marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text`;

  const dialogue = buildCues(words, options).flatMap((cue) =>
    cue.words.map((word, index) => {
      const next = cue.words[index + 1];
      const end = next && next.start > word.start ? next.start : word.end;
      return `Dialogue: 0,${formatAssTimestamp(word.start)},${formatAssTimestamp(Math.max(word.start + 0.01, end))},Karaoke,,0,0,0,,{\\b${options.fontWeight}}${interactiveText(cue, index, options)}`;
    }),
  );
  return `${header}\n${dialogue.join("\n")}\n`;
}
