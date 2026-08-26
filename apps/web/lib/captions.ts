import type { CaptionPresetId, CaptionSelection, SubtitleStyle } from "./types";

export type CaptionPreset = {
  id: "NONE" | CaptionPresetId;
  name: string;
  preview: string;
  className: string;
  selection: CaptionSelection;
  style?: SubtitleStyle;
};

const preset = (
  id: CaptionPresetId,
  name: string,
  preview: string,
  className: string,
  style: SubtitleStyle,
): CaptionPreset => ({ id, name, preview, className, selection: { enabled: true, presetId: id }, style });

export const CAPTION_PRESETS: readonly CaptionPreset[] = [
  {
    id: "NONE",
    name: "Sem legenda",
    preview: "",
    className: "caption-preview-none",
    selection: { enabled: false, presetId: "KARAOKE" },
  },
  preset("BEASTLY", "Beastly", "To get", "caption-preview-beastly", {
    fontFamily: "Montserrat Black", fontSize: 44, primaryColor: "#FFFFFF",
    highlightColor: "#FFFFFF", outlineColor: "#111111", outlineWidth: 4, position: "CENTER",
  }),
  preset("YOUSHAEL", "Youshael", "TO GET STARTED", "caption-preview-youshael", {
    fontFamily: "Montserrat Black", fontSize: 46, primaryColor: "#8B8B8B",
    highlightColor: "#28F2A0", outlineColor: "#101010", outlineWidth: 3, position: "CENTER",
  }),
  preset("MOZI", "Mozi", "TO GET STARTED", "caption-preview-mozi", {
    fontFamily: "Montserrat Black", fontSize: 58, primaryColor: "#FFFFFF",
    highlightColor: "#32FF4D", outlineColor: "#000000", outlineWidth: 5, position: "CENTER",
  }),
  preset("GLITCH", "Glitch", "To get started", "caption-preview-glitch", {
    fontFamily: "Montserrat Black", fontSize: 54, primaryColor: "#FFB000",
    highlightColor: "#FF6B00", outlineColor: "#3A1300", outlineWidth: 4, position: "CENTER",
  }),
  preset("KARAOKE", "Karaokê", "CLIPPING WITH AI", "caption-preview-karaoke", {
    fontFamily: "Montserrat Black", fontSize: 48, primaryColor: "#FFFFFF",
    highlightColor: "#C8FF65", outlineColor: "#000000", outlineWidth: 4, position: "BOTTOM",
  }),
  preset("DEEP_DIVER", "Deep Diver", "To get started", "caption-preview-deep", {
    fontFamily: "Roboto", fontSize: 42, primaryColor: "#E5E7EB",
    highlightColor: "#FFFFFF", outlineColor: "#303030", outlineWidth: 7, position: "BOTTOM",
  }),
  preset("POD_P", "Pod P", "TO GET", "caption-preview-podp", {
    fontFamily: "Montserrat Black", fontSize: 48, primaryColor: "#FFFFFF",
    highlightColor: "#FF2BD6", outlineColor: "#160014", outlineWidth: 4, position: "CENTER",
  }),
  preset("POPLINE", "Popline", "TO GET STARTED", "caption-preview-popline", {
    fontFamily: "Montserrat Black", fontSize: 48, primaryColor: "#FFFFFF",
    highlightColor: "#67D5FF", outlineColor: "#111827", outlineWidth: 5, position: "CENTER",
  }),
  preset("SEAMLESS", "Seamless", "To get started", "caption-preview-seamless", {
    fontFamily: "Montserrat Black", fontSize: 46, primaryColor: "#FFFFFF",
    highlightColor: "#74FF5B", outlineColor: "#173014", outlineWidth: 4, position: "BOTTOM",
  }),
] as const;

export const DEFAULT_CAPTION_STYLE = CAPTION_PRESETS.find(
  (item) => item.id === "KARAOKE",
)!.style!;
