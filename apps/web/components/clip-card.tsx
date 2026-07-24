"use client";

import {
  Check,
  Download,
  LoaderCircle,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import { useMemo, useState } from "react";

import { ApiClient } from "@/lib/api";
import { formatDuration, isJobComplete, isJobFailed } from "@/lib/format";
import type { Clip, SubtitleStyle } from "@/lib/types";

const defaultStyle: SubtitleStyle = {
  fontFamily: "Montserrat Black",
  primaryColor: "#FFFFFF",
  highlightColor: "#32FF4D",
  outlineColor: "#000000",
  outlineWidth: 4,
  position: "CENTER",
  fontSize: 48,
};

type Props = {
  clip: Clip;
  index: number;
  durationMs: number;
  api: ApiClient;
  onUpdated(): Promise<void>;
};

export function ClipCard({ clip, index, durationMs, api, onUpdated }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [startMs, setStartMs] = useState(clip.startMs);
  const [endMs, setEndMs] = useState(clip.endMs);
  const [style, setStyle] = useState<SubtitleStyle>({ ...defaultStyle, ...clip.subtitleStyle });
  const [previewUrl, setPreviewUrl] = useState<string>();
  const [busy, setBusy] = useState<"preview" | "export" | "download">();
  const [message, setMessage] = useState<string>();
  const maxDuration = Math.max(durationMs, clip.endMs, 1);
  const duration = endMs - startMs;
  const validRange = duration >= 5_000 && duration <= 180_000 && endMs <= maxDuration;

  const rangeFill = useMemo(
    () => ({
      left: `${(startMs / maxDuration) * 100}%`,
      width: `${((endMs - startMs) / maxDuration) * 100}%`,
    }),
    [endMs, maxDuration, startMs],
  );

  async function ensurePreview() {
    if (previewUrl) return previewUrl;
    setBusy("preview");
    setMessage(undefined);
    try {
      const url = await api.getDownloadUrl(clip.id);
      setPreviewUrl(url);
      return url;
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Não foi possível abrir o clipe.");
      return undefined;
    } finally {
      setBusy(undefined);
    }
  }

  async function exportClip() {
    if (!validRange) return;
    setBusy("export");
    setMessage("Salvando ajustes…");
    try {
      await api.updateClip(clip.id, { startMs, endMs, subtitleStyle: style });
      const job = await api.exportClip(clip.id);
      setMessage("Renderizando uma nova versão…");
      for (let attempt = 0; attempt < 180; attempt += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 2_000));
        const current = await api.getJob(job.id);
        if (isJobComplete(current.status)) {
          setPreviewUrl(undefined);
          setMessage("Nova versão pronta.");
          await onUpdated();
          return;
        }
        if (isJobFailed(current.status)) {
          throw new Error(current.errorMessage ?? "A nova renderização falhou.");
        }
        setMessage(`Renderizando… ${current.progress}%`);
      }
      throw new Error("A exportação continua em segundo plano. Atualize em alguns minutos.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Não foi possível exportar o clipe.");
    } finally {
      setBusy(undefined);
    }
  }

  async function download() {
    setBusy("download");
    setMessage(undefined);
    try {
      const url = await api.getDownloadUrl(clip.id);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${clip.title.replace(/[^a-z0-9]+/gi, "-").toLowerCase() || "clip"}.mp4`;
      anchor.rel = "noopener";
      anchor.click();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Não foi possível baixar o clipe.");
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <article className="clip-card">
      <div className="clip-preview">
        {previewUrl ? (
          <video src={previewUrl} controls playsInline preload="metadata" />
        ) : (
          <button type="button" onClick={() => void ensurePreview()} disabled={busy === "preview"}>
            <span className="phone-frame-lines" aria-hidden="true" />
            <span className="play-chip">
              {busy === "preview" ? <LoaderCircle className="spin" /> : <Play fill="currentColor" />}
            </span>
            <span>Prévia 9:16</span>
          </button>
        )}
        <span className="clip-number">#{String(index + 1).padStart(2, "0")}</span>
        <span className="clip-duration">{formatDuration(duration)}</span>
      </div>

      <div className="clip-body">
        <div className="clip-score-row">
          <span className="score-pill"><Sparkles size={13} /> Potencial {clip.score}</span>
          <span className={`render-status ${clip.status.toLowerCase()}`}>
            <Check size={12} /> {clip.status === "READY" ? "Pronto" : clip.status}
          </span>
        </div>
        <h3>{clip.title}</h3>
        <p>{clip.rationale ?? "Trecho com gancho claro e ideia completa para vídeo curto."}</p>
        <div className="clip-timecode">
          <span>{formatDuration(startMs)}</span>
          <i />
          <span>{formatDuration(endMs)}</span>
        </div>

        <div className="clip-actions">
          <button className="button button-secondary button-small" type="button" onClick={() => setExpanded((value) => !value)}>
            <SlidersHorizontal size={15} /> Ajustar
          </button>
          <button className="button button-primary button-small" type="button" onClick={() => void download()} disabled={Boolean(busy)}>
            {busy === "download" ? <LoaderCircle className="spin" size={15} /> : <Download size={15} />}
            Baixar
          </button>
        </div>

        {expanded ? (
          <div className="clip-editor">
            <div className="editor-heading">
              <strong>Ajuste fino</strong>
              <div className="editor-heading-actions">
                <button type="button" onClick={() => setStyle({ ...defaultStyle })}>
                  <Sparkles size={13} /> Estilo dinâmico
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setStartMs(clip.startMs);
                    setEndMs(clip.endMs);
                    setStyle({ ...defaultStyle, ...clip.subtitleStyle });
                  }}
                >
                  <RotateCcw size={13} /> Restaurar
                </button>
              </div>
            </div>

            <div className="dual-range">
              <span className="dual-range-fill" style={rangeFill} />
              <input
                aria-label="Início do clipe"
                type="range"
                min={0}
                max={maxDuration}
                step={100}
                value={startMs}
                onChange={(event) => setStartMs(Math.min(Number(event.target.value), endMs - 5_000))}
              />
              <input
                aria-label="Fim do clipe"
                type="range"
                min={0}
                max={maxDuration}
                step={100}
                value={endMs}
                onChange={(event) => setEndMs(Math.max(Number(event.target.value), startMs + 5_000))}
              />
            </div>

            <div className="time-input-grid">
              <label>
                Início (segundos)
                <input type="number" min={0} step={0.1} value={(startMs / 1000).toFixed(1)} onChange={(event) => setStartMs(Number(event.target.value) * 1000)} />
              </label>
              <label>
                Fim (segundos)
                <input type="number" min={0} step={0.1} value={(endMs / 1000).toFixed(1)} onChange={(event) => setEndMs(Number(event.target.value) * 1000)} />
              </label>
            </div>

            <div className="style-grid">
              <label>
                Fonte
                <select value={style.fontFamily} onChange={(event) => setStyle({ ...style, fontFamily: event.target.value })}>
                  <option value="Montserrat Black">Montserrat Black</option>
                  <option value="Montserrat">Montserrat</option>
                  <option>Roboto</option>
                  <option>DejaVu Sans</option>
                  <option>Liberation Sans</option>
                </select>
              </label>
              <label>
                Posição
                <select value={style.position} onChange={(event) => setStyle({ ...style, position: event.target.value as SubtitleStyle["position"] })}>
                  <option value="TOP">Topo</option>
                  <option value="CENTER">Centro</option>
                  <option value="BOTTOM">Base</option>
                </select>
              </label>
              <label className="color-label">
                Texto
                <span>
                  <input type="color" value={style.primaryColor} onChange={(event) => setStyle({ ...style, primaryColor: event.target.value })} />
                  {style.primaryColor}
                </span>
              </label>
              <label className="color-label">
                Palavra ativa
                <span>
                  <input type="color" value={style.highlightColor} onChange={(event) => setStyle({ ...style, highlightColor: event.target.value })} />
                  {style.highlightColor}
                </span>
              </label>
              <label>
                Tamanho
                <input type="number" min={24} max={96} value={style.fontSize} onChange={(event) => setStyle({ ...style, fontSize: Number(event.target.value) })} />
              </label>
              <label>
                Contorno
                <input type="number" min={0} max={12} value={style.outlineWidth} onChange={(event) => setStyle({ ...style, outlineWidth: Number(event.target.value) })} />
              </label>
            </div>

            {!validRange ? <p className="field-error">O trecho precisa ter entre 5 e 180 segundos.</p> : null}
            <button className="button button-primary button-full" type="button" disabled={!validRange || Boolean(busy)} onClick={() => void exportClip()}>
              {busy === "export" ? <LoaderCircle className="spin" size={16} /> : <Sparkles size={16} />}
              Salvar e gerar nova versão
            </button>
          </div>
        ) : null}

        {message ? <p className="inline-message" role="status">{message}</p> : null}
      </div>
    </article>
  );
}
