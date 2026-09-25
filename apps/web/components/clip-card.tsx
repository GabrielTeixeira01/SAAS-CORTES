"use client";

import {
  Check,
  Download,
  Edit,
  ExternalLink,
  Heart,
  Instagram,
  LoaderCircle,
  MoreHorizontal,
  Music2,
  Play,
  RotateCcw,
  Share2,
  Sparkles,
  Smartphone,
  X,
  Youtube,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { ApiClient } from "@/lib/api";
import { isJobComplete, isJobFailed } from "@/lib/format";
import type {
  BackgroundMusic,
  BackgroundMusicDraft,
  CaptionSelection,
  Clip,
  SubtitleStyle,
  Reframe,
} from "@/lib/types";
import { CaptionPresetPicker } from "./caption-preset-picker";
import { MusicPicker } from "./music-picker";
import { ReframeEditor } from "./reframe-editor";
import { ClipStudio } from "./clip-studio";
import { defaultVideoEffects, type VideoEffects } from "@/lib/types";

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
  durationMs: number;
  api: ApiClient;
  editing: boolean;
  onEditingChange(editing: boolean): void;
  onUpdated(): Promise<void>;
};

function formatTimeCode(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function greatestCommonDivisor(first: number, second: number): number {
  let left = Math.max(1, Math.round(first));
  let right = Math.max(1, Math.round(second));

  while (right !== 0) {
    const remainder = left % right;
    left = right;
    right = remainder;
  }

  return left;
}

function formatAspectRatio(width: number, height: number): string {
  const divisor = greatestCommonDivisor(width, height);
  const ratioWidth = Math.round(width / divisor);
  const ratioHeight = Math.round(height / divisor);

  return ratioWidth <= 100 && ratioHeight <= 100
    ? `${ratioWidth}:${ratioHeight}`
    : `${Math.round((width / height) * 100) / 100}:1`;
}

export function ClipCard({ clip, durationMs, api, editing, onEditingChange, onUpdated }: Props) {
  const [startMs, setStartMs] = useState(clip.startMs);
  const [effects, setEffects] = useState<VideoEffects>(clip.effects ?? defaultVideoEffects);
  const [reframe, setReframe] = useState<Reframe>(clip.reframe ?? { mode: "CENTER", x: 0.5, y: 0.5 });
  const [endMs, setEndMs] = useState(clip.endMs);
  const [style, setStyle] = useState<SubtitleStyle>({ ...defaultStyle, ...clip.subtitleStyle });
  const [backgroundMusic, setBackgroundMusic] = useState<BackgroundMusicDraft | null>(
    clip.backgroundMusic ?? null,
  );
  const [musicPreviewStopSignal, setMusicPreviewStopSignal] = useState(0);
  const [captions, setCaptions] = useState<CaptionSelection>(
    clip.captions ?? { enabled: true, presetId: "KARAOKE" },
  );
  const [previewUrl, setPreviewUrl] = useState<string>();
  const [previewOpen, setPreviewOpen] = useState(false);
  const [busy, setBusy] = useState<"preview" | "export" | "download" | "rename" | "share">();
  const [message, setMessage] = useState<string>();
  const [renaming, setRenaming] = useState(false);
  const [titleDraft, setTitleDraft] = useState(clip.title);
  const [liked, setLiked] = useState(false);
  const [shareMenuOpen, setShareMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const shareMenuRef = useRef<HTMLDivElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const maxDuration = Math.max(durationMs, clip.endMs, 1);
  const editableStartMs = clip.startMs;
  const editableEndMs = Math.min(clip.endMs, maxDuration);
  const editableDurationMs = Math.max(editableEndMs - editableStartMs, 1);
  const duration = endMs - startMs;
  const validRange = Number.isFinite(startMs) && Number.isFinite(endMs) && startMs >= editableStartMs && duration >= 5_000 && duration <= 180_000 && endMs <= editableEndMs;
  const outputWidth = clip.output?.width ?? 1080;
  const outputHeight = clip.output?.height ?? 1920;
  const outputAspect = formatAspectRatio(outputWidth, outputHeight);

  const rangeFill = useMemo(
    () => ({
      left: `${((startMs - editableStartMs) / editableDurationMs) * 100}%`,
      width: `${((endMs - startMs) / editableDurationMs) * 100}%`,
    }),
    [editableDurationMs, editableStartMs, endMs, startMs],
  );

  function setClippedStart(value: number) {
    if (!Number.isFinite(value)) return;
    setStartMs(Math.max(editableStartMs, Math.min(value, endMs - 5_000)));
  }

  function setClippedEnd(value: number) {
    if (!Number.isFinite(value)) return;
    setEndMs(Math.min(editableEndMs, Math.max(value, startMs + 5_000)));
  }

  async function ensurePreview(showLoading = true, forceRefresh = false) {
    if (previewUrl && !forceRefresh) return previewUrl;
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

  async function openPreview() {
    const url = await ensurePreview();
    if (url) setPreviewOpen(true);
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void ensurePreview(false, true);
    // Load every newly rendered revision instead of keeping the previous signed URL.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clip.id, clip.output?.renderedAt]);

  useEffect(() => {
    if (!previewOpen) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const closeWithEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPreviewOpen(false);
    };
    document.addEventListener("keydown", closeWithEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", closeWithEscape);
    };
  }, [previewOpen]);

  useEffect(() => {
    if (!moreMenuOpen && !shareMenuOpen) return;

    function closeMenu(event: MouseEvent) {
      if (!shareMenuRef.current?.contains(event.target as Node)) setShareMenuOpen(false);
      if (!moreMenuRef.current?.contains(event.target as Node)) setMoreMenuOpen(false);
    }

    function closeMenuWithEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setShareMenuOpen(false);
        setMoreMenuOpen(false);
      }
    }

    document.addEventListener("mousedown", closeMenu);
    document.addEventListener("keydown", closeMenuWithEscape);
    return () => {
      document.removeEventListener("mousedown", closeMenu);
      document.removeEventListener("keydown", closeMenuWithEscape);
    };
  }, [moreMenuOpen, shareMenuOpen]);

  async function exportClip(splitMs?: number) {
    if (!validRange) return;
    if (splitMs !== undefined && (splitMs - startMs < 5000 || endMs - splitMs < 5000)) return;
    setMusicPreviewStopSignal((current) => current + 1);
    setBusy("export");
    setMessage("Salvando ajustes…");
    try {
      let resolvedMusic: BackgroundMusic | null =
        backgroundMusic?.source === "UPLOAD" ? backgroundMusic : null;

      if (backgroundMusic && backgroundMusic.source !== "UPLOAD") {
        setMessage("Enviando música…");
        const musicFile = backgroundMusic.file;
        const ticket = await api.createMusicUpload(clip.projectId, musicFile);
        await api.uploadMusicFile(ticket, musicFile);
        resolvedMusic = {
          source: "UPLOAD",
          storageKey: ticket.storageKey,
          filename: ticket.filename,
          volume: backgroundMusic.volume,
          startSeconds: backgroundMusic.startSeconds,
          endSeconds: backgroundMusic.endSeconds,
          durationSeconds: backgroundMusic.durationSeconds,
          ducking: backgroundMusic.ducking,
        };
        setBackgroundMusic(resolvedMusic);
      }

      await api.updateClip(clip.id, {
        startMs,
        endMs,
        subtitleStyle: style,
        reframe,
        backgroundMusic: resolvedMusic,
        captions,
        effects,
      });
      const ids = splitMs === undefined ? [clip.id] : await api.splitClip(clip.id, splitMs)
        .then(({ left, right }) => [left.id, right.id]);
      const jobs = [];
      for (const id of ids) jobs.push(await api.exportClip(id));
      setMessage("Renderizando uma nova versão…");

      for (let attempt = 0; attempt < 180; attempt += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 2_000));
        const currents = await Promise.all(jobs.map(job => api.getJob(job.id)));
        if (currents.every(current => isJobComplete(current.status))) {
          setPreviewUrl(undefined);
          setMessage(resolvedMusic ? "Nova versão pronta com música." : "Nova versão pronta.");
          await onUpdated();
          onEditingChange(false);
          return;
        }
        const failed = currents.find(current => isJobFailed(current.status) || current.status === "CANCELED");
        if (failed) {
          throw new Error(failed.errorMessage ?? "A nova renderização falhou ou foi cancelada.");
        }
        setMessage(`Renderizando… ${Math.round(currents.reduce((sum, current) => sum + current.progress, 0) / currents.length)}%`);
      }

      throw new Error("A exportação continua em segundo plano. Atualize em alguns minutos.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Não foi possível exportar o clipe.");
    } finally {
      setBusy(undefined);
    }
  }

  async function download(): Promise<boolean> {
    setBusy("download");
    setMessage(undefined);
    try {
      const url = await api.getDownloadUrl(clip.id);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = clipFilename();
      anchor.rel = "noopener";
      anchor.click();
      return true;
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Não foi possível baixar o clipe.");
      return false;
    } finally {
      setBusy(undefined);
    }
  }

  function clipFilename(): string {
    return `${clip.title.replace(/[^a-z0-9]+/gi, "-").toLowerCase() || "clip"}.mp4`;
  }

  async function downloadForPublishing(platform: "Instagram" | "TikTok" | "YouTube") {
    const destinations = {
      Instagram: "https://www.instagram.com/",
      TikTok: "https://www.tiktok.com/upload",
      YouTube: "https://www.youtube.com/upload",
    } as const;

    setShareMenuOpen(false);
    window.open(destinations[platform], "_blank", "noopener,noreferrer");
    const downloaded = await download();
    if (downloaded) {
      setMessage(`Clipe baixado. Selecione ${clipFilename()} na tela de publicação do ${platform}.`);
    }
  }

  async function shareFromDevice() {
    setBusy("share");
    setMessage(undefined);
    try {
      const file = await api.getShareFile(clip.id, clipFilename());
      const shareData = {
        files: [file],
        title: clip.title,
        text: clip.title,
      };

      if (typeof navigator.share !== "function" || !navigator.canShare?.(shareData)) {
        throw new Error("O compartilhamento direto está disponível em celulares compatíveis. Use uma das opções abaixo neste dispositivo.");
      }

      await navigator.share(shareData);
      setShareMenuOpen(false);
      setMessage("Clipe enviado para compartilhamento.");
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setMessage(error instanceof Error ? error.message : "Não foi possível compartilhar o clipe.");
    } finally {
      setBusy(undefined);
    }
  }

  async function saveTitle() {
    const title = titleDraft.trim();
    if (!title || title === clip.title) {
      setTitleDraft(clip.title);
      setRenaming(false);
      return;
    }

    setBusy("rename");
    setMessage(undefined);
    try {
      await api.renameClip(clip.id, title);
      await onUpdated();
      setRenaming(false);
      setMessage("Nome atualizado.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Não foi possível alterar o nome.");
    } finally {
      setBusy(undefined);
    }
  }

  function restoreAdjustments() {
    setEffects(clip.effects ?? defaultVideoEffects);
    setReframe(clip.reframe ?? { mode: "CENTER", x: 0.5, y: 0.5 });
    setStartMs(clip.startMs);
    setEndMs(clip.endMs);
    setStyle({ ...defaultStyle, ...clip.subtitleStyle });
    setBackgroundMusic(clip.backgroundMusic ?? null);
    setCaptions(clip.captions ?? { enabled: true, presetId: "KARAOKE" });
    onEditingChange(true);
    setMoreMenuOpen(false);
  }

  return (
    <article className={`opus-clip-card ${shareMenuOpen ? "sharing" : ""}`}>
      <div
        className="opus-clip-thumb"
        style={{ aspectRatio: `${outputWidth} / ${outputHeight}` }}
        onClick={() => void openPreview()}
        role="button"
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            void openPreview();
          }
        }}
      >
        <div className="opus-clip-timecodes">
          <span>{formatTimeCode(clip.startMs)}</span>
          <span>{formatTimeCode(clip.endMs)}</span>
        </div>

        <button
          type="button"
          className={`opus-clip-like ${liked ? "liked" : ""}`}
          onClick={(event) => {
            event.stopPropagation();
            setLiked(!liked);
          }}
          aria-label="Favoritar"
        >
          <Heart size={14} fill={liked ? "#ef4444" : "none"} />
        </button>

        {previewUrl ? (
          <video
            src={previewUrl}
            muted
            disablePictureInPicture
            disableRemotePlayback
            playsInline
            preload="metadata"
            tabIndex={-1}
            aria-hidden="true"
            style={{ width: "100%", height: "100%", objectFit: "cover", position: "absolute", inset: 0, zIndex: 3 }}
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
            onClick={(event) => {
              event.stopPropagation();
              void openPreview();
            }}
            disabled={busy === "preview"}
          >
            {busy === "preview" ? <LoaderCircle className="spin" size={20} /> : <Play fill="currentColor" size={20} style={{ marginLeft: 2 }} />}
          </button>
        )}
      </div>

      <div className="opus-clip-actions">
        <button type="button" onClick={() => void download()} disabled={Boolean(busy)} title="Baixar">
          {busy === "download" ? <LoaderCircle className="spin" size={14} /> : <Download size={14} />}
        </button>
        <div className="opus-clip-share-wrap" ref={shareMenuRef}>
          <button
            type="button"
            title="Compartilhar"
            aria-label="Compartilhar clipe"
            aria-haspopup="dialog"
            aria-expanded={shareMenuOpen}
            disabled={Boolean(busy)}
            onClick={() => {
              setMoreMenuOpen(false);
              setShareMenuOpen((open) => !open);
            }}
          >
            {busy === "share" ? <LoaderCircle className="spin" size={14} /> : <Share2 size={14} />}
          </button>
          {shareMenuOpen ? (
            <div className="opus-share-menu" role="dialog" aria-label="Compartilhar clipe">
              <div className="opus-share-heading">
                <strong>Compartilhar clipe</strong>
                <small>Publique o MP4 nas suas redes</small>
              </div>
              <button
                type="button"
                className="opus-share-device"
                onClick={() => void shareFromDevice()}
                disabled={Boolean(busy)}
              >
                <span className="opus-share-icon opus-share-icon-device"><Smartphone size={17} /></span>
                <span><strong>Compartilhar pelo celular</strong><small>Instagram, TikTok, YouTube e mais</small></span>
                <Share2 size={14} />
              </button>
              <div className="opus-share-divider"><span>ou preparar para publicar</span></div>
              <div className="opus-share-platforms">
                <button type="button" onClick={() => void downloadForPublishing("Instagram")}>
                  <span className="opus-share-icon opus-share-icon-instagram"><Instagram size={17} /></span>
                  <span>Instagram</span>
                  <ExternalLink size={12} />
                </button>
                <button type="button" onClick={() => void downloadForPublishing("TikTok")}>
                  <span className="opus-share-icon opus-share-icon-tiktok"><Music2 size={17} /></span>
                  <span>TikTok</span>
                  <ExternalLink size={12} />
                </button>
                <button type="button" onClick={() => void downloadForPublishing("YouTube")}>
                  <span className="opus-share-icon opus-share-icon-youtube"><Youtube size={17} /></span>
                  <span>YouTube</span>
                  <ExternalLink size={12} />
                </button>
              </div>
              <p className="opus-share-note">No computador, o clipe é baixado e a tela de publicação é aberta.</p>
            </div>
          ) : null}
        </div>
        <button
          type="button"
          onClick={() => onEditingChange(!editing)}
          title={editing ? "Fechar editor" : "Editar"}
          aria-pressed={editing}
        >
          {editing ? <X size={14} /> : <Edit size={14} />}
        </button>
        <div className="opus-clip-more-wrap" ref={moreMenuRef}>
          <button
            type="button"
            className="opus-clip-more"
            title="Mais opções"
            aria-haspopup="menu"
            aria-expanded={moreMenuOpen}
            onClick={() => {
              setShareMenuOpen(false);
              setMoreMenuOpen((open) => !open);
            }}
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
                  onEditingChange(true);
                  setMoreMenuOpen(false);
                }}
              >
                <Edit size={14} />
                Editar clipe
              </button>
              <button
                type="button"
                className="opus-clip-menu-item"
                role="menuitem"
                onClick={() => {
                  setTitleDraft(clip.title);
                  setRenaming(true);
                  setMoreMenuOpen(false);
                }}
              >
                <Edit size={14} />
                Renomear vídeo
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

      <div className="opus-clip-info">
        <div className="opus-clip-format" title={`Resolução do clipe: ${outputWidth} × ${outputHeight}`}>
          <span>{outputAspect}</span>
          <small>{outputWidth} × {outputHeight}</small>
        </div>
        {renaming ? (
          <div className="opus-clip-title-editor">
            <input
              autoFocus
              value={titleDraft}
              maxLength={180}
              aria-label="Nome do vídeo"
              onChange={(event) => setTitleDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void saveTitle();
                if (event.key === "Escape") {
                  setTitleDraft(clip.title);
                  setRenaming(false);
                }
              }}
            />
            <button type="button" onClick={() => void saveTitle()} disabled={!titleDraft.trim() || busy === "rename"} title="Salvar nome">
              {busy === "rename" ? <LoaderCircle className="spin" size={13} /> : <Check size={13} />}
            </button>
            <button type="button" onClick={() => { setTitleDraft(clip.title); setRenaming(false); }} disabled={busy === "rename"} title="Cancelar">
              <X size={13} />
            </button>
          </div>
        ) : (
          <button type="button" className="opus-clip-title" onClick={() => { setTitleDraft(clip.title); setRenaming(true); }} title="Clique para renomear">
            <h3>{clip.title}</h3>
            <Edit size={12} />
          </button>
        )}
      </div>

      {message ? <p className="opus-clip-message">{message}</p> : null}

      {previewOpen && previewUrl
        ? createPortal(
            <div
              className="clip-lightbox-backdrop"
              role="presentation"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) setPreviewOpen(false);
              }}
            >
              <section
                className="clip-lightbox"
                role="dialog"
                aria-modal="true"
                aria-label={`Prévia de ${clip.title}`}
              >
                <header className="clip-lightbox-head">
                  <div>
                    <strong>{clip.title}</strong>
                    <span>
                      {formatTimeCode(clip.startMs)}–{formatTimeCode(clip.endMs)} · {outputAspect}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPreviewOpen(false)}
                    aria-label="Fechar vídeo"
                  >
                    <X size={20} />
                  </button>
                </header>
                <div className="clip-lightbox-player">
                  <video
                    src={previewUrl}
                    controls
                    autoPlay
                    playsInline
                    preload="metadata"
                  />
                </div>
              </section>
            </div>,
            document.body,
          )
        : null}

      {editing ? (
        <ClipStudio api={api} clip={clip} startMs={startMs} endMs={endMs}
          editableStartMs={editableStartMs} editableEndMs={editableEndMs}
          reframe={reframe} effects={effects} captions={captions} subtitleStyle={style}
          busy={Boolean(busy)} onStart={setClippedStart} onEnd={setClippedEnd}
          onSplit={position => { if (window.confirm("Dividir este clipe em duas partes e renderizar ambas com os ajustes atuais?")) void exportClip(position); }}
          onClose={() => onEditingChange(false)}>
        <div className="opus-clip-editor">
          <p className="studio-note">Ajustes mantidos enquanto esta página estiver aberta. Use Salvar e renderizar para aplicar ao vídeo.</p>
          <div className="editor-heading" style={{ display: "flex", justifyContent: "space-between", marginBottom: "12px" }}>
            <div className="editor-heading-title">
              <strong style={{ fontSize: "12px" }}>Editar clipe</strong>
              <span>{outputAspect} · {outputWidth} × {outputHeight}</span>
            </div>
            <div className="editor-heading-actions" style={{ display: "flex", gap: "8px" }}>
              <button
                type="button"
                style={{ fontSize: "10px", color: "var(--muted)", background: "none", border: "none", cursor: "pointer" }}
                onClick={() => setStyle({ ...defaultStyle })}
              >
                <Sparkles size={11} /> Estilo dinâmico
              </button>
              <button
                type="button"
                style={{ fontSize: "10px", color: "var(--muted)", background: "none", border: "none", cursor: "pointer" }}
                onClick={restoreAdjustments}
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
              min={editableStartMs}
              max={editableEndMs}
              step={100}
              value={startMs}
              onChange={(event) => setClippedStart(Number(event.target.value))}
            />
            <input
              aria-label="Fim do clipe"
              type="range"
              min={editableStartMs}
              max={editableEndMs}
              step={100}
              value={endMs}
              onChange={(event) => setClippedEnd(Number(event.target.value))}
            />
          </div>

          <div className="time-input-grid" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px", margin: "10px 0" }}>
            <label style={{ fontSize: "10px", color: "var(--muted)" }}>
              Início (s)
              <input
                type="number"
                min={0}
                max={editableDurationMs / 1000}
                step={0.1}
                value={((startMs - editableStartMs) / 1000).toFixed(1)}
                onChange={(event) => setClippedStart(editableStartMs + Number(event.target.value) * 1000)}
                style={{ width: "100%", padding: "6px", borderRadius: "6px", border: "1px solid var(--line)", background: "var(--panel-soft)", color: "var(--text)" }}
              />
            </label>
            <label style={{ fontSize: "10px", color: "var(--muted)" }}>
              Fim (s)
              <input
                type="number"
                min={0}
                max={editableDurationMs / 1000}
                step={0.1}
                value={((endMs - editableStartMs) / 1000).toFixed(1)}
                onChange={(event) => setClippedEnd(editableStartMs + Number(event.target.value) * 1000)}
                style={{ width: "100%", padding: "6px", borderRadius: "6px", border: "1px solid var(--line)", background: "var(--panel-soft)", color: "var(--text)" }}
              />
            </label>
          </div>

          <ReframeEditor api={api} videoId={clip.videoId} startMs={startMs} endMs={endMs}
            width={outputWidth} height={outputHeight} value={reframe} onChange={setReframe} hidePreview />

          <fieldset className="studio-effects"><legend>Cor e acabamento</legend>
            <label>Filtro <select value={effects.preset} onChange={event => setEffects({ ...effects, preset: event.target.value as VideoEffects["preset"] })}>
              <option value="NATURAL">Natural</option><option value="VIBRANT">Vibrante</option><option value="CINEMA">Cinema</option><option value="MONO">Preto e branco</option><option value="DRAMATIC">Dramático</option><option value="BRIGHT">Claro</option>
            </select></label>
            {([{ key: "brightness", label: "Brilho", min: -0.25, max: 0.25, step: 0.01 },
              { key: "contrast", label: "Contraste", min: 0.5, max: 1.5, step: 0.01 },
              { key: "saturation", label: "Saturação", min: 0, max: 2, step: 0.01 },
              { key: "fadeInSeconds", label: "Entrada suave (s)", min: 0, max: 2, step: 0.1 },
              { key: "fadeOutSeconds", label: "Saída suave (s)", min: 0, max: 2, step: 0.1 }] as const).map(control => <label key={control.key}>{control.label} · {effects[control.key]}
                <input type="range" min={control.min} max={control.max} step={control.step} value={effects[control.key]} onChange={event => setEffects({ ...effects, [control.key]: Number(event.target.value) })} />
              </label>)}
            <label><input type="checkbox" checked={effects.vignette} onChange={event => setEffects({ ...effects, vignette: event.target.checked })} /> Vinheta</label>
          </fieldset>

          <div className="clip-caption-editor">
            <CaptionPresetPicker
              compact
              value={captions}
              onSelect={(selection, presetStyle) => {
                setCaptions(selection);
                if (presetStyle) setStyle(presetStyle);
              }}
            />
          </div>

          {captions.enabled ? (
            <div className="style-grid" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px", margin: "10px 0" }}>
              <label style={{ fontSize: "10px", color: "var(--muted)" }}>
                Fonte
                <select value={style.fontFamily} onChange={(event) => setStyle({ ...style, fontFamily: event.target.value })} style={{ width: "100%", padding: "6px", borderRadius: "6px", border: "1px solid var(--line)", background: "var(--panel-soft)", color: "var(--text)" }}>
                  <option value="Montserrat Black">Montserrat Black</option>
                  <option value="Montserrat">Montserrat</option>
                  <option>Roboto</option>
                </select>
              </label>
              <label style={{ fontSize: "10px", color: "var(--muted)" }}>
                Posição
                <select value={style.position} onChange={(event) => setStyle({ ...style, position: event.target.value as SubtitleStyle["position"] })} style={{ width: "100%", padding: "6px", borderRadius: "6px", border: "1px solid var(--line)", background: "var(--panel-soft)", color: "var(--text)" }}>
                  <option value="TOP">Topo</option>
                  <option value="CENTER">Centro</option>
                  <option value="BOTTOM">Base</option>
                </select>
              </label>
              <label className="caption-size-control">
                <span className="caption-size-heading">
                  <span>Tamanho da legenda</span>
                  <strong>{style.fontSize} px</strong>
                </span>
                <span className="caption-size-fields">
                  <input
                    aria-label="Tamanho da legenda"
                    type="range"
                    min={24}
                    max={96}
                    step={2}
                    value={style.fontSize}
                    onChange={(event) => setStyle((current) => ({ ...current, fontSize: Number(event.target.value) }))}
                  />
                  <input
                    aria-label="Tamanho da legenda em pixels"
                    type="number"
                    min={24}
                    max={96}
                    step={1}
                    value={style.fontSize}
                    onChange={(event) => {
                      const nextSize = Number(event.target.value);

                      if (Number.isFinite(nextSize)) {
                        setStyle((current) => ({
                          ...current,
                          fontSize: Math.min(96, Math.max(24, Math.round(nextSize))),
                        }));
                      }
                    }}
                  />
                </span>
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
          ) : null}

          <div className="clip-music-editor">
            <div className="clip-music-heading">
              <strong>Música de fundo</strong>
              <small>Escolha uma faixa, defina o trecho e ajuste a mixagem.</small>
            </div>
            <MusicPicker
              compact
              value={backgroundMusic}
              onChange={setBackgroundMusic}
              stopPreviewSignal={musicPreviewStopSignal}
            />
          </div>

          {!validRange ? <p className="field-error" style={{ color: "var(--danger)", fontSize: "10px" }}>O trecho precisa ter entre 5 e 180 segundos.</p> : null}
          {message ? <p role="status" aria-live="polite">{message}</p> : null}
          <button className="button button-primary button-full" type="button" disabled={!validRange || Boolean(busy)} onClick={() => void exportClip()} style={{ marginTop: "10px" }}>
            {busy === "export" ? <LoaderCircle className="spin" size={14} /> : <Sparkles size={14} />}
            Salvar e renderizar
          </button>
        </div>
        </ClipStudio>
      ) : null}
    </article>
  );
}
