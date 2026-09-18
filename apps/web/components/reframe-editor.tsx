"use client";

import { useEffect, useRef, useState } from "react";
import type { ApiClient } from "@/lib/api";
import type { Reframe } from "@/lib/types";

export function ReframeEditor({ api, videoId, startMs, endMs, width, height, value, onChange, hidePreview = false }: {
  api: ApiClient; videoId: string; startMs: number; endMs: number; width: number; height: number;
  value: Reframe; onChange(value: Reframe): void;
  hidePreview?: boolean;
}) {
  const [source, setSource] = useState<string>();
  const [error, setError] = useState<string>();
  const preview = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (hidePreview) return;
    let active = true;
    api.getSourceUrl(videoId).then((url) => { if (active) setSource(url); })
      .catch(() => { if (active) setError("Não foi possível carregar a prévia da origem."); });
    return () => { active = false; };
  }, [api, videoId, hidePreview]);
  useEffect(() => {
    if (preview.current?.readyState && Number.isFinite(startMs)) preview.current.currentTime = Math.max(0, startMs / 1000);
  }, [startMs]);
  const manual = value.mode === "MANUAL";
  return (
    <fieldset style={{ border: "1px solid var(--line)", borderRadius: 8, padding: 12, margin: "12px 0" }}>
      <legend>Enquadramento</legend>
      <label>
        Modo
        <select aria-label="Modo de enquadramento" value={value.mode}
          onChange={(event) => onChange({ ...value, mode: event.target.value as Reframe["mode"] })}>
          <option value="CENTER">Centralizado</option>
          <option value="MANUAL">Ajustar posição</option>
          <option value="AUTO">Acompanhar rosto</option>
        </select>
      </label>
      {manual ? (["x", "y"] as const).map((axis) => (
        <label key={axis} style={{ display: "block", marginTop: 8 }}>
          {axis === "x" ? "Posição horizontal" : "Posição vertical"} · {Math.round(value[axis] * 100)}%
          <input type="range" min="0" max="1" step="0.01" value={value[axis]}
            aria-label={axis === "x" ? "Posição horizontal" : "Posição vertical"}
            style={{ display: "block", width: "100%" }}
            onChange={(event) => onChange({ ...value, [axis]: Number(event.target.value) })} />
        </label>
      )) : null}
      {value.mode === "AUTO" ? <p>O acompanhamento será aplicado na exportação. Com vários rostos, o sistema prioriza um rosto; você pode usar o ajuste manual.</p> : null}
      {!hidePreview && source && value.mode !== "AUTO" ? (
        <div style={{ width: "100%", maxWidth: Math.min(240, 360 * width / height), aspectRatio: `${width}/${height}`, overflow: "hidden", background: "#000", margin: "12px auto" }}>
          <video ref={preview} src={source} controls muted playsInline preload="metadata" aria-label="Prévia do enquadramento sem legendas"
            style={{ width: "100%", height: "100%", objectFit: "cover", objectPosition: `${(manual ? value.x : 0.5) * 100}% ${(manual ? value.y : 0.5) * 100}%` }}
            onLoadedMetadata={(event) => { event.currentTarget.currentTime = Math.max(0, startMs / 1000); }}
            onTimeUpdate={(event) => {
              if (event.currentTarget.currentTime >= endMs / 1000) { event.currentTarget.pause(); event.currentTarget.currentTime = Math.max(0, startMs / 1000); }
            }}
            onError={() => setError("A prévia expirou ou não pôde ser reproduzida. Reabra o editor.")} />
        </div>
      ) : null}
      {error ? <p role="status">{error}</p> : null}
    </fieldset>
  );
}
