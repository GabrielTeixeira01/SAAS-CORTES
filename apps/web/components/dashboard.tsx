"use client";

import {
  ArrowRight,
  Bot,
  CalendarDays,
  Clock,
  CloudUpload,
  Coins,
  Download,
  FileVideo2,
  Film,
  Folder,
  FolderOpen,
  Gauge,
  Globe,
  House,
  Link2,
  LoaderCircle,
  LockKeyhole,
  Plus,
  Scissors,
  Smartphone,
  Sliders,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ApiClient } from "@/lib/api";
import { formatBytes, isJobComplete, isJobFailed } from "@/lib/format";
import type { Clip, ProcessingJob, Project, Video } from "@/lib/types";
import { BillingPanel } from "./billing-panel";
import { ClipCard } from "./clip-card";
import { GenerationDemo } from "./generation-demo";
import { ProcessingStatus } from "./processing-status";
import { AccountControl, useSessionAuth } from "./providers";
import { VideoTimeline } from "./video-timeline";

type InputMode = "file" | "url";
type MainTab = "home" | "create" | "projects";

const aspectOptions = [
  { value: "9:16", label: "Vertical", hint: "Reels e Shorts" },
  { value: "1:1", label: "Quadrado", hint: "Feed social" },
  { value: "16:9", label: "Horizontal", hint: "YouTube" },
  { value: "4:5", label: "Retrato", hint: "Feed Instagram" },
] as const;

const acceptedTypes = ["video/mp4", "video/quicktime", "video/webm", "video/x-matroska"];
const maxBytes = 5 * 1024 * 1024 * 1024;
const activeSessionKey = "clipforge.active-processing-session.v1";

type ActiveSession = { projectId: string; videoId: string; jobId: string };

type SelectedVideoPreviewData = {
  kind: "image" | "video" | "placeholder";
  source?: string;
  title: string;
  meta: string;
};

function getRemoteVideoPreview(value: string): SelectedVideoPreviewData | undefined {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:") return undefined;

    const hostname = url.hostname.replace(/^www\./, "").toLowerCase();
    const pathParts = url.pathname.split("/").filter(Boolean);
    let youtubeId: string | undefined;

    if (hostname === "youtu.be") {
      youtubeId = pathParts[0];
    } else if (hostname === "youtube.com" || hostname.endsWith(".youtube.com")) {
      youtubeId = url.searchParams.get("v") ?? undefined;
      if (!youtubeId && ["shorts", "embed", "live"].includes(pathParts[0] ?? "")) {
        youtubeId = pathParts[1];
      }
    }

    if (youtubeId && /^[a-zA-Z0-9_-]{6,}$/.test(youtubeId)) {
      return {
        kind: "image",
        source: `https://i.ytimg.com/vi/${encodeURIComponent(youtubeId)}/hqdefault.jpg`,
        title: "Vídeo do YouTube",
        meta: hostname,
      };
    }

    if (hostname === "drive.google.com") {
      const fileIndex = pathParts.indexOf("d");
      const driveId = fileIndex >= 0 ? pathParts[fileIndex + 1] : url.searchParams.get("id") ?? undefined;
      if (driveId) {
        return {
          kind: "image",
          source: `https://drive.google.com/thumbnail?id=${encodeURIComponent(driveId)}&sz=w1200`,
          title: "Vídeo do Google Drive",
          meta: hostname,
        };
      }
    }

    if (/\.(mp4|webm|ogg|mov)$/i.test(url.pathname)) {
      return {
        kind: "video",
        source: url.toString(),
        title: decodeURIComponent(pathParts.at(-1) ?? "Vídeo selecionado"),
        meta: hostname,
      };
    }

    return {
      kind: "placeholder",
      title: "Vídeo selecionado",
      meta: `${hostname} · a imagem será carregada durante a importação`,
    };
  } catch {
    return undefined;
  }
}
function rememberSession(session: ActiveSession) {
  window.localStorage.setItem(activeSessionKey, JSON.stringify(session));
}

function forgetSession() {
  window.localStorage.removeItem(activeSessionKey);
}

function formatSecondsToTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  return [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60]
    .map((value) => String(value).padStart(2, "0"))
    .join(":");
}

function LoadingState({
  title,
  description,
  compact = false,
}: {
  title: string;
  description: string;
  compact?: boolean;
}) {
  return (
    <div className={`app-loading-state ${compact ? "app-loading-state-compact" : ""}`} role="status" aria-live="polite">
      <div className="app-loading-mark" aria-hidden="true">
        <span className="app-loading-ring app-loading-ring-outer" />
        <span className="app-loading-ring app-loading-ring-inner" />
        <span className="app-loading-logo" />
      </div>
      <div className="app-loading-copy">
        <strong>{title}</strong>
        <span>{description}</span>
      </div>
      <span className="app-loading-progress" aria-hidden="true"><i /></span>
    </div>
  );
}

export function Dashboard() {
  const auth = useSessionAuth();
  const api = useMemo(
    () => new ApiClient({ getToken: auth.getToken, ...(auth.devUserId ? { devUserId: auth.devUserId } : {}) }),
    [auth.devUserId, auth.getToken],
  );
  const fileInputRef = useRef<HTMLInputElement>(null);
  const urlInputRef = useRef<HTMLInputElement>(null);
  const restoredSessionRef = useRef(false);

  // Tab & Preset States
  const [activeTab, setActiveTab] = useState<MainTab>("home");
  const [mode, setMode] = useState<InputMode>("url");
  const [sourceUrlInput, setSourceUrlInput] = useState("");
  const [file, setFile] = useState<File>();
  const [filePreviewUrl, setFilePreviewUrl] = useState<string>();
  const [dragging, setDragging] = useState(false);
  const [generationOptionsOpen, setGenerationOptionsOpen] = useState(false);
  const [pendingMode, setPendingMode] = useState<InputMode>();

  // Preset controls for the ClipForge creation flow
  const [targetAspect, setTargetAspect] = useState("9:16");
  const [trimStartSeconds, setTrimStartSeconds] = useState(0);
  const [trimEndSeconds, setTrimEndSeconds] = useState(895);

  // Project & Job States
  const [project, setProject] = useState<Project>();
  const [video, setVideo] = useState<Video>();
  const [job, setJob] = useState<ProcessingJob>();
  const [clips, setClips] = useState<Clip[]>([]);
  const [sourceUrl, setSourceUrl] = useState<string>();
  const [durationMs, setDurationMs] = useState(0);
  const [uploadProgress, setUploadProgress] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [restoring, setRestoring] = useState(true);
  const [billingOpen, setBillingOpen] = useState(false);

  // Projects Library State
  const [savedProjects, setSavedProjects] = useState<Project[]>([]);
  const [projectThumbnails, setProjectThumbnails] = useState<Record<string, string>>({});
  const [projectThumbnailKinds, setProjectThumbnailKinds] = useState<Record<string, "image" | "video">>({});
  const [projectDurations, setProjectDurations] = useState<Record<string, number>>({});
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  const filteredProjects = useMemo(() => {
    if (!searchQuery.trim()) return savedProjects;
    const term = searchQuery.toLowerCase();
    return savedProjects.filter((p) => p.name.toLowerCase().includes(term));
  }, [savedProjects, searchQuery]);
  const remoteVideoPreview = useMemo(() => getRemoteVideoPreview(sourceUrlInput), [sourceUrlInput]);
  const processingPreview = useMemo(() => {
    if (filePreviewUrl) return { kind: "video" as const, source: filePreviewUrl };
    if (remoteVideoPreview?.source && remoteVideoPreview.kind !== "placeholder") {
      return { kind: remoteVideoPreview.kind, source: remoteVideoPreview.source } as const;
    }
    return undefined;
  }, [filePreviewUrl, remoteVideoPreview]);
  const maxTrimLimit = Math.max(10, Math.round((video?.durationMs ?? durationMs) / 1_000) || 895);

  const jobId = job?.id;
  const jobStatus = job?.status;
  const closeBilling = useCallback(() => setBillingOpen(false), []);

  useEffect(() => {
    return () => {
      if (filePreviewUrl) URL.revokeObjectURL(filePreviewUrl);
    };
  }, [filePreviewUrl]);

  const refreshClips = useCallback(async () => {
    if (!project) return;
    setClips(await api.listClips(project.id));
  }, [api, project]);

  const loadProjectsLibrary = useCallback(async () => {
    if (!auth.authenticated) return;
    setLoadingProjects(true);
    try {
      const list = await api.listProjects();
      setSavedProjects(list);
    } catch {
      // Ignore background library load failures
    } finally {
      setLoadingProjects(false);
    }
  }, [api, auth.authenticated]);

  useEffect(() => {
    if (!auth.authenticated) return;
    const timeout = window.setTimeout(() => void loadProjectsLibrary(), 0);
    return () => window.clearTimeout(timeout);
  }, [activeTab, auth.authenticated, loadProjectsLibrary]);

  useEffect(() => {
    let active = true;
    void Promise.all(savedProjects.slice(0, 12).map(async (savedProject) => {
      try {
        const detail = await api.getProject(savedProject.id);
        const firstVideo = detail.videos[0];
        if (!firstVideo) return;
        if (firstVideo.durationMs && active) {
          setProjectDurations((current) => ({ ...current, [savedProject.id]: firstVideo.durationMs ?? 0 }));
        }
        const remotePreview = firstVideo.sourceUrl ? getRemoteVideoPreview(firstVideo.sourceUrl) : undefined;
        if (remotePreview?.kind === "image" && remotePreview.source) {
          const thumbnail = remotePreview.source;
          if (!active) return;
          setProjectThumbnails((current) => ({ ...current, [savedProject.id]: thumbnail }));
          setProjectThumbnailKinds((current) => ({ ...current, [savedProject.id]: "image" }));
          return;
        }

        const thumbnail = remotePreview?.kind === "video" && remotePreview.source
          ? remotePreview.source
          : await api.getSourceUrl(firstVideo.id);
        if (thumbnail && active) {
          setProjectThumbnails((current) => ({ ...current, [savedProject.id]: thumbnail }));
          setProjectThumbnailKinds((current) => ({ ...current, [savedProject.id]: "video" }));
        }
      } catch {
        // A project may not have a downloadable source yet; keep its visual fallback.
      }
    }));
    return () => { active = false; };
  }, [api, savedProjects]);

  useEffect(() => {
    if (!auth.ready || restoredSessionRef.current) return;
    if (auth.clerkEnabled && !auth.authenticated) {
      queueMicrotask(() => setRestoring(false));
      return;
    }
    restoredSessionRef.current = true;
    const raw = window.localStorage.getItem(activeSessionKey);
    if (!raw) {
      queueMicrotask(() => setRestoring(false));
      return;
    }

    let session: ActiveSession;
    try {
      session = JSON.parse(raw) as ActiveSession;
      if (!session.projectId || !session.videoId || !session.jobId) throw new Error();
    } catch {
      forgetSession();
      queueMicrotask(() => setRestoring(false));
      return;
    }

    Promise.all([
      api.getProject(session.projectId),
      api.getVideo(session.videoId),
      api.getJob(session.jobId),
    ])
      .then(([projectResult, restoredVideo, restoredJob]) => {
        setProject(projectResult.project);
        setVideo(restoredVideo);
        setJob(restoredJob);
        setActiveTab("create");
      })
      .catch((restoreError) => {
        forgetSession();
        setError(
          restoreError instanceof Error
            ? `Não foi possível restaurar o processamento anterior: ${restoreError.message}`
            : "Não foi possível restaurar o processamento anterior.",
        );
      })
      .finally(() => setRestoring(false));
  }, [api, auth.authenticated, auth.clerkEnabled, auth.ready]);

  useEffect(() => {
    if (!auth.ready || !auth.authenticated) return;
    const currentUrl = new URL(window.location.href);
    if (!currentUrl.searchParams.has("checkout")) return;
    currentUrl.searchParams.delete("checkout");
    window.history.replaceState({}, "", `${currentUrl.pathname}${currentUrl.search}${currentUrl.hash}`);
    const timeout = window.setTimeout(() => setBillingOpen(true), 0);
    return () => window.clearTimeout(timeout);
  }, [auth.authenticated, auth.ready]);

  useEffect(() => {
    if (!jobId || !jobStatus || isJobComplete(jobStatus) || isJobFailed(jobStatus)) return;
    const activeJobId = jobId;
    let stopped = false;
    let timeout: number | undefined;

    async function poll() {
      try {
        const current = await api.getJob(activeJobId);
        if (stopped) return;
        setJob(current);
        if (!isJobComplete(current.status) && !isJobFailed(current.status)) {
          timeout = window.setTimeout(poll, 2_000);
        }
      } catch (pollError) {
        if (!stopped) {
          setError(pollError instanceof Error ? pollError.message : "Não foi possível atualizar o status.");
          timeout = window.setTimeout(poll, 5_000);
        }
      }
    }

    timeout = window.setTimeout(poll, 1_000);
    return () => {
      stopped = true;
      if (timeout) window.clearTimeout(timeout);
    };
  }, [api, jobId, jobStatus]);

  useEffect(() => {
    if (!jobStatus || !isJobComplete(jobStatus) || !project || !video) return;
    let active = true;
    Promise.all([api.listClips(project.id), api.getSourceUrl(video.id)])
      .then(([nextClips, url]) => {
        if (!active) return;
        setClips(nextClips);
        setSourceUrl(url);
      })
      .catch((loadError) => {
        if (active) setError(loadError instanceof Error ? loadError.message : "Os clipes estão prontos, mas não foi possível carregá-los.");
      });
    return () => {
      active = false;
    };
  }, [api, jobStatus, project, video]);

  function validateFile(nextFile?: File) {
    setError(undefined);
    if (!nextFile) return;
    if (!acceptedTypes.includes(nextFile.type) && !nextFile.name.match(/\.(mp4|mov|mkv|webm)$/i)) {
      setError("Use um vídeo MP4, MOV, MKV ou WebM.");
      return;
    }
    if (nextFile.size > maxBytes) {
      setError("O arquivo excede o limite de 5 GB deste MVP.");
      return;
    }
    setFile(nextFile);
    setFilePreviewUrl(URL.createObjectURL(nextFile));
  }

  function clearSelectedFile() {
    setFile(undefined);
    setFilePreviewUrl(undefined);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  async function createProject(name: string) {
    return api.createProject(name.trim() || "Vídeo sem título");
  }

  function processingOptions() {
    const dimensions = { "9:16": [1080, 1920], "1:1": [1080, 1080], "16:9": [1920, 1080], "4:5": [1080, 1350] } as const;
    const [outputWidth, outputHeight] = dimensions[targetAspect as keyof typeof dimensions] ?? dimensions["9:16"];
    return { outputWidth, outputHeight, trimStartSeconds, trimEndSeconds };
  }

  function requestGeneration(nextMode: InputMode) {
    if (nextMode === "file" && !file) return;
    if (nextMode === "url" && !sourceUrlInput.trim()) return;
    setPendingMode(nextMode);
    setGenerationOptionsOpen(true);
  }

  async function confirmGeneration() {
    const selectedMode = pendingMode;
    setGenerationOptionsOpen(false);
    setPendingMode(undefined);
    if (selectedMode === "file") await processFile();
    if (selectedMode === "url") await processUrl();
  }

  async function processFile() {
    if (!file) return;
    setBusy(true);
    setError(undefined);
    try {
      const nextProject = await createProject(file.name.replace(/\.[^.]+$/, ""));
      setProject(nextProject);
      const ticket = await api.createUpload(nextProject.id, file);
      setVideo(ticket.video);
      setUploadProgress(0);
      await api.uploadFile(ticket, file, setUploadProgress);
      const nextJob = await api.completeUpload(nextProject.id, ticket.video.id, processingOptions());
      setJob(nextJob);
      rememberSession({ projectId: nextProject.id, videoId: ticket.video.id, jobId: nextJob.id });
      setUploadProgress(undefined);
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "Não foi possível iniciar o processamento.");
      setUploadProgress(undefined);
    } finally {
      setBusy(false);
    }
  }

  async function processUrl() {
    setBusy(true);
    setError(undefined);
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(sourceUrlInput);
      if (parsedUrl.protocol !== "https:") throw new Error();
    } catch {
      setError("Informe uma URL HTTPS válida.");
      setBusy(false);
      return;
    }

    try {
      const sourceName = parsedUrl.hostname.replace(/^www\./, "");
      const nextProject = await createProject(`Vídeo de ${sourceName}`);
      setProject(nextProject);
      const result = await api.createFromUrl(nextProject.id, sourceUrlInput, processingOptions());
      setVideo(result.video);
      setJob(result.job);
      rememberSession({ projectId: nextProject.id, videoId: result.video.id, jobId: result.job.id });
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "Não foi possível importar essa URL.");
    } finally {
      setBusy(false);
    }
  }

  async function openSavedProject(savedProj: Project) {
    setBusy(true);
    setError(undefined);
    try {
      const detail = await api.getProject(savedProj.id);
      setProject(detail.project);
      const loadedVideo = detail.videos[0];
      setVideo(loadedVideo);
      const nextClips = await api.listClips(savedProj.id);
      setClips(nextClips);
      if (loadedVideo) {
        const url = await api.getSourceUrl(loadedVideo.id);
        setSourceUrl(url);
      }
      setJob({ id: "saved", status: "COMPLETED", progress: 100 });
      setActiveTab("create");
    } catch (openErr) {
      setError(openErr instanceof Error ? openErr.message : "Não foi possível abrir o projeto salvo.");
    } finally {
      setBusy(false);
    }
  }

  async function deleteSavedProject(projectId: string, event: React.MouseEvent) {
    event.stopPropagation();
    if (!confirm("Deseja realmente remover este vídeo e seus clipes salvos?")) return;
    try {
      await api.deleteProject(projectId);
      setSavedProjects((prev) => prev.filter((p) => p.id !== projectId));
      if (project?.id === projectId) {
        startNewProject();
      }
    } catch (delErr) {
      setError(delErr instanceof Error ? delErr.message : "Não foi possível excluir o projeto.");
    }
  }

  const processing = Boolean(uploadProgress !== undefined || (job && !isJobComplete(job.status) && !isJobFailed(job.status)));
  const ready = Boolean(job && isJobComplete(job.status));

  function startNewProject() {
    forgetSession();
    setProject(undefined);
    setVideo(undefined);
    setJob(undefined);
    setClips([]);
    setSourceUrl(undefined);
    setDurationMs(0);
    clearSelectedFile();
    setSourceUrlInput("");
    setUploadProgress(undefined);
    setGenerationOptionsOpen(false);
    setPendingMode(undefined);
    setError(undefined);
    setMode("url");
    setActiveTab("create");
  }

  function openHome() {
    setActiveTab("home");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openGenerator() {
    if (ready) {
      startNewProject();
      return;
    }
    setActiveTab("create");
    window.requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: "smooth" }));
  }

  async function cancelProcessing() {
    if (job?.id) {
      try {
        await api.cancelJob(job.id);
      } catch (cancelError) {
        setError(cancelError instanceof Error ? cancelError.message : "Não foi possível cancelar o processamento.");
        return;
      }
    }
    startNewProject();
  }

  function focusCreateMode(nextMode: InputMode, aspect?: string) {
    setActiveTab("create");
    setMode(nextMode);
    if (aspect) setTargetAspect(aspect);
    window.requestAnimationFrame(() => {
      document.getElementById("novo-video")?.scrollIntoView({ behavior: "smooth", block: "center" });
      if (nextMode === "url") urlInputRef.current?.focus();
    });
  }

  if (restoring) {
    return (
      <main>
        <header className="topbar">
          <span className="brand">
            <span className="brand-mark brand-logo-crop">
              <img src="/clipsforge-logo-gold.png" alt="" />
            </span>
            <span>ClipForge</span><small>AI</small>
          </span>
          <span />
          <AccountControl />
        </header>
        <LoadingState
          title="Preparando seu espaço de criação"
          description="Sincronizando projetos e processamentos recentes…"
        />
      </main>
    );
  }

  return (
    <div className="app-shell">
      <aside className="app-sidebar">
        <button className="sidebar-brand" type="button" title="Voltar ao início" aria-label="Voltar ao início" onClick={openHome}>
          <span className="logo-mark brand-logo-crop">
            <img src="/clipsforge-logo-gold.png" alt="Logo ClipForge" />
          </span>
          <span className="sidebar-brand-copy">
            <strong>ClipForge</strong>
            <small>AI VIDEO STUDIO</small>
          </span>
        </button>

        <div className="side-bottom">
          <AccountControl />
        </div>

        <button className={`sidebar-create-button ${activeTab === "create" ? "active" : ""}`} type="button" title="Criar novo vídeo" onClick={startNewProject}>
          <Plus size={17} />
          Criar novo vídeo
        </button>

        <span className="sidebar-section-label">Workspace</span>
        <nav className="side-nav" aria-label="Navegação principal">
          <button
            type="button"
            className={activeTab === "home" ? "active" : ""}
            onClick={openHome}
            title="Início"
          >
            <House size={20} />
            <span>Início</span>
          </button>
          <button
            type="button"
            className={activeTab === "projects" ? "active" : ""}
            onClick={() => {
              setActiveTab("projects");
              void loadProjectsLibrary();
            }}
            title="Meus Projetos"
          >
            <Film size={20} />
            <span>Meus projetos</span>
          </button>
        </nav>
        <button className="sidebar-upgrade-button" type="button" title="Adquirir mais créditos" onClick={() => setBillingOpen(true)}>
          <Coins size={18} strokeWidth={1.8} />
          <span>Adquirir mais créditos</span>
        </button>
      </aside>

      {/* Main Content Area */}
      <main className={`app-main ${activeTab === "home" ? "landing-main" : ""}`}>
        <nav className="mobile-app-nav" aria-label="Navegação principal no celular">
          <button className={activeTab === "home" ? "active" : ""} type="button" onClick={openHome}><House size={18} /><span>Início</span></button>
          <button className={activeTab === "create" ? "active" : ""} type="button" onClick={startNewProject}><Plus size={18} /><span>Gerar</span></button>
          <button className={activeTab === "projects" ? "active" : ""} type="button" onClick={() => { setActiveTab("projects"); void loadProjectsLibrary(); }}><Film size={18} /><span>Projetos</span></button>
          <button type="button" onClick={() => setBillingOpen(true)}><Coins size={18} /><span>Créditos</span></button>
        </nav>
        <div className="opus-planbar">
          <span className="opus-planbar-copy"><i /> Plano <strong>Grátis</strong><small>Marca d&apos;água e recursos limitados</small></span>
          <div className="opus-credit-actions"><strong><Zap size={14} /> 47</strong><button type="button" onClick={() => setBillingOpen(true)}>Adicionar mais créditos</button></div>
        </div>
        <div className="topline">
          <div>
            <div className="crumb">
              ClipForge Studio <span>/ {project ? project.name : activeTab === "projects" ? "Projetos" : activeTab === "home" ? "Início" : "Gerar vídeo"}</span>
            </div>
            <div className="page-title-group">
              <h2>{ready ? project?.name ?? "Resultado do corte" : activeTab === "projects" ? "Seus projetos" : activeTab === "home" ? "ClipForge" : "Gerar novos clipes"}</h2>
              <p>{ready ? "Revise, edite e exporte os melhores momentos encontrados pela IA." : activeTab === "projects" ? "Continue de onde parou ou encontre uma criação anterior." : activeTab === "home" ? "Transforme vídeos longos em conteúdo pronto para publicar." : "Envie seu vídeo ou cole um link para começar."}</p>
            </div>
          </div>

          <div className="actions">
            <span className="system-status"><i /> Sistema operacional</span>
            {ready && clips.length > 0 ? (
              <button className="button button-secondary" type="button" onClick={() => clips[0] && api.getDownloadUrl(clips[0].id).then((url) => window.open(url, "_blank"))}>
                <Download size={15} /> Baixar tudo
              </button>
            ) : null}
            {ready || activeTab === "projects" ? (
              <button className="button button-primary" type="button" onClick={startNewProject}>
                <Plus size={15} /> Novo projeto
              </button>
            ) : null}
          </div>
        </div>

        {ready && activeTab === "create" ? <div className="stats-strip">
          <div className="stat-box">
            <span className="stat-icon"><Scissors size={17} /></span>
            <div className="stat-box-label">Clipes neste projeto</div>
            <div className="stat-box-value">
              {clips.length} <small>{clips.length ? "prontos para publicar" : "aguardando vídeo"}</small>
            </div>
          </div>
          <div className="stat-box">
            <span className="stat-icon stat-icon-blue"><Gauge size={17} /></span>
            <div className="stat-box-label">Score médio da IA</div>
            <div className="stat-box-value">
              {clips.length ? Math.round(clips.reduce((acc, c) => acc + c.score, 0) / clips.length) : "—"}<small>{clips.length ? "/100" : "sem análise"}</small>
            </div>
          </div>
          <div className="stat-box">
            <span className="stat-icon stat-icon-amber"><FileVideo2 size={17} /></span>
            <div className="stat-box-label">Formato de saída</div>
            <div className="stat-box-value">
              {targetAspect}<small>Shorts · Reels · TikTok</small>
            </div>
          </div>
          <div className="stat-box">
            <span className="stat-icon stat-icon-status"><Bot size={17} /></span>
            <div className="stat-box-label">Pipeline inteligente</div>
            <div className="stat-box-value">
              {processing ? "Ativo" : ready ? "Concluído" : "Pronto"}<small>Whisper + IA editorial</small>
            </div>
          </div>
        </div> : null}

        {activeTab === "projects" ? (
          <section className="projects-section">
            <div className="projects-header">
              <div className="section-heading">
                <span className="eyebrow">Biblioteca de vídeos</span>
                <h3>Continue criando</h3>
                <p>Todos os seus vídeos, cortes e versões organizados em um só lugar.</p>
              </div>
              <div className="projects-toolbar">
                <input
                  className="search-input"
                  type="search"
                  placeholder="Buscar projeto por nome..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                <button className="button button-primary" type="button" onClick={startNewProject}>
                  <Plus size={16} /> Criar Novo Vídeo
                </button>
              </div>
            </div>

            {processing ? (
              <div className="projects-processing-card" aria-live="polite">
                <div className="projects-processing-copy">
                  <span className="composer-processing-label">
                    <LoaderCircle className="spin" size={14} /> Ainda gerando vídeo
                  </span>
                  <strong>{project?.name ?? "Seu vídeo está em processamento"}</strong>
                  <p>Você pode navegar pelos projetos enquanto a ClipForge termina os cortes.</p>
                </div>
                <div className="projects-processing-progress">
                  <ProcessingStatus job={job} uploadProgress={uploadProgress} preview={processingPreview} />
                </div>
                <button className="button button-secondary button-small" type="button" onClick={() => setActiveTab("create")}>
                  Ver geração
                </button>
              </div>
            ) : null}

            {loadingProjects ? (
              <LoadingState
                compact
                title="Organizando sua biblioteca"
                description="Carregando vídeos, capas e projetos salvos…"
              />
            ) : filteredProjects.length === 0 ? (
              <div className="feature-card" style={{ textAlign: "center", padding: "48px 24px" }}>
                <Folder size={36} style={{ color: "var(--muted)", margin: "0 auto 12px" }} />
                <h3>{searchQuery ? "Nenhum projeto encontrado" : "Nenhum projeto salvo ainda"}</h3>
                <p>{searchQuery ? "Tente buscar com outros termos." : "Envie um vídeo longo para gerar seus primeiros clipes verticais."}</p>
                <button className="button button-primary" type="button" style={{ marginTop: "18px" }} onClick={startNewProject}>
                  <Zap size={16} fill="currentColor" /> Processar Primeiro Vídeo
                </button>
              </div>
            ) : (
              <div className="projects-grid">
                {filteredProjects.map((p) => (
                  <article
                    key={p.id}
                    className="saved-video-card"
                    tabIndex={0}
                    onClick={() => void openSavedProject(p)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") void openSavedProject(p);
                    }}
                  >
                    <div className="saved-video-portrait">
                      {projectThumbnails[p.id] && projectThumbnailKinds[p.id] === "image" ? (
                        <div
                          className="project-thumb-img"
                          role="img"
                          aria-label={`Miniatura de ${p.name}`}
                          style={{ backgroundImage: `url("${projectThumbnails[p.id]}")` }}
                        />
                      ) : projectThumbnails[p.id] ? (
                        <video
                          className="project-thumb-video"
                          src={projectThumbnails[p.id]}
                          muted
                          playsInline
                          preload="auto"
                          aria-label={`Miniatura de ${p.name}`}
                          onLoadedMetadata={(event) => {
                            const preview = event.currentTarget;
                            if (Number.isFinite(preview.duration) && preview.duration > 1) {
                              preview.currentTime = Math.min(1, preview.duration / 4);
                            }
                          }}
                        />
                      ) : (
                        <span className="saved-video-placeholder"><Film size={30} /></span>
                      )}
                      <span className="saved-video-time">
                        00:00 <strong>{formatSecondsToTime(Math.round((projectDurations[p.id] ?? 0) / 1_000)).replace(/^00:/, "")}</strong>
                      </span>
                    </div>
                    <div className="saved-video-actions" aria-label="Ações do vídeo">
                      <span title="Data do projeto"><CalendarDays size={14} /></span>
                      <span title="Abrir clipes"><Scissors size={14} /></span>
                      <span title="Abrir para baixar"><Download size={14} /></span>
                      <button
                        className="delete-project-btn"
                        title="Excluir projeto"
                        type="button"
                        onClick={(e) => void deleteSavedProject(p.id, e)}
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                    <h3>{p.name}</h3>
                    <p>
                      {p._count?.clips ?? 0} clipes · {p.createdAt ? new Date(p.createdAt).toLocaleDateString("pt-BR", { day: "2-digit", month: "short" }) : "Recente"}
                    </p>
                  </article>
                ))}
              </div>
            )}
          </section>
        ) : activeTab === "home" || !ready ? (
          <div className={`landing-shell ${activeTab === "home" ? "home-screen" : "generation-screen"} ${processing ? "processing-active" : ""}`} id="top">
            <section className="hero-copy landing-hero home-only">
              <span className="landing-hero-eyebrow">FERRAMENTA DE RECORTE DE VÍDEO COM IA</span>
              <h1>1 vídeo longo, 5 clipes prontos.</h1>
              <p>
                A ClipForge transforma vídeos longos nos melhores cortes verticais, com
                legendas, reenquadramento e potencial viral — prontos para publicar.
              </p>
            </section>

            <div className="home-only home-demo-stage">
              <GenerationDemo />
            </div>

            <section className="home-generation-cta home-only">
              <div>
                <span>PRONTO PARA COMEÇAR?</span>
                <h2>Transforme seu próximo vídeo em clipes.</h2>
              </div>
              <button className="button button-primary button-large" type="button" onClick={openGenerator}>
                <Zap size={18} fill="currentColor" /> Gerar meus clipes <ArrowRight size={18} />
              </button>
            </section>

            <section className="generation-screen-heading generation-only">
              <span className="eyebrow">GERAÇÃO DE CLIPES COM IA</span>
              <h1>Transforme um vídeo longo em conteúdo pronto.</h1>
              <p>Envie um arquivo ou cole o link do vídeo. A IA encontra, recorta e prepara os melhores momentos.</p>
            </section>

            <section className={`upload-card generation-only ${processing ? "upload-card-processing" : ""}`} id="novo-video">
              <div className="card-topline">
                <div>
                  <span className="eyebrow">Comece em poucos cliques</span>
                  <h2>Qual vídeo vamos transformar hoje?</h2>
                </div>
                <span className="secure-upload"><LockKeyhole size={14} /> Upload protegido</span>
              </div>

              <div className="source-composer">
                {mode === "url" ? (
                  <>
                    <label className="url-primary-field">
                      <span className="sr-only">Link público do vídeo</span>
                      <span className="url-input">
                        <Link2 size={18} />
                        <input
                          ref={urlInputRef}
                          type="url"
                          inputMode="url"
                          placeholder="Cole um link do YouTube, Google Drive, Vimeo..."
                          value={sourceUrlInput}
                          onChange={(event) => setSourceUrlInput(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") {
                              event.preventDefault();
                              if (sourceUrlInput && !busy && auth.authenticated) requestGeneration("url");
                            }
                          }}
                        />
                      </span>
                    </label>
                    {remoteVideoPreview ? (
                      <SelectedVideoPreview
                        preview={remoteVideoPreview}
                        onRemove={() => {
                          setSourceUrlInput("");
                          urlInputRef.current?.focus();
                        }}
                      />
                    ) : null}
                    <div className="source-options" aria-label="Outras formas de adicionar vídeo">
                      <button
                        type="button"
                        onClick={() => {
                          setMode("file");
                          window.requestAnimationFrame(() => fileInputRef.current?.click());
                        }}
                      >
                        <CloudUpload size={15} /> Enviar arquivo
                      </button>
                      <button type="button" title="Cole um link compartilhável do Google Drive no campo acima" onClick={() => urlInputRef.current?.focus()}>
                        <Globe size={15} /> Google Drive
                      </button>
                    </div>
                    <p className="source-helper">Use um link HTTPS público ou compartilhável.</p>
                    <button className="button button-primary button-full button-large composer-submit" type="button" disabled={!sourceUrlInput || busy || processing || !auth.authenticated} onClick={() => requestGeneration("url")}>
                      {busy || processing ? <LoaderCircle className="spin" /> : <Zap size={18} fill="currentColor" />} Obter clipes em 1 clique <ArrowRight size={18} />
                    </button>
                  </>
                ) : (
                  <>
                    <input ref={fileInputRef} className="sr-only" type="file" accept="video/mp4,video/quicktime,video/webm,video/x-matroska,.mkv" onChange={(event) => validateFile(event.target.files?.[0])} />
                    <div
                      className={`dropzone ${dragging ? "dragging" : ""} ${file ? "has-file" : ""}`}
                      role="button"
                      tabIndex={0}
                      onClick={() => fileInputRef.current?.click()}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") fileInputRef.current?.click();
                      }}
                      onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
                      onDragLeave={() => setDragging(false)}
                      onDrop={(event) => { event.preventDefault(); setDragging(false); validateFile(event.dataTransfer.files[0]); }}
                    >
                      {file ? (
                        <div className="selected-file">
                          <span className="file-icon"><FileVideo2 /></span>
                          <span><strong>{file.name}</strong><small>{formatBytes(file.size)} · pronto para enviar</small></span>
                          <button type="button" aria-label="Remover arquivo" onClick={(event) => { event.stopPropagation(); clearSelectedFile(); }}><X size={17} /></button>
                        </div>
                      ) : (
                        <>
                          <span className="upload-icon"><CloudUpload /></span>
                          <strong>Arraste seu vídeo para cá</strong>
                          <span>ou clique para escolher do computador</span>
                          <small>MP4, MOV, MKV ou WebM · até 5 GB</small>
                        </>
                      )}
                    </div>
                    {file && filePreviewUrl ? (
                      <SelectedVideoPreview
                        preview={{
                          kind: "video",
                          source: filePreviewUrl,
                          title: file.name,
                          meta: `${formatBytes(file.size)} · arquivo local`,
                        }}
                        onRemove={clearSelectedFile}
                      />
                    ) : null}
                    <div className="source-options">
                      <button className="active" type="button" onClick={() => fileInputRef.current?.click()}><CloudUpload size={15} /> Enviar arquivo</button>
                      <button type="button" onClick={() => focusCreateMode("url")}><Link2 size={15} /> Usar link</button>
                    </div>
                    <button className="button button-primary button-full button-large composer-submit" type="button" disabled={!file || busy || processing || !auth.authenticated} onClick={() => requestGeneration("file")}>
                      {busy || processing ? <LoaderCircle className="spin" /> : <Zap size={18} fill="currentColor" />} Obter clipes em 1 clique <ArrowRight size={18} />
                    </button>
                  </>
                )}

                {processing ? (
                  <div className="composer-processing" aria-live="polite">
                    <ProcessingStatus job={job} uploadProgress={uploadProgress} preview={processingPreview} />
                    <div className="composer-processing-actions">
                      <button className="button button-secondary button-small" type="button" onClick={() => void cancelProcessing()}>
                        <X size={14} /> Cancelar e tentar outro vídeo
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>

              {!auth.authenticated ? (
                <div className="auth-notice"><LockKeyhole size={15} /> Entre pelo botão no topo para enviar e acompanhar seus vídeos.</div>
              ) : null}

              {error ? <div className="error-banner" role="alert"><X size={16} /> {error}</div> : null}
            </section>

            {job && isJobFailed(job.status) ? (
              <div className="failed-card generation-only" role="alert">
                <X />
                <div><strong>O processamento não terminou</strong><p>{job.errorMessage ?? "Confira as credenciais dos serviços e tente novamente."}</p></div>
                <button className="button button-secondary button-small" type="button" onClick={startNewProject}>Tentar outro vídeo</button>
              </div>
            ) : null}

            <section className="how-it-works workflow-section home-only" id="como-funciona">
              <div className="workflow-heading">
                <span>COMO FUNCIONA</span>
                <h2>Do vídeo longo ao clipe pronto para publicar</h2>
                <p>Três etapas simples. A ClipForge cuida de todo o trabalho pesado.</p>
              </div>

              <div className="workflow-steps">
                <article className="workflow-step">
                  <span className="workflow-step-number">01</span>
                  <div className="workflow-card">
                    <div className="workflow-preview workflow-upload-preview">
                      <img src="/workflow-upload-demo.webp" alt="Demonstração da tela de envio de vídeos da ClipForge" />
                    </div>
                    <div className="workflow-card-copy">
                      <h3>Envie seu vídeo</h3>
                      <p>Use MP4, MOV, MKV ou WebM de até 5 GB, ou cole um link do YouTube, Google Drive ou Vimeo.</p>
                    </div>
                  </div>
                </article>

                <article className="workflow-step">
                  <span className="workflow-step-number">02</span>
                  <div className="workflow-card">
                    <div className="workflow-preview workflow-results-preview">
                      <img src="/workflow-ai-demo.webp" alt="Demonstração da IA selecionando os melhores cortes e atribuindo scores" />
                    </div>
                    <div className="workflow-card-copy">
                      <h3>A IA encontra os melhores cortes</h3>
                      <p>Whisper transcreve palavra por palavra e a IA identifica ganchos, emoção e potencial viral.</p>
                    </div>
                  </div>
                </article>

                <article className="workflow-step">
                  <span className="workflow-step-number">03</span>
                  <div className="workflow-card">
                    <div className="workflow-preview workflow-editor-preview">
                      <img src="/workflow-editor-demo.webp" alt="Demonstração do editor vertical, controles de legenda e timeline da ClipForge" />
                    </div>
                    <div className="workflow-card-copy">
                      <h3>Revise e exporte</h3>
                      <p>Ajuste enquadramento e legendas. Exporte em 9:16, pronto para Shorts, Reels e TikTok.</p>
                    </div>
                  </div>
                </article>
              </div>
            </section>
          </div>
        ) : (
          <div className="workspace-shell">
            <div className="workspace-heading">
              <div>
                <span className="eyebrow">Projeto processado · Salvo no seu histórico</span>
                <h1>{project?.name}</h1>
                <p>{clips.length} clipes verticais encontrados e prontos para publicar.</p>
              </div>
              <div style={{ display: "flex", gap: "10px" }}>
                <button className="button button-ghost" type="button" onClick={() => setActiveTab("projects")}>
                  <FolderOpen size={16} /> Ver Meus Projetos
                </button>
                <button className="button button-secondary" type="button" onClick={startNewProject}>
                  <CloudUpload size={16} /> Novo vídeo
                </button>
              </div>
            </div>

            {error ? <div className="error-banner" role="alert"><X size={16} /> {error}</div> : null}
            <VideoTimeline sourceUrl={sourceUrl} clips={clips} durationMs={video?.durationMs ?? durationMs} onDuration={setDurationMs} />

            <section className="clips-section">
              <div className="section-heading section-heading-inline">
                <div><span className="eyebrow">Seleção de IA com Virality Score</span><h2>Clipes prontos para publicar</h2></div>
                <span className="muted-copy">Ordenados por potencial viral</span>
              </div>
              <div className="clip-grid">
                {clips.map((clip, index) => (
                  <ClipCard key={clip.id} clip={clip} index={index} durationMs={video?.durationMs ?? durationMs} api={api} onUpdated={refreshClips} />
                ))}
              </div>
            </section>
          </div>
        )}

        <footer style={{ marginTop: 40 }}>
          <a className="brand brand-footer" href="#top" onClick={(event) => { event.preventDefault(); openHome(); }}>
            <span className="brand-mark brand-logo-crop"><img src="/clipsforge-logo-gold.png" alt="" /></span>
            ClipForge AI
          </a>
          <span>Seus vídeos sempre salvos no seu histórico · Links temporários</span>
        </footer>

        {generationOptionsOpen ? (
          <div
            className="generation-options-backdrop"
            role="presentation"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) setGenerationOptionsOpen(false);
            }}
          >
            <section className="generation-options-dialog" role="dialog" aria-modal="true" aria-labelledby="generation-options-title">
              <div className="generation-options-heading">
                <div>
                  <span className="eyebrow"><Sliders size={12} /> Preparar geração</span>
                  <h2 id="generation-options-title">Como você quer criar os clipes?</h2>
                  <p>Defina o formato e o trecho do vídeo que a IA deve analisar.</p>
                </div>
                <button type="button" aria-label="Fechar configurações" onClick={() => setGenerationOptionsOpen(false)}><X size={18} /></button>
              </div>

              <div className="generation-option-section">
                <div className="generation-option-title"><Smartphone size={22} strokeWidth={1.7} /><div><strong>Escolha a proporção</strong><small>Formato final dos clipes</small></div></div>
                <div className="generation-aspect-grid">
                  {aspectOptions.map((option) => (
                    <button
                      type="button"
                      className={targetAspect === option.value ? "active" : ""}
                      key={option.value}
                      aria-pressed={targetAspect === option.value}
                      onClick={() => setTargetAspect(option.value)}
                    >
                      <i className={`aspect-shape aspect-${option.value.replace(":", "-")}`} />
                      <strong>{option.value}</strong>
                      <span>{option.label}</span>
                      <small>{option.hint}</small>
                    </button>
                  ))}
                </div>
              </div>

              <div className="generation-option-section generation-time-section">
                <div className="generation-option-title"><Clock size={20} /><div><strong>Tempo de processamento <em>Economizador de créditos</em></strong><small>Selecione apenas o trecho que deseja analisar</small></div></div>
                <div className="generation-time-labels"><span>{formatSecondsToTime(trimStartSeconds)}</span><span>{formatSecondsToTime(trimEndSeconds)}</span></div>
                <div className="generation-range">
                  <div className="generation-range-fill" style={{ left: `${(trimStartSeconds / maxTrimLimit) * 100}%`, width: `${((trimEndSeconds - trimStartSeconds) / maxTrimLimit) * 100}%` }} />
                  <input aria-label="Início do processamento" type="range" min={0} max={maxTrimLimit} value={Math.min(trimStartSeconds, maxTrimLimit - 10)} onChange={(event) => setTrimStartSeconds(Math.min(Number(event.target.value), trimEndSeconds - 10))} />
                  <input aria-label="Fim do processamento" type="range" min={10} max={maxTrimLimit} value={Math.min(trimEndSeconds, maxTrimLimit)} onChange={(event) => setTrimEndSeconds(Math.max(Number(event.target.value), trimStartSeconds + 10))} />
                </div>
                <div className="generation-range-scale"><span>00:00:00</span><span>{formatSecondsToTime(maxTrimLimit)}</span></div>
              </div>

              <div className="generation-options-actions">
                <button className="button button-secondary" type="button" onClick={() => setGenerationOptionsOpen(false)}>Voltar</button>
                <button className="button button-primary" type="button" onClick={() => void confirmGeneration()}>
                  <Zap size={16} fill="currentColor" /> Gerar vídeo
                </button>
              </div>
            </section>
          </div>
        ) : null}

        {auth.authenticated ? <BillingPanel api={api} open={billingOpen} onClose={closeBilling} /> : null}
      </main>
    </div>
  );
}

function SelectedVideoPreview({
  preview,
  onRemove,
}: {
  preview: SelectedVideoPreviewData;
  onRemove: () => void;
}) {
  return (
    <div className="selected-video-preview">
      <div className="selected-video-media">
        {preview.kind === "image" && preview.source ? (
          <div
            className="selected-video-image"
            role="img"
            aria-label={`Imagem de ${preview.title}`}
            style={{ backgroundImage: `url("${preview.source}")` }}
          />
        ) : null}
        {preview.kind === "video" && preview.source ? (
          <video
            src={preview.source}
            muted
            playsInline
            preload="metadata"
            aria-label={`Prévia de ${preview.title}`}
            onLoadedMetadata={(event) => {
              const element = event.currentTarget;
              if (Number.isFinite(element.duration) && element.duration > 0.2) element.currentTime = 0.1;
            }}
          />
        ) : null}
        {preview.kind === "placeholder" ? (
          <span className="selected-video-placeholder"><FileVideo2 size={28} /></span>
        ) : null}
      </div>
      <div className="selected-video-copy">
        <span>Vídeo selecionado</span>
        <strong>{preview.title}</strong>
        <small>{preview.meta}</small>
      </div>
      <button className="selected-video-remove" type="button" aria-label="Remover vídeo selecionado" onClick={onRemove}>
        <X size={16} />
      </button>
    </div>
  );
}
