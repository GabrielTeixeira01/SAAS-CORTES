"use client";

import {
  Check,
  Download,
  Edit,
  FileText,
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
  highlightColor: "#38BDF8",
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

  const ringColor = clip.score >= 80 ? "#38bdf8" : "#f59e0b";
  const platformTags = index % 3 === 0 ? ["TikTok", "Reels"] : index % 3 === 1 ? ["Shorts", "Reels"] : ["TikTok", "Shorts"];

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
    <article className="clip-card" style={{ background: "var(--panel)", border: "1px solid var(--line)", borderRadius: "16px", overflow: "hidden" }}>
      {/* Thumbnail 9:16 */}
      <div className="clip-thumb" style={{ position: "relative", aspectRatio: "9/16", background: "linear-gradient(160deg, #1e293b, #0f172a)", display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden" }}>
        {/* Score Ring */}
        <div className="score-ring" style={{ "--score": clip.score, "--ring-color": ringColor } as React.CSSProperties}>
          {clip.score}
        </div>

        {/* Duration Badge */}
        <div className="duration-badge">{formatDuration(duration)}</div>

        {/* Mini Waveform */}
        <div className="waveform-mini">
          {Array.from({ length: 24 }, (_, i) => (
            <div key={i} className="bar" style={{ height: `${6 + ((i * 11) % 20)}px` }} />
          ))}
        </div>

        {/* Video or Play Button */}
        {previewUrl ? (
          <video src={previewUrl} controls playsInline preload="metadata" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
        ) : (
          <button
            type="button"
            className="play-btn"
            style={{
              width: 48,
              height: 48,
              borderRadius: "50%",
              background: "rgba(255,255,255,0.12)",
              backdropFilter: "blur(8px)",
              border: "1px solid rgba(255,255,255,0.2)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              color: "#fff",
              cursor: "pointer",
              zIndex: 2,
            }}
            onClick={() => void ensurePreview()}
            disabled={busy === "preview"}
          >
            {busy === "preview" ? <LoaderCircle className="spin" size={18} /> : <Play fill="currentColor" size={18} style={{ marginLeft: 2 }} />}
          </button>
        )}

        {/* Platform Tags */}
        <div className="platform-row">
          {platformTags.map((tag) => (
            <span key={tag} className="platform-tag">{tag}</span>
          ))}
        </div>
      </div>

      {/* Clip Body */}
      <div className="clip-body" style={{ padding: "14px 16px" }}>
        <h3 className="clip-title" style={{ fontSize: "14px", fontWeight: 700, lineHeight: 1.35, marginBottom: "8px" }}>
          {clip.title}
        </h3>

        {/* AI Rationale */}
        <div className="ai-hook-explanation" style={{ marginBottom: "10px" }}>
          <Sparkles size={13} />
          <span>{clip.rationale ?? "Gancho forte e fala com alto potencial de engajamento."}</span>
        </div>

        <div className="clip-meta" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: "11px", color: "var(--muted)", fontFamily: "monospace" }}>
          <span className="cc" style={{ display: "flex", alignItems: "center", gap: 4, color: "#94a3b8" }}>
            <FileText size={12} /> legendado
          </span>
          <span>9:16</span>
        </div>
      </div>

      {/* Card Actions */}
      <div className="card-actions" style={{ display: "flex", borderTop: "1px solid var(--line)" }}>
        <button
          type="button"
          style={{
            flex: 1,
            background: "none",
            border: "none",
            padding: "11px 0",
            color: "var(--text)",
            fontSize: "12px",
            fontWeight: 600,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            cursor: "pointer",
            borderRight: "1px solid var(--line)",
          }}
          onClick={() => void download()}
          disabled={Boolean(busy)}
        >
          {busy === "download" ? <LoaderCircle className="spin" size={14} /> : <Download size={14} />}
          Baixar
        </button>
        <button
          type="button"
          className="primary"
          style={{
            flex: 1,
            background: "none",
            border: "none",
            padding: "11px 0",
            color: "#38bdf8",
            fontSize: 12,
            fontWeight: 700,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            cursor: "pointer",
          }}
          onClick={() => setExpanded((v) => !v)}
        >
          <Edit size={14} />
          {expanded ? "Fechar" : "Editar"}
        </button>
      </div>

      {/* Fine-Tuning Drawer */}
      {expanded ? (
        <div className="clip-editor" style={{ padding: "16px", borderTop: "1px solid var(--line)", background: "rgba(0,0,0,0.2)" }}>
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

      {message ? <p className="inline-message" role="status" style={{ padding: "8px 12px", fontSize: "11px", color: "var(--muted)" }}>{message}</p> : null}
    </article>
  );
}
