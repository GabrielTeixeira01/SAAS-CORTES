"use client";

import { Pause, Play, Volume2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { formatDuration } from "@/lib/format";
import type { Clip } from "@/lib/types";

type Props = {
  sourceUrl?: string;
  clips: Clip[];
  durationMs?: number;
  onDuration(durationMs: number): void;
  getClipPreviewUrl(clipId: string): Promise<string>;
};

const segmentColors = [
  { borderColor: "var(--accent)", backgroundColor: "rgba(240, 215, 122, 0.18)" },
  { borderColor: "var(--cyan)", backgroundColor: "rgba(215, 189, 99, 0.16)" },
  { borderColor: "var(--emerald)", backgroundColor: "rgba(229, 204, 118, 0.15)" },
  { borderColor: "#bca653", backgroundColor: "rgba(188, 166, 83, 0.16)" },
  { borderColor: "var(--muted-strong)", backgroundColor: "rgba(199, 201, 207, 0.12)" },
];

export function VideoTimeline({ sourceUrl, clips, durationMs = 0, onDuration, getClipPreviewUrl }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const stopAtRef = useRef<number | null>(null);
  const previewRequestRef = useRef(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentMs, setCurrentMs] = useState(0);
  const [selectedClip, setSelectedClip] = useState<Clip | null>(null);
  const [clipPreviewUrl, setClipPreviewUrl] = useState<string>();
  const [loadingClipId, setLoadingClipId] = useState<string>();
  const [playbackError, setPlaybackError] = useState<string>();
  const playbackUrl = clipPreviewUrl ?? sourceUrl;
  const inferredDuration = Math.max(durationMs, ...clips.map((clip) => clip.endMs), 1);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const onTime = () => {
      const time = (selectedClip?.startMs ?? 0) + video.currentTime * 1000;
      setCurrentMs(time);
      if (!selectedClip && stopAtRef.current !== null && time >= stopAtRef.current) {
        video.pause();
        stopAtRef.current = null;
      }
    };
    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);
    video.addEventListener("timeupdate", onTime);
    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onPause);
    return () => {
      video.removeEventListener("timeupdate", onTime);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("pause", onPause);
    };
  }, [playbackUrl, selectedClip]);

  async function playClip(clip: Clip) {
    const video = videoRef.current;
    const request = ++previewRequestRef.current;
    setPlaybackError(undefined);
    if (selectedClip?.id === clip.id && clipPreviewUrl && video) {
      video.currentTime = 0;
      void video.play().catch(() => setPlaybackError("Toque em reproduzir para iniciar a prévia."));
      return;
    }
    setLoadingClipId(clip.id);
    try {
      const url = await getClipPreviewUrl(clip.id);
      if (request !== previewRequestRef.current) return;
      stopAtRef.current = null;
      setSelectedClip(clip);
      setClipPreviewUrl(url);
      setCurrentMs(clip.startMs);
    } catch {
      if (request === previewRequestRef.current) {
        setPlaybackError("Não foi possível abrir este destaque. Tente novamente.");
      }
    } finally {
      if (request === previewRequestRef.current) setLoadingClipId(undefined);
    }
  }

  function seek(event: React.MouseEvent<HTMLDivElement>) {
    const video = videoRef.current;
    if (!video) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const targetMs = ratio * inferredDuration;
    if (selectedClip) {
      if (targetMs < selectedClip.startMs || targetMs > selectedClip.endMs) return;
      video.currentTime = (targetMs - selectedClip.startMs) / 1000;
    } else {
      video.currentTime = targetMs / 1000;
    }
  }

  return (
    <section className="timeline-card-recorte">
      <div className="section-head">
        <div>
          <div className="section-title" style={{ fontSize: "16px", fontWeight: 700 }}>
            Linha do tempo de destaques
          </div>
          <div className="section-sub" style={{ fontSize: "12px", color: "var(--muted)" }}>
            A IA varreu o áudio original e marcou os picos de energia que viraram clipes
          </div>
        </div>
        <div className="legend" style={{ display: "flex", gap: "16px", fontSize: "12px", fontFamily: "monospace" }}>
          <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <i style={{ width: 8, height: 8, borderRadius: "50%", background: "var(--accent)", display: "inline-block" }} />
            Alto potencial
          </span>
          <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <i style={{ width: 8, height: 8, borderRadius: "50%", background: "var(--cyan)", display: "inline-block" }} />
            Potencial moderado
          </span>
        </div>
      </div>

      <div className="source-player-shell" style={{ marginBottom: "20px" }}>
        {playbackUrl ? (
          <video
            ref={videoRef}
            src={playbackUrl}
            controls
            preload="metadata"
            playsInline
            onLoadedMetadata={(event) => {
              setPlaybackError(undefined);
              if (selectedClip) {
                event.currentTarget.currentTime = 0;
                void event.currentTarget.play().catch(() =>
                  setPlaybackError("Toque em reproduzir para iniciar a prévia."),
                );
              } else {
                onDuration(event.currentTarget.duration * 1000);
              }
            }}
            onError={() => setPlaybackError("O vídeo não pôde ser reproduzido. Clique em um destaque para abrir o clipe pronto.")}
          />
        ) : (
          <div className="player-placeholder">
            <Volume2 size={28} />
            <span>{loadingClipId ? "Abrindo destaque…" : "Clique em um destaque para visualizar o clipe."}</span>
          </div>
        )}
        <div className="player-gradient" />
        <button
          className="round-player-button"
          type="button"
          disabled={!playbackUrl}
          onClick={() => {
            const video = videoRef.current;
            if (!video) return;
            if (video.paused) void video.play();
            else video.pause();
          }}
          aria-label={isPlaying ? "Pausar vídeo" : "Reproduzir vídeo"}
        >
          {isPlaying ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
        </button>
        {playbackError ? <p className="timeline-playback-error" role="alert">{playbackError}</p> : null}
      </div>

      <div className="timeline-wrap" style={{ minHeight: "180px", position: "relative" }}>
        {/* Peak Markers for each clip */}
        {clips.map((clip) => {
          const midMs = (clip.startMs + clip.endMs) / 2;
          const posPct = (midMs / inferredDuration) * 100;
          const tier = clip.score >= 80 ? "high" : "mid";
          return (
            <div
              key={clip.id}
              className="peak-marker"
              data-tier={tier}
              style={{ left: `${posPct}%` }}
              onClick={() => void playClip(clip)}
              title={`${clip.title} — ${clip.score}/100`}
            >
              <div className="peak-score">{clip.score}</div>
              <div className="peak-dot" />
              <div className="peak-line" />
            </div>
          );
        })}

        <div className="timeline-ruler" style={{ display: "flex", justifyContent: "space-between", fontSize: "11px", color: "var(--muted)", fontFamily: "monospace", marginBottom: "8px" }}>
          {[0, 0.25, 0.5, 0.75, 1].map((point) => (
            <span key={point}>{formatDuration(point * inferredDuration)}</span>
          ))}
        </div>

        <div className="timeline-track" onClick={seek} role="presentation" style={{ position: "relative", height: "76px", background: "rgba(255,255,255,0.03)", borderRadius: "10px", border: "1px solid var(--line)" }}>
          <div className="waveform" aria-hidden="true" style={{ position: "absolute", inset: "8px", display: "flex", alignItems: "flex-end", gap: "2px" }}>
            {Array.from({ length: 90 }, (_, index) => {
              const barPct = (index / 90) * 100;
              const matchingClip = clips.find((c) => {
                const startPct = (c.startMs / inferredDuration) * 100;
                const endPct = (c.endMs / inferredDuration) * 100;
                return barPct >= startPct && barPct <= endPct;
              });
              const isHot = matchingClip && matchingClip.score >= 80;
              const isWarm = matchingClip && matchingClip.score < 80;
              const h = matchingClip ? 40 + ((index * 19) % 32) : 14 + ((index * 13) % 22);
              const bg = isHot ? "linear-gradient(to top, var(--accent), rgba(240,215,122,0.28))" : isWarm ? "linear-gradient(to top, var(--cyan), rgba(215,189,99,0.26))" : "var(--line-light)";
              return <i key={index} style={{ flex: 1, borderRadius: "2px 2px 0 0", minWidth: "2px", height: `${h}px`, background: bg }} />;
            })}
          </div>

          {clips.map((clip, index) => (
            <button
              type="button"
              className="timeline-segment"
              key={clip.id}
              style={{
                position: "absolute",
                top: "6px",
                bottom: "6px",
                left: `${(clip.startMs / inferredDuration) * 100}%`,
                width: `${Math.max(1.5, ((clip.endMs - clip.startMs) / inferredDuration) * 100)}%`,
                ...segmentColors[index % segmentColors.length],
                borderRadius: "6px",
                border: "1px solid",
                cursor: "pointer",
                overflow: "hidden",
              }}
              title={`${clip.title} · ${formatDuration(clip.startMs)}–${formatDuration(clip.endMs)}`}
              onClick={(event) => {
                event.stopPropagation();
                void playClip(clip);
              }}
            >
              <span style={{ fontSize: "9px", fontWeight: 800, color: "#111216", padding: "2px 4px" }}>#{index + 1}</span>
            </button>
          ))}

          <span className="timeline-playhead" style={{ position: "absolute", top: 0, bottom: 0, width: "2px", background: "var(--accent)", left: `${(currentMs / inferredDuration) * 100}%` }} />
        </div>

        <div className="timeline-legend" style={{ display: "flex", justifyContent: "space-between", fontSize: "11px", color: "var(--muted)", marginTop: "8px" }}>
          <span>{clips.length} momentos de alta energia marcados pela IA</span>
          <span>{loadingClipId ? "Abrindo destaque…" : "Clique em qualquer pico ou segmento para reproduzir"}</span>
        </div>
      </div>
    </section>
  );
}
