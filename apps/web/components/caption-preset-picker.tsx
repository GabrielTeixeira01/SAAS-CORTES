"use client";

import { Ban } from "lucide-react";
import { CAPTION_PRESETS, type CaptionPreset } from "@/lib/captions";
import type { CaptionSelection, SubtitleStyle } from "@/lib/types";

type Props = {
  value: CaptionSelection;
  onSelect: (selection: CaptionSelection, style?: SubtitleStyle) => void;
  compact?: boolean;
};

function isSelected(value: CaptionSelection, preset: CaptionPreset): boolean {
  return preset.id === "NONE"
    ? !value.enabled
    : value.enabled && value.presetId === preset.id;
}
export function CaptionPresetPicker({ value, onSelect, compact = false }: Props) {
  return (
    <div className={`caption-preset-picker ${compact ? "caption-preset-picker-compact" : ""}`}>
      <div className="caption-preset-heading">
        <strong>Legenda</strong>
        <span>{value.enabled ? "Queimada no vídeo" : "Desativada"}</span>
      </div>
      <div className="caption-preset-grid">
        {CAPTION_PRESETS.map((preset) => (
          <button
            type="button"
            key={preset.id}
            className={`caption-preset-card ${isSelected(value, preset) ? "active" : ""}`}
            aria-pressed={isSelected(value, preset)}
            onClick={() => onSelect(preset.selection, preset.style)}
          >
            <span className={`caption-preset-preview ${preset.className}`}>
              {preset.id === "NONE" ? <Ban size={25} /> : preset.preview}
            </span>
            <small>{preset.name}</small>
          </button>
        ))}
      </div>
    </div>
  );
}
