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
};

const segmentColors = ["#b7ff4a", "#6fe7f2", "#ffca69", "#be9cff", "#ff7f9d"];

export function VideoTimeline({ sourceUrl, clips, durationMs = 0, onDuration }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const stopAtRef = useRef<number | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentMs, setCurrentMs] = useState(0);
  const inferredDuration = Math.max(durationMs, ...clips.map((clip) => clip.endMs), 1);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const onTime = () => {
      const time = video.currentTime * 1000;
      setCurrentMs(time);
      if (stopAtRef.current !== null && time >= stopAtRef.current) {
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
  }, [sourceUrl]);

  function playClip(clip: Clip) {
    const video = videoRef.current;
    if (!video) return;
    video.currentTime = clip.startMs / 1000;
    stopAtRef.current = clip.endMs;
    void video.play();
  }

  function seek(event: React.MouseEvent<HTMLDivElement>) {
    const video = videoRef.current;
    if (!video) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    video.currentTime = (ratio * inferredDuration) / 1000;
  }

  return (
    <section className="source-editor">
      <div className="section-heading section-heading-inline">
        <div>
          <span className="eyebrow">Vídeo original</span>
          <h2>Revise os cortes na timeline</h2>
        </div>
        <span className="muted-copy">{formatDuration(inferredDuration)}</span>
      </div>

      <div className="source-player-shell">
        {sourceUrl ? (
          <video
            ref={videoRef}
            src={sourceUrl}
            preload="metadata"
            playsInline
            onLoadedMetadata={(event) => onDuration(event.currentTarget.duration * 1000)}
          />
        ) : (
          <div className="player-placeholder">
            <Volume2 size={28} />
            <span>Gerando URL segura do vídeo…</span>
          </div>
        )}
        <div className="player-gradient" />
        <button
          className="round-player-button"
          type="button"
          disabled={!sourceUrl}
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
      </div>

      <div className="timeline-wrap">
        <div className="timeline-ruler">
          {[0, 0.25, 0.5, 0.75, 1].map((point) => (
            <span key={point}>{formatDuration(point * inferredDuration)}</span>
          ))}
        </div>
        <div className="timeline-track" onClick={seek} role="presentation">
          <div className="waveform" aria-hidden="true">
            {Array.from({ length: 86 }, (_, index) => (
              <i key={index} style={{ height: `${22 + ((index * 17) % 58)}%` }} />
            ))}
          </div>
          {clips.map((clip, index) => (
            <button
              type="button"
              className="timeline-segment"
              key={clip.id}
              style={{
                left: `${(clip.startMs / inferredDuration) * 100}%`,
                width: `${Math.max(1.5, ((clip.endMs - clip.startMs) / inferredDuration) * 100)}%`,
                borderColor: segmentColors[index % segmentColors.length],
                backgroundColor: `${segmentColors[index % segmentColors.length]}22`,
              }}
              title={`${clip.title} · ${formatDuration(clip.startMs)}–${formatDuration(clip.endMs)}`}
              onClick={(event) => {
                event.stopPropagation();
                playClip(clip);
              }}
            >
              <span>{index + 1}</span>
            </button>
          ))}
          <span className="timeline-playhead" style={{ left: `${(currentMs / inferredDuration) * 100}%` }} />
        </div>
        <div className="timeline-legend">
          <span>{clips.length} momentos encontrados</span>
          <span>Clique em um bloco para assistir ao trecho</span>
        </div>
      </div>
    </section>
  );
}
