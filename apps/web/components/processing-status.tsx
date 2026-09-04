"use client";

import {
  Check,
  FileVideo2,
  Lightbulb,
  LoaderCircle,
  Scissors,
  Sparkles,
  Subtitles,
  WandSparkles,
  Zap,
} from "lucide-react";

import type { ProcessingJob } from "@/lib/types";

const stages = [
  { label: "Preparando", threshold: 0, icon: FileVideo2 },
  { label: "Transcrição", threshold: 15, icon: Subtitles },
  { label: "Análise da IA", threshold: 38, icon: Sparkles },
  { label: "Criando cortes", threshold: 52, icon: Scissors },
  { label: "Renderização", threshold: 65, icon: WandSparkles },
];

const stageMessages: Record<string, string> = {
  QUEUED: "Na fila de processamento",
  DOWNLOADING: "Baixando o vídeo de origem",
  DOWNLOADING_SOURCE: "Baixando o vídeo de origem",
  PROBING_VIDEO: "Validando áudio e imagem",
  EXTRACTING_AUDIO: "Preparando o áudio",
  TRANSCRIBING: "Transcrevendo a fala",
  ANALYZING: "Encontrando os melhores momentos",
  ANALYZING_TRANSCRIPT: "Encontrando os melhores momentos",
  PREPARING_CLIPS: "Preparando os cortes",
  GENERATING_SUBTITLES: "Criando as legendas",
  RENDERING: "Renderizando os clipes",
  RENDERING_CLIPS: "Renderizando os clipes",
  UPLOADING: "Salvando os resultados",
  UPLOADING_OUTPUTS: "Salvando os resultados",
  FINALIZING: "Finalizando o projeto",
};

function currentMessage(job: ProcessingJob) {
  if (job.status === "RETRYING") return "Tentando conectar novamente";
  if (job.status === "QUEUED" && job.progress === 0) {
    return job.queuePosition
      ? `Na fila · posição ${job.queuePosition}`
      : "Aguardando processador disponível";
  }
  if (job.stage) return stageMessages[job.stage] ?? job.stage;
  const current = [...stages]
    .reverse()
    .find((item) => job.progress >= item.threshold);
  return current?.label ?? "Aguardando um worker disponível";
}

function formatEstimatedWait(seconds?: number | null) {
  if (seconds === null || seconds === undefined) return null;
  if (seconds < 60) return "menos de 1 minuto";
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `cerca de ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return remainingMinutes
    ? `cerca de ${hours}h ${remainingMinutes}min`
    : `cerca de ${hours}h`;
}

export function ProcessingStatus({
  job,
  uploadProgress,
  preview,
}: {
  job?: ProcessingJob;
  uploadProgress?: number;
  preview?: { kind: "image" | "video"; source: string };
}) {
  const progress = job?.progress ?? uploadProgress ?? 0;
  const displayProgress = Math.max(0, Math.min(100, progress));
  const estimatedWait = formatEstimatedWait(job?.estimatedWaitSeconds);
  const elapsedLabel =
    job?.status === "QUEUED"
      ? `Seu vídeo está na fila${estimatedWait ? ` · espera estimada: ${estimatedWait}` : ""}`
      : job?.status === "RETRYING"
        ? "A origem do vídeo não respondeu; nova tentativa em andamento"
        : job
          ? "Em processamento"
          : "Enviando arquivo";
  const activeStageIndex =
    displayProgress >= 100
      ? stages.length
      : Math.max(
          0,
          stages.reduce(
            (found, stage, index) =>
              displayProgress >= stage.threshold ? index : found,
            -1,
          ),
        );
  const isLoadingVideo =
    !job ||
    job.status === "QUEUED" ||
    ["DOWNLOADING", "DOWNLOADING_SOURCE", "PROBING_VIDEO"].includes(
      job.stage ?? "",
    );

  return (
    <section className="processing-card" aria-live="polite">
      <div
        className={`processing-preview ${isLoadingVideo ? "is-loading-video" : ""}`}
      >
        {preview?.kind === "image" ? (
          <div
            className="processing-preview-image"
            role="img"
            aria-label="Miniatura do vídeo em processamento"
            style={{ backgroundImage: `url("${preview.source}")` }}
          />
        ) : null}
        {preview?.kind === "video" ? (
          <video
            src={preview.source}
            muted
            playsInline
            preload="metadata"
            aria-label="Miniatura do vídeo em processamento"
            onLoadedMetadata={(event) => {
              if (event.currentTarget.duration > 0.2)
                event.currentTarget.currentTime = 0.1;
            }}
          />
        ) : null}
        {!preview ? (
          <span className="processing-preview-placeholder">
            <FileVideo2 size={38} />
          </span>
        ) : null}
        <div className="processing-preview-overlay" />
        {isLoadingVideo ? (
          <div
            className="processing-video-loader"
            role="status"
            aria-label="Carregando vídeo"
          >
            <span className="processing-video-loader-icon">
              <LoaderCircle size={17} />
            </span>
            <span>Carregando vídeo</span>
            <span className="processing-video-loader-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          </div>
        ) : null}
        <div className="processing-preview-badge">
          <LoaderCircle className="spin" size={15} />
          <strong>{displayProgress}%</strong>
        </div>
      </div>

      <div className="processing-content">
        <header className="processing-heading">
          <div>
            <span className="processing-kicker">
              <Zap size={11} /> Pipeline em andamento
            </span>
            <h2>{job ? currentMessage(job) : "Enviando seu vídeo"}</h2>
            <p>{elapsedLabel}. Você pode continuar navegando.</p>
          </div>
          <strong className="processing-percentage">
            {displayProgress}
            <span>%</span>
          </strong>
        </header>

        <div
          className={`progress-track ${displayProgress <= 2 ? "is-indeterminate" : ""}`}
          role="progressbar"
          aria-label="Progresso do processamento"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={displayProgress}
        >
          <span style={{ width: `${displayProgress}%` }} />
        </div>

        <div className="stage-grid">
          {stages.map(({ label, icon: Icon }, index) => {
            const complete = index < activeStageIndex || displayProgress >= 100;
            const active = index === activeStageIndex && displayProgress < 100;
            return (
              <div
                className={`stage ${complete ? "stage-complete" : ""} ${active ? "stage-active" : ""}`}
                key={label}
                aria-current={active ? "step" : undefined}
              >
                <span className="stage-icon">
                  {complete ? (
                    <Check size={14} strokeWidth={2.5} />
                  ) : active ? (
                    <LoaderCircle className="spin stage-spinner" size={14} />
                  ) : (
                    <Icon size={14} />
                  )}
                </span>
                <span>{label}</span>
              </div>
            );
          })}
        </div>
      </div>

      <div className="processing-note">
        <Lightbulb size={16} />
        <span>
          Você pode fechar esta aba. O processamento continua e fica salvo em
          Projetos.
        </span>
      </div>
    </section>
  );
}
