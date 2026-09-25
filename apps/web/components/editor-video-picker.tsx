"use client";

import { useEffect, useRef, useState } from "react";
import type { ApiClient } from "@/lib/api";
import type { Clip, Project } from "@/lib/types";
import { ClipCard } from "./clip-card";
import { ArrowLeft, Film, Pencil, Scissors } from "lucide-react";

function remoteThumbnail(sourceUrl?: string | null): string | undefined {
  if (!sourceUrl) return undefined;
  try {
    const url = new URL(sourceUrl);
    const host = url.hostname.replace(/^www\./, "").toLowerCase();
    const parts = url.pathname.split("/").filter(Boolean);
    const youtubeId = host === "youtu.be"
      ? parts[0]
      : host === "youtube.com" || host.endsWith(".youtube.com")
        ? url.searchParams.get("v") ?? (["shorts", "embed", "live"].includes(parts[0] ?? "") ? parts[1] : undefined)
        : undefined;
    if (youtubeId && /^[a-zA-Z0-9_-]{6,}$/.test(youtubeId)) {
      return `https://i.ytimg.com/vi/${encodeURIComponent(youtubeId)}/hqdefault.jpg`;
    }
    if (host === "drive.google.com") {
      const fileIndex = parts.indexOf("d");
      const driveId = fileIndex >= 0 ? parts[fileIndex + 1] : url.searchParams.get("id") ?? undefined;
      if (driveId) return `https://drive.google.com/thumbnail?id=${encodeURIComponent(driveId)}&sz=w1200`;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function PickerPreview({ api, project, clip }: { api: ApiClient; project?: Project; clip?: Clip }) {
  const container = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState<string>();
  const [image, setImage] = useState<string>();
  useEffect(() => {
    let active = true;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      const load = async () => {
        if (clip) return { video: await api.getSourceUrl(clip.videoId) };
        if (!project) return undefined;
        const detail = await api.getProject(project.id);
        const video = detail.videos[0];
        if (!video) return undefined;
        const thumbnail = remoteThumbnail(video.sourceUrl);
        return thumbnail ? { image: thumbnail } : { video: await api.getSourceUrl(video.id) };
      };
      void load().then(value => {
        if (!active || !value) return;
        if ("image" in value) setImage(value.image);
        else setUrl(value.video);
      }).catch(() => {});
    });
    if (container.current) observer.observe(container.current);
    return () => { active = false; observer.disconnect(); };
  }, [api, clip, project]);
  return <div ref={container} className="picker-video-preview">
    <Film size={30} aria-hidden="true" />
    {image ? <span className="picker-thumbnail-image" role="img" aria-label="Miniatura do vídeo" style={{ backgroundImage: `url("${image}")` }} /> : null}
    {url ? <video src={url} muted playsInline preload="metadata" aria-label="Miniatura do vídeo"
      onLoadedMetadata={event => {
        const preferred = clip ? clip.startMs / 1000 + Math.min(1, (clip.endMs - clip.startMs) / 4000) : 1;
        event.currentTarget.currentTime = Math.min(preferred, Math.max(0, event.currentTarget.duration - 0.1));
      }} /> : null}
    {clip ? <span className="picker-duration">{((clip.endMs - clip.startMs) / 1000).toFixed(0)} s</span> : null}
  </div>;
}

export function EditorVideoPicker({ api, onClose }: { api: ApiClient; onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectsLoadedAt, setProjectsLoadedAt] = useState<number | null>(null);
  const [projectId, setProjectId] = useState("");
  const [clips, setClips] = useState<Clip[]>([]);
  const [selected, setSelected] = useState<Clip>();
  const [duration, setDuration] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!selected) dialog.current?.showModal();
  }, [selected]);
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const items: Project[] = [];
        let cursor: string | undefined;
        do {
          const page = await api.listProjects({ ...(cursor ? { cursor } : {}) });
          if (!active) return;
          items.push(...page.items);
          cursor = page.nextCursor ?? undefined;
        } while (cursor);
        setProjects(items);
        setProjectsLoadedAt(Date.now());
      } catch { if (active) setError("Não foi possível carregar os projetos. Reabra o seletor para tentar novamente."); }
      finally { if (active) setLoading(false); }
    }
    void load();
    return () => { active = false; };
  }, [api]);
  useEffect(() => {
    if (!projectId) return;
    let active = true;
    async function load() {
      try {
        const items: Clip[] = [];
        let cursor: string | undefined;
        do {
          const page = await api.listClips(projectId, { ...(cursor ? { cursor } : {}) });
          if (!active) return;
          items.push(...page.items);
          cursor = page.nextCursor ?? undefined;
        } while (cursor);
        setClips(items);
      } catch { if (active) setError("Não foi possível carregar os clipes deste projeto."); }
      finally { if (active) setLoading(false); }
    }
    void load();
    return () => { active = false; };
  }, [api, projectId, version]);
  async function choose(clip: Clip) {
    setLoading(true);
    setError("");
    try {
      const detail = await api.getProject(clip.projectId);
      setDuration(detail.videos.find(video => video.id === clip.videoId)?.durationMs ?? clip.endMs);
      dialog.current?.close();
      setSelected(clip);
    } catch { setError("Não foi possível abrir o vídeo. Tente novamente."); }
    finally { setLoading(false); }
  }
  if (selected) return <div className="editor-selected-clip"><ClipCard key={selected.id} clip={selected} durationMs={duration} api={api} editing
    onEditingChange={() => { setSelected(undefined); setLoading(true); setVersion(value => value + 1); }}
    onUpdated={async () => { setVersion(value => value + 1); }} /></div>;
  return <dialog ref={dialog} className="clip-studio video-picker-dialog" onCancel={event => { event.preventDefault(); onClose(); }} aria-labelledby="video-picker-title">
    <header className="studio-header"><div><small>EDITOR DE VÍDEO</small><h2 id="video-picker-title">Escolha o vídeo para editar</h2></div><button className="button button-ghost" onClick={onClose}>Fechar</button></header>
    <div className="picker-toolbar">{projectId ? <button type="button" className="button button-ghost" disabled={loading} onClick={() => { setProjectId(""); setClips([]); setError(""); }}><ArrowLeft size={16} /> Todos os vídeos</button> : null}
      <p>{projectId ? `${projects.find(project => project.id === projectId)?.name ?? "Projeto"} · Escolha um clipe para editar` : "Escolha um vídeo para ver os clipes disponíveis."}</p>
    </div>
    {error ? <p role="alert">{error}</p> : null}
    {loading ? <p role="status">Carregando vídeos…</p> : !projects.length ? <p>Gere seu primeiro vídeo para usar o editor.</p> : projectId && !clips.length ? <p>Este projeto ainda não tem clipes.</p> : null}
    <div className={`picker-video-grid ${projectId ? "picker-clip-grid" : "picker-project-grid"}`}>{!projectId ? projects.map(project => {
      const days = project.expiresAt && projectsLoadedAt !== null ? Math.max(0, Math.ceil((Date.parse(project.expiresAt) - projectsLoadedAt) / 86400000)) : null;
      return <button key={project.id} type="button" className="picker-video-card" disabled={loading} onClick={() => { setProjectId(project.id); setClips([]); setError(""); setLoading(true); }}>
        <PickerPreview api={api} project={project} />
        <span className="picker-card-actions"><Scissors size={15} /><Pencil size={15} /><span>Escolher clipe</span></span>
        <strong>{project.name}</strong><small>{project.counts?.clips ?? 0} clipes{project.createdAt ? ` · ${new Date(project.createdAt).toLocaleDateString("pt-BR", { day: "numeric", month: "short" })}` : ""}{days !== null && Number.isFinite(days) ? <em> · {days > 0 ? `Expira em ${days} dias` : "Expira hoje"}</em> : null}</small>
      </button>;
    }) : clips.map(clip => <button key={clip.id} type="button" className="picker-video-card" disabled={loading || clip.status === "QUEUED" || clip.status === "RENDERING"} onClick={() => void choose(clip)}>
      <PickerPreview api={api} clip={clip} />
      <span className="picker-card-actions"><Scissors size={15} /><Pencil size={15} /><span>Editar vídeo</span></span>
      <strong>{clip.title}</strong><small>{((clip.endMs - clip.startMs) / 1000).toFixed(1)} segundos{clip.status === "RENDERING" || clip.status === "QUEUED" ? " · Renderizando" : ""}</small>
    </button>)}</div>
  </dialog>;
}
