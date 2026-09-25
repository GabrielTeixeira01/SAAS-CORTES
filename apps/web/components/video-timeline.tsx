"use client";

import { LoaderCircle, Play, X } from "lucide-react";
import Image from "next/image";
import { useRef, useState } from "react";

import { formatDuration } from "@/lib/format";
import type { Clip } from "@/lib/types";

type Props = {
  clips: Clip[];
  thumbnailUrl?: string;
  getClipPreviewUrl(clipId: string): Promise<string>;
};

export function VideoTimeline({ clips, thumbnailUrl, getClipPreviewUrl }: Props) {
  const previewRequestRef = useRef(0);
  const [selectedClip, setSelectedClip] = useState<Clip | null>(null);
  const [clipPreviewUrl, setClipPreviewUrl] = useState<string>();
  const [loadingClipId, setLoadingClipId] = useState<string>();
  const [playbackError, setPlaybackError] = useState<string>();

  async function openClip(clip: Clip) {
    const request = ++previewRequestRef.current;
    setPlaybackError(undefined);
    setLoadingClipId(clip.id);

    try {
      const url = await getClipPreviewUrl(clip.id);
      if (request !== previewRequestRef.current) return;
      setSelectedClip(clip);
      setClipPreviewUrl(url);
    } catch {
      if (request === previewRequestRef.current) {
        setPlaybackError("Não foi possível abrir este destaque. Tente novamente.");
      }
    } finally {
      if (request === previewRequestRef.current) setLoadingClipId(undefined);
    }
  }

  function closePreview() {
    previewRequestRef.current += 1;
    setSelectedClip(null);
    setClipPreviewUrl(undefined);
    setLoadingClipId(undefined);
    setPlaybackError(undefined);
  }

  return (
    <section className="timeline-card-recorte timeline-gallery-card">
      <div className="section-head timeline-gallery-head">
        <div>
          <div className="section-title timeline-gallery-title">
            Linha do tempo de destaques
          </div>
          <div className="section-sub timeline-gallery-subtitle">
            Veja as thumbnails e toque em um momento para assistir somente ao clipe
          </div>
        </div>
        <span className="timeline-gallery-count">
          {clips.length} {clips.length === 1 ? "momento" : "momentos"}
        </span>
      </div>

      {selectedClip && clipPreviewUrl ? (
        <div className="timeline-clip-preview">
          <div className="timeline-clip-preview-head">
            <div>
              <strong>{selectedClip.title}</strong>
              <span>
                {formatDuration(selectedClip.startMs)}–{formatDuration(selectedClip.endMs)}
              </span>
            </div>
            <button
              type="button"
              className="timeline-preview-close"
              onClick={closePreview}
              aria-label="Fechar prévia"
            >
              <X size={18} />
            </button>
          </div>
          <video
            key={clipPreviewUrl}
            src={clipPreviewUrl}
            controls
            autoPlay
            preload="metadata"
            playsInline
            onError={() =>
              setPlaybackError("O clipe não pôde ser reproduzido. Tente abrir novamente.")
            }
          />
        </div>
      ) : null}

      {playbackError ? (
        <p className="timeline-gallery-error" role="alert">
          {playbackError}
        </p>
      ) : null}

      <div className="timeline-thumbnail-strip" aria-label="Destaques encontrados pela IA">
        {clips.map((clip, index) => {
          const isLoading = loadingClipId === clip.id;
          const isSelected = selectedClip?.id === clip.id;

          return (
            <button
              type="button"
              className="timeline-thumbnail-card"
              data-selected={isSelected || undefined}
              key={clip.id}
              onClick={() => void openClip(clip)}
              aria-label={`Reproduzir ${clip.title}`}
              aria-busy={isLoading}
            >
              <span className="timeline-thumbnail-media">
                {thumbnailUrl ? (
                  <Image
                    src={thumbnailUrl}
                    alt=""
                    fill
                    unoptimized
                    sizes="(max-width: 640px) 42vw, 180px"
                  />
                ) : (
                  <span className="timeline-thumbnail-fallback" aria-hidden="true">
                    #{index + 1}
                  </span>
                )}
                <span className="timeline-thumbnail-shade" />
                <span className="timeline-thumbnail-play" aria-hidden="true">
                  {isLoading ? (
                    <LoaderCircle className="spin" size={20} />
                  ) : (
                    <Play size={19} fill="currentColor" />
                  )}
                </span>
                <span className="timeline-thumbnail-number">#{index + 1}</span>
                <span className="timeline-thumbnail-duration">
                  {formatDuration(clip.endMs - clip.startMs)}
                </span>
              </span>
              <span className="timeline-thumbnail-copy">
                <strong>{clip.title}</strong>
                <span>
                  {formatDuration(clip.startMs)} · Score {clip.score}
                </span>
              </span>
            </button>
          );
        })}

        {clips.length === 0 ? (
          <div className="timeline-thumbnail-empty">
            As thumbnails aparecerão aqui quando os destaques ficarem prontos.
          </div>
        ) : null}
      </div>
    </section>
  );
}
