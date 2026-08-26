import { z } from "zod";

export const captionLanguageSchema = z.enum(["pt", "en"]);
export type CaptionLanguage = z.infer<typeof captionLanguageSchema>;

export const captionPositionSchema = z.enum(["TOP", "CENTER", "BOTTOM"]);
export type CaptionPosition = z.infer<typeof captionPositionSchema>;

export const captionPresetIdSchema = z.enum([
  "BEASTLY",
  "YOUSHAEL",
  "MOZI",
  "GLITCH",
  "KARAOKE",
  "DEEP_DIVER",
  "POD_P",
  "POPLINE",
  "SEAMLESS",
]);
export type CaptionPresetId = z.infer<typeof captionPresetIdSchema>;

export const captionSelectionSchema = z.object({
  enabled: z.boolean().default(true),
  presetId: captionPresetIdSchema.default("KARAOKE"),
});
export type CaptionSelection = z.infer<typeof captionSelectionSchema>;

export type CaptionPresetStyle = {
  fontFamily: string;
  fontSize: number;
  primaryColor: string;
  highlightColor: string;
  outlineColor: string;
  outlineWidth: number;
  position: CaptionPosition;
  uppercase: boolean;
  activeWordScale: number;
  activeWordPopMs: number;
  maxWordsPerCue: number;
  shadow: number;
};

export const CAPTION_PRESET_STYLES: Record<CaptionPresetId, CaptionPresetStyle> = {
  BEASTLY: {
    fontFamily: "Montserrat Black", fontSize: 44, primaryColor: "#FFFFFF",
    highlightColor: "#FFFFFF", outlineColor: "#111111", outlineWidth: 4,
    position: "CENTER", uppercase: false, activeWordScale: 106, activeWordPopMs: 90,
    maxWordsPerCue: 3, shadow: 2,
  },
  YOUSHAEL: {
    fontFamily: "Montserrat Black", fontSize: 46, primaryColor: "#8B8B8B",
    highlightColor: "#28F2A0", outlineColor: "#101010", outlineWidth: 3,
    position: "CENTER", uppercase: true, activeWordScale: 108, activeWordPopMs: 100,
    maxWordsPerCue: 4, shadow: 1,
  },
  MOZI: {
    fontFamily: "Montserrat Black", fontSize: 58, primaryColor: "#FFFFFF",
    highlightColor: "#32FF4D", outlineColor: "#000000", outlineWidth: 5,
    position: "CENTER", uppercase: true, activeWordScale: 114, activeWordPopMs: 120,
    maxWordsPerCue: 3, shadow: 2,
  },
  GLITCH: {
    fontFamily: "Montserrat Black", fontSize: 54, primaryColor: "#FFB000",
    highlightColor: "#FF6B00", outlineColor: "#3A1300", outlineWidth: 4,
    position: "CENTER", uppercase: false, activeWordScale: 118, activeWordPopMs: 80,
    maxWordsPerCue: 3, shadow: 3,
  },
  KARAOKE: {
    fontFamily: "Montserrat Black", fontSize: 48, primaryColor: "#FFFFFF",
    highlightColor: "#C8FF65", outlineColor: "#000000", outlineWidth: 4,
    position: "BOTTOM", uppercase: true, activeWordScale: 112, activeWordPopMs: 120,
    maxWordsPerCue: 4, shadow: 2,
  },
  DEEP_DIVER: {
    fontFamily: "Roboto", fontSize: 42, primaryColor: "#E5E7EB",
    highlightColor: "#FFFFFF", outlineColor: "#303030", outlineWidth: 7,
    position: "BOTTOM", uppercase: false, activeWordScale: 105, activeWordPopMs: 100,
    maxWordsPerCue: 4, shadow: 3,
  },
  POD_P: {
    fontFamily: "Montserrat Black", fontSize: 48, primaryColor: "#FFFFFF",
    highlightColor: "#FF2BD6", outlineColor: "#160014", outlineWidth: 4,
    position: "CENTER", uppercase: true, activeWordScale: 113, activeWordPopMs: 110,
    maxWordsPerCue: 3, shadow: 2,
  },
  POPLINE: {
    fontFamily: "Montserrat Black", fontSize: 48, primaryColor: "#FFFFFF",
    highlightColor: "#67D5FF", outlineColor: "#111827", outlineWidth: 5,
    position: "CENTER", uppercase: true, activeWordScale: 110, activeWordPopMs: 90,
    maxWordsPerCue: 3, shadow: 2,
  },
  SEAMLESS: {
    fontFamily: "Montserrat Black", fontSize: 46, primaryColor: "#FFFFFF",
    highlightColor: "#74FF5B", outlineColor: "#173014", outlineWidth: 4,
    position: "BOTTOM", uppercase: false, activeWordScale: 108, activeWordPopMs: 100,
    maxWordsPerCue: 4, shadow: 2,
  },
};
