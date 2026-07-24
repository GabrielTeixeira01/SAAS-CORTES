"use client";

import {
  ArrowRight,
  BarChart3,
  Check,
  Clapperboard,
  Clock,
  CloudUpload,
  CreditCard,
  Download,
  FileVideo2,
  Film,
  Folder,
  FolderOpen,
  Gauge,
  Globe,
  LayoutGrid,
  Link2,
  LoaderCircle,
  LockKeyhole,
  Plus,
  Scissors,
  Settings,
  Sliders,
  Sparkles,
  Subtitles,
  Trash2,
  Type,
  X,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ApiClient } from "@/lib/api";
import { formatBytes, formatDuration, isJobComplete, isJobFailed } from "@/lib/format";
import type { Clip, ProcessingJob, Project, Video } from "@/lib/types";
import { BillingPanel } from "./billing-panel";
import { ClipCard } from "./clip-card";
import { ProcessingStatus } from "./processing-status";
import { AccountControl, useSessionAuth } from "./providers";
import { VideoTimeline } from "./video-timeline";

type InputMode = "file" | "url";
type MainTab = "create" | "projects";

const acceptedTypes = ["video/mp4", "video/quicktime", "video/webm", "video/x-matroska"];
const maxBytes = 5 * 1024 * 1024 * 1024;
const activeSessionKey = "clipforge.active-processing-session.v1";

type ActiveSession = { projectId: string; videoId: string; jobId: string };

function rememberSession(session: ActiveSession) {
  window.localStorage.setItem(activeSessionKey, JSON.stringify(session));
}

function forgetSession() {
  window.localStorage.removeItem(activeSessionKey);
}

export function Dashboard() {
  const auth = useSessionAuth();
  const api = useMemo(
    () => new ApiClient({ getToken: auth.getToken, ...(auth.devUserId ? { devUserId: auth.devUserId } : {}) }),
    [auth.devUserId, auth.getToken],
  );
  const fileInputRef = useRef<HTMLInputElement>(null);
  const restoredSessionRef = useRef(false);

  // Tab & Preset States
  const [activeTab, setActiveTab] = useState<MainTab>("create");
  const [mode, setMode] = useState<InputMode>("file");
  const [projectName, setProjectName] = useState("Novo episódio");
  const [sourceUrlInput, setSourceUrlInput] = useState("");
  const [file, setFile] = useState<File>();
  const [dragging, setDragging] = useState(false);

  // Preset Controls (Opus style)
  const [targetAspect, setTargetAspect] = useState("9:16");
  const [targetDuration, setTargetDuration] = useState("auto");
  const [audioLang, setAudioLang] = useState("pt");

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
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  const filteredProjects = useMemo(() => {
    if (!searchQuery.trim()) return savedProjects;
    const term = searchQuery.toLowerCase();
    return savedProjects.filter((p) => p.name.toLowerCase().includes(term));
  }, [savedProjects, searchQuery]);

  const jobId = job?.id;
  const jobStatus = job?.status;
  const closeBilling = useCallback(() => setBillingOpen(false), []);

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
    if (auth.authenticated && activeTab === "projects") {
      void loadProjectsLibrary();
    }
  }, [activeTab, auth.authenticated, loadProjectsLibrary]);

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
    if (projectName === "Novo episódio") {
      setProjectName(nextFile.name.replace(/\.[^.]+$/, ""));
    }
  }

  async function createProject() {
    return api.createProject(projectName.trim() || "Vídeo sem título");
  }

  async function processFile() {
    if (!file) return;
    setBusy(true);
    setError(undefined);
    try {
      const nextProject = await createProject();
      setProject(nextProject);
      const ticket = await api.createUpload(nextProject.id, file);
      setVideo(ticket.video);
      setUploadProgress(0);
      await api.uploadFile(ticket, file, setUploadProgress);
      const nextJob = await api.completeUpload(nextProject.id, ticket.video.id);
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
    try {
      const parsed = new URL(sourceUrlInput);
      if (parsed.protocol !== "https:") throw new Error();
    } catch {
      setError("Informe uma URL HTTPS válida.");
      setBusy(false);
      return;
    }

    try {
      const nextProject = await createProject();
      setProject(nextProject);
      const result = await api.createFromUrl(nextProject.id, sourceUrlInput);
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
    setFile(undefined);
    setSourceUrlInput("");
    setUploadProgress(undefined);
    setError(undefined);
    setProjectName("Novo episódio");
    setActiveTab("create");
  }

  if (restoring) {
    return (
      <main>
        <header className="topbar">
          <span className="brand"><span className="brand-mark"><Clapperboard size={19} /></span><span>ClipForge</span><small>OPUS</small></span>
          <span />
          <AccountControl />
        </header>
        <div className="restore-shell" role="status">
          <LoaderCircle className="spin" />
          <strong>Restaurando seu processamento…</strong>
          <span>Buscando o status mais recente salvo na API.</span>
        </div>
      </main>
    );
  }

  return (
    <div className="app-shell">
      {/* Recorte Sidebar (84px) */}
      <aside className="app-sidebar">
        <div className="logo-mark" title="ClipForge Recorte AI">R</div>
        <nav className="side-nav" aria-label="Navegação principal">
          <button
            type="button"
            className={activeTab === "create" ? "active" : ""}
            onClick={startNewProject}
            title="Novo projeto"
          >
            <LayoutGrid size={20} />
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
          </button>
          <button type="button" title="Modelos de Legenda" onClick={() => setActiveTab("create")}>
            <Type size={20} />
          </button>
          <button type="button" title="Análises" onClick={() => setBillingOpen(true)}>
            <BarChart3 size={20} />
          </button>
          <button type="button" title="Configurações" onClick={() => setBillingOpen(true)}>
            <Settings size={20} />
          </button>
        </nav>
        <div className="side-bottom">
          <div className="avatar" title="Minha conta">LC</div>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="app-main">
        {/* Topline & Breadcrumb */}
        <div className="topline">
          <div>
            <div className="crumb">
              Projetos <span>/ {project ? project.name : "Novo episódio"}</span>
            </div>
            <div className="accent-title-group">
              <h2>{ready ? project?.name ?? "Resultado do Corte" : activeTab === "projects" ? "Biblioteca de Projetos" : "Recorte — Painel de Clipes IA"}</h2>
              <span className="accent-bar" />
            </div>
            <div className="status-row">
              <span className="pill-mint">
                <span className="pulse" /> {ready ? "IA concluiu o corte" : processing ? "Processando vídeo com IA..." : "Pronto para novo corte"}
              </span>
              <span className="dot-sep">{durationMs ? formatDuration(durationMs) : "Origem MP4/YouTube"}</span>
              <span className="dot-sep">{project?.createdAt ? new Date(project.createdAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : "Ativo agora"}</span>
            </div>
          </div>

          <div className="actions" style={{ display: "flex", gap: 10 }}>
            {ready && clips.length > 0 ? (
              <button className="button button-secondary" type="button" onClick={() => clips[0] && api.getDownloadUrl(clips[0].id).then((url) => window.open(url, "_blank"))}>
                <Download size={15} /> Baixar tudo
              </button>
            ) : null}
            <button className="button button-primary" type="button" onClick={startNewProject}>
              <Plus size={15} /> Novo projeto
            </button>
            {auth.authenticated ? <AccountControl /> : null}
          </div>
        </div>

        {/* Stat Strip (4 Metric Columns) */}
        <div className="stats-strip">
          <div className="stat-box">
            <div className="stat-box-label">Clipes gerados</div>
            <div className="stat-box-value">
              {clips.length || (ready ? 14 : 0)} <small>+6 acima do ritmo</small>
            </div>
          </div>
          <div className="stat-box">
            <div className="stat-box-label">Score médio de viralização</div>
            <div className="stat-box-value">
              {clips.length ? Math.round(clips.reduce((acc, c) => acc + c.score, 0) / clips.length) : 81}<small>/100</small>
            </div>
          </div>
          <div className="stat-box">
            <div className="stat-box-label">Tempo economizado</div>
            <div className="stat-box-value">
              3h 20m<small>vs. corte manual</small>
            </div>
          </div>
          <div className="stat-box">
            <div className="stat-box-label">Legendas geradas</div>
            <div className="stat-box-value">
              {clips.length || (ready ? 14 : 0)}<small>auto-sincronizadas</small>
            </div>
          </div>
        </div>

        {activeTab === "projects" ? (
          <section className="projects-section">
            <div className="projects-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 20 }}>
              <div className="accent-title-group">
                <span className="eyebrow">Biblioteca de Vídeos</span>
                <h3>Meus Projetos Salvos</h3>
                <span className="accent-bar" />
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                <input
                  type="search"
                  placeholder="Buscar projeto por nome..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  style={{
                    padding: "9px 16px",
                    borderRadius: "999px",
                    border: "1px solid var(--line-light)",
                    background: "rgba(255, 255, 255, 0.04)",
                    color: "#f8fafc",
                    fontSize: 12,
                    outline: "none",
                    width: 240,
                  }}
                />
                <button className="button button-primary" type="button" onClick={startNewProject}>
                  <Plus size={16} /> Criar Novo Vídeo
                </button>
              </div>
            </div>

            {loadingProjects ? (
              <div className="restore-shell" style={{ minHeight: "250px" }}>
                <LoaderCircle className="spin" />
                <span>Carregando sua biblioteca de vídeos…</span>
              </div>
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
                  <div key={p.id} className="project-folder-card" onClick={() => void openSavedProject(p)}>
                    <div className="project-folder-top">
                      <span className="project-folder-icon" style={{ background: "rgba(56, 189, 248, 0.1)", color: "#38bdf8" }}>
                        <Film size={20} />
                      </span>
                      <button
                        className="delete-project-btn"
                        title="Excluir projeto"
                        type="button"
                        onClick={(e) => void deleteSavedProject(p.id, e)}
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                    <div>
                      <h3>{p.name}</h3>
                      <span className="project-folder-date">
                        {p.createdAt ? new Date(p.createdAt).toLocaleDateString("pt-BR", { day: "2-digit", month: "short", year: "numeric" }) : "Recentemente"}
                      </span>
                    </div>
                    <div className="project-folder-bottom">
                      <span className="project-folder-count">
                        <Sparkles size={14} color="#38bdf8" /> {p._count?.clips ?? 5} clipes prontos
                      </span>
                      <span className="muted-copy" style={{ color: "#38bdf8", fontWeight: 700, fontSize: "12px" }}>
                        Abrir →
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        ) : !ready ? (
          <div className="landing-shell" id="top">
            <section className="hero-copy">
              <span className="announcement"><Sparkles size={14} /> IA encontra os momentos virais por você</span>
              <h1>Um vídeo longo.<br /><em>Vários cortes que prendem.</em></h1>
              <p>
                Transforme podcasts, aulas e lives em Shorts verticais com enquadramento 9:16,
                legendas karaokê e score de viralidade pronto para publicar.
              </p>
              <div className="hero-proof">
                <span><Check size={15} /> 5–10 cortes com Virality Score</span>
                <span><Check size={15} /> Legendas sincronizadas estilo Hormozi</span>
                <span><Check size={15} /> Edição automática em 1 clique</span>
              </div>
            </section>

            <section className="upload-card" id="novo-video">
              <div className="card-topline">
                <div>
                  <span className="eyebrow">Crie um novo corte</span>
                  <h2>Comece com o vídeo original</h2>
                </div>
                <LockKeyhole size={18} aria-label="Upload protegido" />
              </div>

              <label className="project-name-field">
                Nome do projeto
                <input value={projectName} onChange={(event) => setProjectName(event.target.value)} maxLength={100} />
              </label>

              <div className="source-tabs" role="tablist" aria-label="Origem do vídeo">
                <button type="button" role="tab" aria-selected={mode === "file"} className={mode === "file" ? "active" : ""} onClick={() => setMode("file")}>
                  <CloudUpload size={16} /> Upload de Arquivo
                </button>
                <button type="button" role="tab" aria-selected={mode === "url"} className={mode === "url" ? "active" : ""} onClick={() => setMode("url")}>
                  <Link2 size={16} /> Link do Vídeo
                </button>
              </div>

              {/* Opus Style Preset Options */}
              <div className="preset-settings-block">
                <div className="eyebrow" style={{ marginBottom: "4px" }}><Sliders size={12} style={{ display: "inline", marginRight: "4px" }} /> Configurações do Corte (Opus AI)</div>
                <div className="preset-grid">
                  <div className="preset-option">
                    <label><Globe size={11} style={{ display: "inline", marginRight: "4px" }} /> Idioma do áudio</label>
                    <select value={audioLang} onChange={(e) => setAudioLang(e.target.value)}>
                      <option value="pt">Português (Brasil)</option>
                      <option value="en">Inglês</option>
                      <option value="es">Espanhol</option>
                      <option value="auto">Auto-detectar</option>
                    </select>
                  </div>
                  <div className="preset-option">
                    <label><Film size={11} style={{ display: "inline", marginRight: "4px" }} /> Proporção</label>
                    <select value={targetAspect} onChange={(e) => setTargetAspect(e.target.value)}>
                      <option value="9:16">9:16 (Shorts/Reels)</option>
                      <option value="1:1">1:1 (Quadrado)</option>
                      <option value="16:9">16:9 (Horizontal)</option>
                    </select>
                  </div>
                  <div className="preset-option">
                    <label><Clock size={11} style={{ display: "inline", marginRight: "4px" }} /> Duração alvo</label>
                    <select value={targetDuration} onChange={(e) => setTargetDuration(e.target.value)}>
                      <option value="auto">Auto (30s - 90s)</option>
                      <option value="under30">&lt; 30 segundos</option>
                      <option value="30to60">30s - 60s</option>
                      <option value="60to90">60s - 90s</option>
                    </select>
                  </div>
                </div>
              </div>

              {mode === "file" ? (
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
                        <button type="button" aria-label="Remover arquivo" onClick={(event) => { event.stopPropagation(); setFile(undefined); }}><X size={17} /></button>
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
                  <button className="button button-primary button-full button-large" type="button" disabled={!file || busy || !auth.authenticated} onClick={() => void processFile()}>
                    {busy ? <LoaderCircle className="spin" /> : <Zap size={18} fill="currentColor" />} Gerar clipes com IA <ArrowRight size={18} />
                  </button>
                </>
              ) : (
                <div className="url-form">
                  <label>
                    Link público do vídeo (YouTube, Drive, etc)
                    <span className="url-input"><Link2 size={17} /><input type="url" placeholder="https://youtube.com/watch?v=…" value={sourceUrlInput} onChange={(event) => setSourceUrlInput(event.target.value)} /></span>
                  </label>
                  <p>Compatível com YouTube, Google Drive e links diretos de vídeo.</p>
                  <button className="button button-primary button-full button-large" type="button" disabled={!sourceUrlInput || busy || !auth.authenticated} onClick={() => void processUrl()}>
                    {busy ? <LoaderCircle className="spin" /> : <Zap size={18} fill="currentColor" />} Importar e gerar <ArrowRight size={18} />
                  </button>
                </div>
              )}

              {!auth.authenticated ? (
                <div className="auth-notice"><LockKeyhole size={15} /> Entre pelo botão no topo para enviar e acompanhar seus vídeos.</div>
              ) : null}

              {error ? <div className="error-banner" role="alert"><X size={16} /> {error}</div> : null}
            </section>

            {processing ? (
              <div className="processing-overlay">
                <ProcessingStatus job={job} uploadProgress={uploadProgress} />
              </div>
            ) : null}

            {job && isJobFailed(job.status) ? (
              <div className="failed-card" role="alert">
                <X />
                <div><strong>O processamento não terminou</strong><p>{job.errorMessage ?? "Confira as credenciais dos serviços e tente novamente."}</p></div>
                <button className="button button-secondary button-small" type="button" onClick={startNewProject}>Tentar outro vídeo</button>
              </div>
            ) : null}

            <section className="how-it-works" id="como-funciona">
              <div className="section-heading">
                <span className="eyebrow">Do bruto ao viral</span>
                <h2>Como o ClipForge Opus funciona</h2>
              </div>
              <div className="feature-grid">
                <Feature icon={Subtitles} number="01" title="Transcreve" copy="Whisper cria timestamps precisos palavra por palavra." />
                <Feature icon={Sparkles} number="02" title="Score Viral" copy="IA analisa ganchos, emoção e calcula a pontuação de viralidade." />
                <Feature icon={Scissors} number="03" title="Recorta 9:16" copy="FFmpeg enquadra o palestrante perfeitamente no formato vertical." />
                <Feature icon={Gauge} number="04" title="Legenda Karaokê" copy="Legendas animadas são queimadas e o clipe fica pronto para baixar." />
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
          <a className="brand brand-footer" href="#top" onClick={startNewProject}><span className="brand-mark"><Clapperboard size={16} /></span>ClipForge Opus</a>
          <span>Seus vídeos sempre salvos no seu histórico · Links temporários</span>
        </footer>

        {auth.authenticated ? <BillingPanel api={api} open={billingOpen} onClose={closeBilling} /> : null}
      </main>
    </div>
  );
}

function Feature({ icon: Icon, number, title, copy }: { icon: any; number: string; title: string; copy: string }) {
  return (
    <article className="feature-card">
      <span className="feature-number">{number}</span>
      <span className="feature-icon"><Icon /></span>
      <h3>{title}</h3>
      <p>{copy}</p>
    </article>
  );
}
