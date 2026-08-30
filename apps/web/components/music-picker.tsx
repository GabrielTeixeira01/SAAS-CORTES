"use client";

import { Music2, Pause, Play, Upload, Volume2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { BackgroundMusicDraft } from "@/lib/types";

type Props = {
  value: BackgroundMusicDraft | null;
  onChange: (value: BackgroundMusicDraft | null) => void;
  compact?: boolean;
  stopPreviewSignal?: number;
};

const maximumMusicBytes = 25 * 1024 * 1024;
const minimumSelectionSeconds = 0.5;

function finiteDuration(value: number): number | null {
  return Number.isFinite(value) && value > 0 ? Math.round(value * 10) / 10 : null;
}

function fileDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const audio = new Audio();
    const finish = (duration: number | null) => {
      URL.revokeObjectURL(url);
      resolve(duration);
    };
    audio.addEventListener("loadedmetadata", () => finish(finiteDuration(audio.duration)), { once: true });
    audio.addEventListener("error", () => finish(null), { once: true });
    audio.src = url;
  });
}

export function MusicPicker({ value, onChange, compact = false, stopPreviewSignal = 0 }: Props) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [playingKey, setPlayingKey] = useState<string>();
  const [fileError, setFileError] = useState<string>();

  useEffect(() => () => stopPreview(), []);
  useEffect(() => {
    if (stopPreviewSignal > 0) stopPreview();
  }, [stopPreviewSignal]);
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.volume = Math.min(1, Math.max(0.05, (value?.volume ?? 0.15) * 2.5));
    }
  }, [value?.volume]);

  function stopPreview() {
    audioRef.current?.pause();
    audioRef.current = null;
    setPlayingKey(undefined);
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
  }

  function togglePreview(input: {
    key: string;
    source: string | File;
    startSeconds: number;
    endSeconds: number | null;
    volume: number;
  }) {
    if (playingKey === input.key) {
      stopPreview();
      return;
    }
    stopPreview();
    const url = typeof input.source === "string" ? input.source : URL.createObjectURL(input.source);
    if (typeof input.source !== "string") objectUrlRef.current = url;
    const audio = new Audio(url);
    audio.volume = Math.min(1, Math.max(0.05, input.volume * 2.5));
    audio.currentTime = input.startSeconds;
    const stopAtSelectionEnd = () => {
      if (input.endSeconds !== null && audio.currentTime >= input.endSeconds) stopPreview();
    };
    audio.addEventListener("timeupdate", stopAtSelectionEnd);
    audio.addEventListener("ended", stopPreview, { once: true });
    audioRef.current = audio;
    setPlayingKey(input.key);
    void audio.play().catch(stopPreview);
  }

  async function selectDeviceFile(file?: File) {
    setFileError(undefined);
    if (!file) return;
    if (file.size > maximumMusicBytes) {
      setFileError("A música deve ter no máximo 25 MB.");
      return;
    }
    if (!file.type.startsWith("audio/") && !/\.(mp3|m4a|aac|wav|ogg)$/i.test(file.name)) {
      setFileError("Use um arquivo MP3, M4A, AAC, WAV ou OGG.");
      return;
    }
    stopPreview();
    const durationSeconds = await fileDuration(file);
    onChange({
      source: "DEVICE",
      file,
      durationSeconds,
      volume: value?.volume ?? 0.15,
      startSeconds: 0,
      endSeconds: durationSeconds,
      ducking: value?.ducking ?? true,
    });
  }

  const filename = value?.source === "DEVICE" ? value.file.name : value?.filename;
  const selectedDuration = value?.durationSeconds ?? null;
  const currentPreviewSource = value?.source === "DEVICE" ? value.file : null;

  return (
    <div className={`music-picker ${compact ? "music-picker-compact" : ""}`}>
      <div className="music-device-row">
        <input
          ref={fileInputRef}
          type="file"
          hidden
          accept="audio/mpeg,audio/mp4,audio/aac,audio/wav,audio/ogg,.mp3,.m4a,.aac,.wav,.ogg"
          onChange={(event) => void selectDeviceFile(event.target.files?.[0])}
        />
        <button
          type="button"
          className={`music-device-button ${value?.source === "DEVICE" || value?.source === "UPLOAD" ? "active" : ""}`}
          onClick={() => fileInputRef.current?.click()}
        >
          <span><Upload size={18} /></span>
          <span>
            <strong>{filename ?? "Enviar música do dispositivo"}</strong>
            <small>{filename ? "Clique para trocar o arquivo" : "MP3, M4A, AAC, WAV ou OGG · até 25 MB"}</small>
          </span>
        </button>
        {currentPreviewSource ? (
          <button
            type="button"
            className="music-device-preview"
            aria-label={`${playingKey === "selected" ? "Pausar" : "Ouvir"} faixa selecionada`}
            onClick={() => togglePreview({
              key: "selected",
              source: currentPreviewSource,
              startSeconds: value?.startSeconds ?? 0,
              endSeconds: value?.endSeconds ?? null,
              volume: value?.volume ?? 0.15,
            })}
          >
            {playingKey === "selected" ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" />}
          </button>
        ) : null}
      </div>
      {fileError ? <p className="music-file-error">{fileError}</p> : null}

      <button
        type="button"
        className={`music-none ${value === null ? "active" : ""}`}
        onClick={() => {
          stopPreview();
          onChange(null);
        }}
      >
        <span><Music2 size={16} /></span>
        <strong>Continuar sem música</strong>
      </button>

      {value ? (
        <div className="music-controls">
          <div className="music-duration-summary" aria-live="polite">
            <span>Duração total da música</span>
            <strong>
              {selectedDuration === null
                ? "Não detectada"
                : `${selectedDuration.toFixed(1).replace(".0", "").replace(".", ",")} segundos`}
            </strong>
          </div>
          <label className="music-volume-control">
            <span><Volume2 size={14} /> Volume <b>{Math.round(value.volume * 100)}%</b></span>
            <input
              type="range"
              min={0}
              max={50}
              step={1}
              value={Math.round(value.volume * 100)}
              onChange={(event) => onChange({ ...value, volume: Number(event.target.value) / 100 })}
            />
          </label>
          <div className="music-range-control">
            <span className="music-range-title">
              Trecho da música
              {selectedDuration !== null ? <small>Escolha entre 0 e {selectedDuration.toFixed(1).replace(".0", "")} s</small> : null}
            </span>
            <label>
              <span>Início</span>
              <div><input
                aria-label="Início do trecho da música em segundos"
                type="number"
                min={0}
                max={Math.max(0, (value.endSeconds ?? selectedDuration ?? 3_600) - minimumSelectionSeconds)}
                step={0.5}
                value={value.startSeconds}
                onChange={(event) => {
                  const nextStart = Math.max(0, Number(event.target.value));
                  const maximum = value.endSeconds === null
                    ? nextStart
                    : Math.max(0, value.endSeconds - minimumSelectionSeconds);
                  onChange({ ...value, startSeconds: Math.min(nextStart, maximum) });
                }}
              /><small>s</small></div>
            </label>
            <span className="music-range-arrow">→</span>
            <label>
              <span>Final</span>
              <div><input
                aria-label="Final do trecho da música em segundos"
                type="number"
                min={value.startSeconds + minimumSelectionSeconds}
                max={selectedDuration ?? 3_600}
                step={0.5}
                placeholder="Até o fim"
                value={value.endSeconds ?? ""}
                onChange={(event) => {
                  if (event.target.value === "") {
                    onChange({ ...value, endSeconds: null });
                    return;
                  }
                  const maximum = selectedDuration ?? 3_600;
                  const nextEnd = Math.min(maximum, Number(event.target.value));
                  onChange({
                    ...value,
                    endSeconds: Math.max(value.startSeconds + minimumSelectionSeconds, nextEnd),
                  });
                }}
              /><small>s</small></div>
            </label>
            <strong className="music-selection-duration">
              {value.endSeconds === null
                ? "Até o fim da faixa"
                : `${Math.max(0, value.endSeconds - value.startSeconds).toFixed(1).replace(".0", "")} s selecionados`}
            </strong>
          </div>
          <label className="music-ducking-control">
            <input
              type="checkbox"
              checked={value.ducking}
              onChange={(event) => onChange({ ...value, ducking: event.target.checked })}
            />
            <span><strong>Volume inteligente</strong><small>Reduz a música automaticamente durante a fala.</small></span>
          </label>
        </div>
      ) : null}
    </div>
  );
}
