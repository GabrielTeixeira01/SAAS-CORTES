"use client";

import {
  Download,
  Edit,
  Heart,
  LoaderCircle,
  MoreHorizontal,
  Play,
  RotateCcw,
  Sparkles,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { ApiClient } from "@/lib/api";
import { isJobComplete, isJobFailed } from "@/lib/format";
import type { Clip, SubtitleStyle } from "@/lib/types";

const defaultStyle: SubtitleStyle = {
  fontFamily: "Montserrat Black",
  primaryColor: "#FFFFFF",
  highlightColor: "#C8FF65",
  outlineColor: "#000000",
  outlineWidth: 4,
  position: "BOTTOM",
  fontSize: 48,
};

type Props = {
  clip: Clip;
  index: number;
  durationMs: number;
  api: ApiClient;
  onUpdated(): Promise<void>;
};

function formatTimeCode(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export function ClipCard({ clip, durationMs, api, onUpdated }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [startMs, setStartMs] = useState(clip.startMs);
  const [endMs, setEndMs] = useState(clip.endMs);
  const [style, setStyle] = useState<SubtitleStyle>({ ...defaultStyle, ...clip.subtitleStyle });
  const [previewUrl, setPreviewUrl] = useState<string>();
  const [busy, setBusy] = useState<"preview" | "export" | "download">();
  const [message, setMessage] = useState<string>();
  const [liked, setLiked] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement>(null);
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

  async function ensurePreview(showLoading = true) {
    if (previewUrl) return previewUrl;
    if (showLoading) setBusy("preview");
    setMessage(undefined);
    try {
      const url = await api.getDownloadUrl(clip.id);
      setPreviewUrl(url);
      return url;
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Não foi possível abrir o clipe.");
      return undefined;
    } finally {
      if (showLoading) setBusy(undefined);
    }
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void ensurePreview(false);
    // Load each generated clip preview as soon as it appears in the gallery.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clip.id]);

  useEffect(() => {
    if (!moreMenuOpen) return;

    function closeMenu(event: MouseEvent) {
      if (!moreMenuRef.current?.contains(event.target as Node)) {
        setMoreMenuOpen(false);
      }
    }

    function closeMenuWithEscape(event: KeyboardEvent) {
      if (event.key === "Escape") setMoreMenuOpen(false);
    }

    document.addEventListener("mousedown", closeMenu);
    document.addEventListener("keydown", closeMenuWithEscape);
    return () => {
      document.removeEventListener("mousedown", closeMenu);
      document.removeEventListener("keydown", closeMenuWithEscape);
    };
  }, [moreMenuOpen]);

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

  function restoreAdjustments() {
    setStartMs(clip.startMs);
    setEndMs(clip.endMs);
    setStyle({ ...defaultStyle, ...clip.subtitleStyle });
    setExpanded(true);
    setMoreMenuOpen(false);
  }

  return (
    <article className="opus-clip-card">
      {/* Thumbnail 9:16 */}
      <div className="opus-clip-thumb" onClick={() => void ensurePreview()} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter") void ensurePreview(); }}>
        {/* Timecodes at top */}
        <div className="opus-clip-timecodes">
          <span>{formatTimeCode(clip.startMs)}</span>
          <span>{formatTimeCode(clip.endMs)}</span>
        </div>

        {/* Like button */}
        <button
          type="button"
          className={`opus-clip-like ${liked ? "liked" : ""}`}
          onClick={(e) => { e.stopPropagation(); setLiked(!liked); }}
          aria-label="Favoritar"
        >
          <Heart size={14} fill={liked ? "#ef4444" : "none"} />
        </button>

        {/* Video or Play Button */}
        {previewUrl ? (
          <video
            src={previewUrl}
            controls
            controlsList="nofullscreen noremoteplayback"
            disablePictureInPicture
            disableRemotePlayback
            playsInline
            muted
            preload="auto"
            style={{ width: "100%", height: "100%", objectFit: "cover", position: "absolute", inset: 0, zIndex: 3 }}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.preventDefault()}
            onLoadedMetadata={(event) => {
              const preview = event.currentTarget;
              if (Number.isFinite(preview.duration) && preview.duration > 1) {
                preview.currentTime = Math.min(1, preview.duration / 4);
              }
            }}
          />
        ) : (
          <button
            type="button"
            className="opus-clip-play"
            onClick={(e) => { e.stopPropagation(); void ensurePreview(); }}
            disabled={busy === "preview"}
          >
            {busy === "preview" ? <LoaderCircle className="spin" size={20} /> : <Play fill="currentColor" size={20} style={{ marginLeft: 2 }} />}
          </button>
        )}
      </div>

      {/* Action Icons Row */}
      <div className="opus-clip-actions">
        <button type="button" onClick={() => void download()} disabled={Boolean(busy)} title="Baixar">
          {busy === "download" ? <LoaderCircle className="spin" size={14} /> : <Download size={14} />}
        </button>
        <button type="button" onClick={() => setExpanded((v) => !v)} title="Editar">
          <Edit size={14} />
        </button>
        <div className="opus-clip-more-wrap" ref={moreMenuRef}>
          <button
            type="button"
            className="opus-clip-more"
            title="Mais opções"
            aria-haspopup="menu"
            aria-expanded={moreMenuOpen}
            onClick={() => setMoreMenuOpen((open) => !open)}
          >
            <MoreHorizontal size={14} />
          </button>
          {moreMenuOpen ? (
            <div className="opus-clip-menu" role="menu">
              <button
                type="button"
                className="opus-clip-menu-item"
                role="menuitem"
                onClick={() => {
                  setMoreMenuOpen(false);
                  void download();
                }}
                disabled={Boolean(busy)}
              >
                <Download size={14} />
                Baixar vídeo
              </button>
              <button
                type="button"
                className="opus-clip-menu-item"
                role="menuitem"
                onClick={() => {
                  setExpanded(true);
                  setMoreMenuOpen(false);
                }}
              >
                <Edit size={14} />
                Abrir ajustes
              </button>
              <button
                type="button"
                className="opus-clip-menu-item"
                role="menuitem"
                onClick={restoreAdjustments}
              >
                <RotateCcw size={14} />
                Restaurar ajustes
              </button>
            </div>
          ) : null}
        </div>
      </div>

      {/* Title */}
      <div className="opus-clip-info">
        <h3>{clip.title}</h3>
      </div>

      {/* Status message */}
      {message ? <p className="opus-clip-message">{message}</p> : null}

      {/* Fine-Tuning Drawer */}
      {expanded ? (
        <div className="opus-clip-editor">
          <div className="editor-heading" style={{ display: "flex", justifyContent: "space-between", marginBottom: "12px" }}>
            <strong style={{ fontSize: "12px" }}>Ajuste fino</strong>
            <div className="editor-heading-actions" style={{ display: "flex", gap: "8px" }}>
              <button type="button" style={{ fontSize: "10px", color: "var(--muted)", background: "none", border: "none", cursor: "pointer" }} onClick={() => setStyle({ ...defaultStyle })}>
                <Sparkles size={11} /> Estilo dinâmico
              </button>
              <button
                type="button"
                style={{ fontSize: "10px", color: "var(--muted)", background: "none", border: "none", cursor: "pointer" }}
                onClick={() => {
                  setStartMs(clip.startMs);
                  setEndMs(clip.endMs);
                  setStyle({ ...defaultStyle, ...clip.subtitleStyle });
                }}
              >
                <RotateCcw size={11} /> Restaurar
              </button>
            </div>
          </div>

          <div className="dual-range" style={{ margin: "10px 0" }}>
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

          <div className="time-input-grid" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px", margin: "10px 0" }}>
            <label style={{ fontSize: "10px", color: "var(--muted)" }}>
              Início (s)
              <input type="number" min={0} step={0.1} value={(startMs / 1000).toFixed(1)} onChange={(event) => setStartMs(Number(event.target.value) * 1000)} style={{ width: "100%", padding: "6px", borderRadius: "6px", border: "1px solid var(--line)", background: "rgba(255,255,255,0.04)", color: "#fff" }} />
            </label>
            <label style={{ fontSize: "10px", color: "var(--muted)" }}>
              Fim (s)
              <input type="number" min={0} step={0.1} value={(endMs / 1000).toFixed(1)} onChange={(event) => setEndMs(Number(event.target.value) * 1000)} style={{ width: "100%", padding: "6px", borderRadius: "6px", border: "1px solid var(--line)", background: "rgba(255,255,255,0.04)", color: "#fff" }} />
            </label>
          </div>

          <div className="style-grid" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px", margin: "10px 0" }}>
            <label style={{ fontSize: "10px", color: "var(--muted)" }}>
              Fonte
              <select value={style.fontFamily} onChange={(event) => setStyle({ ...style, fontFamily: event.target.value })} style={{ width: "100%", padding: "6px", borderRadius: "6px", border: "1px solid var(--line)", background: "#0e1117", color: "#fff" }}>
                <option value="Montserrat Black">Montserrat Black</option>
                <option value="Montserrat">Montserrat</option>
                <option>Roboto</option>
              </select>
            </label>
            <label style={{ fontSize: "10px", color: "var(--muted)" }}>
              Posição
              <select value={style.position} onChange={(event) => setStyle({ ...style, position: event.target.value as SubtitleStyle["position"] })} style={{ width: "100%", padding: "6px", borderRadius: "6px", border: "1px solid var(--line)", background: "#0e1117", color: "#fff" }}>
                <option value="TOP">Topo</option>
                <option value="CENTER">Centro</option>
                <option value="BOTTOM">Base</option>
              </select>
            </label>
            <label className="color-label" style={{ fontSize: "10px", color: "var(--muted)" }}>
              Texto
              <input type="color" value={style.primaryColor} onChange={(event) => setStyle({ ...style, primaryColor: event.target.value })} style={{ width: "100%", height: "28px", borderRadius: "4px", border: "none", cursor: "pointer" }} />
            </label>
            <label className="color-label" style={{ fontSize: "10px", color: "var(--muted)" }}>
              Destaque
              <input type="color" value={style.highlightColor} onChange={(event) => setStyle({ ...style, highlightColor: event.target.value })} style={{ width: "100%", height: "28px", borderRadius: "4px", border: "none", cursor: "pointer" }} />
            </label>
          </div>

          {!validRange ? <p className="field-error" style={{ color: "#ef4444", fontSize: "10px" }}>O trecho precisa ter entre 5 e 180 segundos.</p> : null}
          <button className="button button-primary button-full" type="button" disabled={!validRange || Boolean(busy)} onClick={() => void exportClip()} style={{ marginTop: "10px" }}>
            {busy === "export" ? <LoaderCircle className="spin" size={14} /> : <Sparkles size={14} />}
            Salvar e Renderizar
          </button>
        </div>
      ) : null}
    </article>
  );
}
