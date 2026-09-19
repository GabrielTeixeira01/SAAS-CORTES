"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ApiClient } from "@/lib/api";
import type { CaptionSelection, CaptionWord, Clip, Reframe, SubtitleStyle, VideoEffects } from "@/lib/types";

const time = (ms: number) => `${Math.floor(ms / 60000)}:${(ms / 1000 % 60).toFixed(1).padStart(4, "0")}`;

export function ClipStudio({ api, clip, startMs, endMs, editableStartMs, editableEndMs, reframe, effects, busy,
  captions, subtitleStyle, onStart, onEnd, onClose, onSplit, children }: {
  api: ApiClient; clip: Clip; startMs: number; endMs: number; editableStartMs: number; editableEndMs: number;
  reframe: Reframe; effects: VideoEffects; busy: boolean;
  captions: CaptionSelection; subtitleStyle: SubtitleStyle;
  onStart(value: number): void; onEnd(value: number): void; onClose(): void; children: ReactNode;
  onSplit(position: number): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [frameWidth, setFrameWidth] = useState(240);
  const [source, setSource] = useState<string>();
  const [words, setWords] = useState<CaptionWord[]>([]);
  const [position, setPosition] = useState(startMs);
  const [error, setError] = useState<string>();
  const [speed, setSpeed] = useState(1);
  useEffect(() => {
    const observer = new ResizeObserver(entries => { if (entries[0]) setFrameWidth(entries[0].contentRect.width); });
    if (frame.current) observer.observe(frame.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { element?.close(); document.body.style.overflow = overflow; };
  }, []);
  useEffect(() => {
    let active = true;
    api.getSourceUrl(clip.videoId).then(url => { if (active) setSource(url); })
      .catch(() => { if (active) setError("Não foi possível abrir o vídeo original. Feche e reabra o editor para tentar novamente."); });
    api.getCaptionWords(clip.id).then(value => { if (active) setWords(value); })
      .catch(() => { if (active) setError("Transcrição indisponível. Os controles de corte continuam disponíveis."); });
    return () => { active = false; };
  }, [api, clip.id, clip.videoId]);
  function seek(ms: number) {
    const next = Math.min(editableEndMs, Math.max(editableStartMs, ms));
    if (video.current) video.current.currentTime = next / 1000;
    setPosition(next);
  }
  const selectedWords = words.filter(word => word.endMs > startMs && word.startMs < endMs);
  const activeWordIndex = selectedWords.findIndex(word => position >= word.startMs && position < word.endMs);
  const nearestWordIndex = activeWordIndex >= 0
    ? activeWordIndex
    : selectedWords.reduce((nearest, word, index) => word.startMs <= position ? index : nearest, -1);
  const captionStart = nearestWordIndex >= 0 ? Math.floor(nearestWordIndex / 6) * 6 : 0;
  const visibleCaptionWords = activeWordIndex < 0 || position < startMs || position >= endMs ? [] : selectedWords.slice(captionStart, captionStart + 6);
  const points = clip.cropTrack?.points ?? [];
  const localTime = (position - (clip.cropTrack?.startMs ?? clip.startMs)) / 1000;
  const nextIndex = points.findIndex(point => point.time > localTime);
  const previous = nextIndex < 0 ? points.at(-1) : points[Math.max(0, nextIndex - 1)];
  const next = nextIndex < 0 ? previous : points[nextIndex];
  const ratio = previous && next && next.time > previous.time ? Math.max(0, Math.min(1, (localTime - previous.time) / (next.time - previous.time))) : 0;
  const autoX = previous && next ? previous.x + (next.x - previous.x) * ratio : 0.5;
  const autoY = previous && next ? previous.y + (next.y - previous.y) * ratio : 0.5;
  const x = reframe.mode === "MANUAL" ? reframe.x : reframe.mode === "AUTO" ? autoX : 0.5;
  const y = reframe.mode === "MANUAL" ? reframe.y : reframe.mode === "AUTO" ? autoY : 0.5;
  const zoom = reframe.mode === "MANUAL" || (reframe.mode === "AUTO" && points.length > 0) ? 1.1 : 1;
  const fontScale = frameWidth / (clip.output?.width ?? 1080);
  return (
    <dialog ref={dialog} className="clip-studio" aria-labelledby={`studio-${clip.id}`}
      onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
      <header className="studio-header">
        <div><small>CLIPFORGE / EDITOR</small><h2 id={`studio-${clip.id}`}>{clip.title}</h2></div>
        <button type="button" className="button button-ghost" disabled={busy} onClick={onClose}>Fechar editor</button>
      </header>
      <div className="studio-layout">
        <section className="studio-preview" aria-label="Prévia e linha do tempo">
          <div className="studio-screen">
            <div ref={frame} className="studio-video-frame" style={{ aspectRatio: `${clip.output?.width ?? 1080}/${clip.output?.height ?? 1920}` }}>
            {source ? <video ref={video} src={source} controls playsInline preload="metadata"
              aria-label="Prévia do vídeo original"
              style={{ width: `${zoom * 100}%`, height: `${zoom * 100}%`, maxWidth: "none", position: "absolute", left: `${-(zoom - 1) * x * 100}%`, top: `${-(zoom - 1) * y * 100}%`,
                objectFit: "cover", objectPosition: `${x * 100}% ${y * 100}%`,
                filter: `brightness(${1 + effects.brightness}) contrast(${effects.contrast}) saturate(${effects.saturation})` }}
              onLoadedMetadata={() => seek(startMs)}
              onSeeking={event => {
                const ms = event.currentTarget.currentTime * 1000;
                if (ms < editableStartMs || ms > editableEndMs) seek(ms);
              }}
              onTimeUpdate={event => {
                const ms = event.currentTarget.currentTime * 1000;
                if (ms < editableStartMs || ms > editableEndMs) {
                  seek(ms);
                  event.currentTarget.pause();
                  return;
                }
                setPosition(ms);
                if (!event.currentTarget.paused && ms >= endMs) event.currentTarget.pause();
              }}
              onPlay={event => { if (event.currentTarget.currentTime * 1000 < startMs || event.currentTarget.currentTime * 1000 >= endMs) seek(startMs); }}
              onError={() => setError("Não foi possível reproduzir a origem. Reabra o editor para renovar o acesso.")} /> : <p>Carregando vídeo original…</p>}
            {captions.enabled && visibleCaptionWords.length > 0 ? (
              <div className={`studio-caption-overlay studio-caption-${subtitleStyle.position.toLowerCase()}`}
                aria-live="off"
                style={{
                  fontFamily: `${subtitleStyle.fontFamily}, Arial, sans-serif`,
                  fontSize: `${subtitleStyle.fontSize * fontScale}px`,
                  color: subtitleStyle.primaryColor,
                  WebkitTextStroke: `${subtitleStyle.outlineWidth * fontScale}px ${subtitleStyle.outlineColor}`,
                  paintOrder: "stroke fill",
                }}>
                {visibleCaptionWords.map((word, index) => {
                  const absoluteIndex = captionStart + index;
                  return <span key={`${word.startMs}-${index}`}
                    className={absoluteIndex === activeWordIndex ? "active" : ""}
                    style={absoluteIndex === activeWordIndex ? { color: subtitleStyle.highlightColor } : undefined}>
                    {word.text}{" "}
                  </span>;
                })}
              </div>
            ) : null}
            </div>
          </div>
          <p className="studio-note">Prévia com legendas e enquadramento. Música e filtros completos são aplicados ao renderizar.{reframe.mode === "AUTO" && !points.length ? " Renderize para calcular o acompanhamento de rosto deste clipe e carregar sua prévia." : ""}</p>
          <div className="studio-transport">
            <button type="button" onClick={() => { if (video.current?.paused) void video.current.play(); else video.current?.pause(); }}>Reproduzir / pausar</button>
            <button type="button" onClick={() => seek(position - 1000)}>−1 s</button>
            <button type="button" onClick={() => seek(startMs)}>Ir ao início</button>
            <output>{time(position - editableStartMs)} / {time(editableEndMs - editableStartMs)}</output>
            <button type="button" onClick={() => seek(position + 1000)}>+1 s</button>
            <label>Prévia <select value={speed} onChange={event => { const next = Number(event.target.value); setSpeed(next); if (video.current) video.current.playbackRate = next; }}>
              {[0.5, 1, 1.5, 2].map(value => <option key={value} value={value}>{value}×</option>)}
            </select></label>
          </div>
          <div className="studio-timeline">
            <div className="studio-selection" style={{ left: "0%", width: "100%" }} />
            <input aria-label="Navegar na linha do tempo" type="range" min={editableStartMs} max={editableEndMs} step={100} value={position} onChange={event => seek(Number(event.target.value))} />
          </div>
          <div className="studio-transport">
            <button type="button" disabled={busy || position > endMs - 5000 || endMs - position > 180000} onClick={() => onStart(Math.round(position))}>Marcar início aqui</button>
            <span>{time(startMs)} → {time(endMs)} · {((endMs - startMs) / 1000).toFixed(1)} s</span>
            <button type="button" disabled={busy || position < startMs + 5000 || position - startMs > 180000} onClick={() => onEnd(Math.round(position))}>Marcar fim aqui</button>
            <button type="button" disabled={busy || position - startMs < 5000 || endMs - position < 5000} onClick={() => onSplit(Math.round(position))}>Dividir e renderizar</button>
          </div>
          {error ? <p role="alert">{error}</p> : null}
          <details className="studio-transcript" open><summary>Transcrição do trecho · clique para navegar</summary>
            {selectedWords.length ? selectedWords.map((word, index) => <button key={index} type="button" className={position >= word.startMs && position < word.endMs ? "active" : ""} onClick={() => seek(word.startMs)}>{word.text}</button>) : <p>Nenhuma palavra disponível neste trecho.</p>}
          </details>
        </section>
        <aside className="studio-controls"><fieldset disabled={busy}>{children}</fieldset></aside>
      </div>
    </dialog>
  );
}
