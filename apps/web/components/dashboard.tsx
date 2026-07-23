"use client";

import {
  ArrowRight,
  Check,
  Clapperboard,
  CloudUpload,
  CreditCard,
  FileVideo2,
  Gauge,
  Link2,
  LoaderCircle,
  LockKeyhole,
  Scissors,
  Sparkles,
  Subtitles,
  X,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ApiClient } from "@/lib/api";
import { formatBytes, isJobComplete, isJobFailed } from "@/lib/format";
import type { Clip, ProcessingJob, Project, Video } from "@/lib/types";
import { BillingPanel } from "./billing-panel";
import { ClipCard } from "./clip-card";
import { ProcessingStatus } from "./processing-status";
import { AccountControl, useSessionAuth } from "./providers";
import { VideoTimeline } from "./video-timeline";

type InputMode = "file" | "url";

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
  const [mode, setMode] = useState<InputMode>("file");
  const [projectName, setProjectName] = useState("Novo episódio");
  const [sourceUrlInput, setSourceUrlInput] = useState("");
  const [file, setFile] = useState<File>();
  const [dragging, setDragging] = useState(false);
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
  const jobId = job?.id;
  const jobStatus = job?.status;
  const closeBilling = useCallback(() => setBillingOpen(false), []);

  const refreshClips = useCallback(async () => {
    if (!project) return;
    setClips(await api.listClips(project.id));
  }, [api, project]);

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
  }

  if (restoring) {
    return (
      <main>
        <header className="topbar">
          <span className="brand"><span className="brand-mark"><Clapperboard size={19} /></span><span>ClipForge</span><small>MVP</small></span>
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
    <main>
      <header className="topbar">
        <a className="brand" href="#top" aria-label="ClipForge, início">
          <span className="brand-mark"><Clapperboard size={19} /></span>
          <span>ClipForge</span>
          <small>MVP</small>
        </a>
        <nav aria-label="Navegação principal">
          <a href="#novo-video">Novo vídeo</a>
          <a href="#como-funciona">Como funciona</a>
        </nav>
        <div className="topbar-actions">
          {auth.authenticated ? (
            <button className="button button-ghost button-small billing-trigger" type="button" onClick={() => setBillingOpen(true)}>
              <CreditCard size={15} /> Planos
            </button>
          ) : null}
          <AccountControl />
        </div>
      </header>

      {!ready ? (
        <div className="landing-shell" id="top">
          <section className="hero-copy">
            <span className="announcement"><Sparkles size={14} /> IA encontra os melhores momentos por você</span>
            <h1>Um vídeo longo.<br /><em>Vários cortes que prendem.</em></h1>
            <p>
              Transforme podcasts, aulas e lives em Shorts verticais com recorte 9:16,
              legendas karaokê e timing pronto para publicar.
            </p>
            <div className="hero-proof">
              <span><Check size={15} /> 5–10 cortes por vídeo</span>
              <span><Check size={15} /> Legendas sincronizadas</span>
              <span><Check size={15} /> Sem edição manual</span>
            </div>
          </section>

          <section className="upload-card" id="novo-video">
            <div className="card-topline">
              <div>
                <span className="eyebrow">Crie seu primeiro projeto</span>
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
                <CloudUpload size={16} /> Upload
              </button>
              <button type="button" role="tab" aria-selected={mode === "url"} className={mode === "url" ? "active" : ""} onClick={() => setMode("url")}>
                <Link2 size={16} /> Link do vídeo
              </button>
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
                  {busy ? <LoaderCircle className="spin" /> : <Zap size={18} fill="currentColor" />} Gerar clipes <ArrowRight size={18} />
                </button>
              </>
            ) : (
              <div className="url-form">
                <label>
                  Link público do vídeo
                  <span className="url-input"><Link2 size={17} /><input type="url" placeholder="https://youtube.com/watch?v=…" value={sourceUrlInput} onChange={(event) => setSourceUrlInput(event.target.value)} /></span>
                </label>
                <p>Compatível com YouTube e links diretos para arquivos de vídeo.</p>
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
              <span className="eyebrow">Do bruto ao publicável</span>
              <h2>Um pipeline, quatro etapas</h2>
            </div>
            <div className="feature-grid">
              <Feature icon={Subtitles} number="01" title="Transcreve" copy="Whisper cria timestamps precisos para cada palavra." />
              <Feature icon={Sparkles} number="02" title="Encontra" copy="Claude pontua ganchos, emoção e ideias completas." />
              <Feature icon={Scissors} number="03" title="Recorta" copy="FFmpeg converte cada momento para o formato 9:16." />
              <Feature icon={Gauge} number="04" title="Finaliza" copy="Legendas karaokê são queimadas e o clipe fica pronto." />
            </div>
          </section>
        </div>
      ) : (
        <div className="workspace-shell">
          <div className="workspace-heading">
            <div>
              <span className="eyebrow">Projeto processado</span>
              <h1>{project?.name}</h1>
              <p>{clips.length} clipes verticais encontrados e renderizados.</p>
            </div>
            <button className="button button-secondary" type="button" onClick={startNewProject}>
              <CloudUpload size={16} /> Novo vídeo
            </button>
          </div>

          {error ? <div className="error-banner" role="alert"><X size={16} /> {error}</div> : null}
          <VideoTimeline sourceUrl={sourceUrl} clips={clips} durationMs={video?.durationMs ?? durationMs} onDuration={setDurationMs} />

          <section className="clips-section">
            <div className="section-heading section-heading-inline">
              <div><span className="eyebrow">Seleção da IA</span><h2>Clipes prontos para publicar</h2></div>
              <span className="muted-copy">Ordenados por potencial viral</span>
            </div>
            <div className="clips-grid">
              {clips.map((clip, index) => (
                <ClipCard key={clip.id} clip={clip} index={index} durationMs={video?.durationMs ?? durationMs} api={api} onUpdated={refreshClips} />
              ))}
            </div>
          </section>
        </div>
      )}

      <footer>
        <a className="brand brand-footer" href="#top"><span className="brand-mark"><Clapperboard size={16} /></span>ClipForge</a>
        <span>Vídeo longo entra. Conteúdo curto sai.</span>
        <span>Processamento seguro · URLs temporárias</span>
      </footer>

      {auth.authenticated ? <BillingPanel api={api} open={billingOpen} onClose={closeBilling} /> : null}
    </main>
  );
}

function Feature({ icon: Icon, number, title, copy }: { icon: typeof Subtitles; number: string; title: string; copy: string }) {
  return (
    <article className="feature-card">
      <span className="feature-number">{number}</span>
      <span className="feature-icon"><Icon /></span>
      <h3>{title}</h3>
      <p>{copy}</p>
    </article>
  );
}
