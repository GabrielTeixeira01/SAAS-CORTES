"use client";

import { Check, FileVideo2, Scissors, Sparkles, Subtitles, WandSparkles, Zap } from "lucide-react";

import type { ProcessingJob } from "@/lib/types";

const stages = [
  { label: "Preparando vídeo", threshold: 5, icon: FileVideo2 },
  { label: "Transcrevendo fala", threshold: 15, icon: Subtitles },
  { label: "Encontrando momentos", threshold: 38, icon: Sparkles },
  { label: "Criando cortes", threshold: 52, icon: Scissors },
  { label: "Renderizando clipes", threshold: 65, icon: WandSparkles },
];

function currentMessage(job: ProcessingJob) {
  if (job.stage) return job.stage;
  const current = [...stages].reverse().find((item) => job.progress >= item.threshold);
  return current?.label ?? "Aguardando um worker disponível";
}

export function ProcessingStatus({ job, uploadProgress }: { job?: ProcessingJob; uploadProgress?: number }) {
  const progress = job?.progress ?? uploadProgress ?? 0;
  const displayProgress = Math.max(0, Math.min(100, progress));
  const elapsedLabel = job ? "Em processamento" : "Enviando arquivo";

  return (
    <section className="processing-card" aria-live="polite">
      {/* Header */}
      <div className="processing-heading">
        <div>
          <span className="eyebrow" style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <Zap size={10} />
            Pipeline em andamento
          </span>
          <h2>{job ? currentMessage(job) : "Enviando seu vídeo"}</h2>
        </div>
        <div style={{ textAlign: "right" }}>
          <strong style={{ fontSize: 36, letterSpacing: "-0.04em", lineHeight: 1 }}>
            {displayProgress}
            <span style={{ fontSize: 16, fontWeight: 500, color: "var(--muted)" }}>%</span>
          </strong>
          <p style={{ fontSize: 10, color: "var(--muted)", marginTop: 3 }}>{elapsedLabel}</p>
        </div>
      </div>

      {/* Progress Bar */}
      <div
        className="progress-track"
        role="progressbar"
        aria-label="Progresso do processamento"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={displayProgress}
        style={{ margin: "18px 0 22px" }}
      >
        <span style={{ width: `${displayProgress}%` }} />
      </div>

      {/* Stages */}
      <div className="stage-grid">
        {stages.map(({ label, threshold, icon: Icon }, index) => {
          const complete = displayProgress >= (stages[index + 1]?.threshold ?? 100);
          const active = displayProgress >= threshold && !complete;
          return (
            <div className={`stage ${complete ? "stage-complete" : ""} ${active ? "stage-active" : ""}`} key={label}>
              <span className="stage-icon">
                {complete ? <Check size={14} strokeWidth={2.5} /> : <Icon size={14} />}
              </span>
              <span style={{ lineHeight: 1.35 }}>{label}</span>
            </div>
          );
        })}
      </div>

      {/* Footer note */}
      <div
        style={{
          marginTop: 22,
          padding: "10px 14px",
          borderRadius: 10,
          background: "rgba(124, 58, 237, 0.06)",
          border: "1px solid rgba(168, 85, 247, 0.14)",
          display: "flex",
          alignItems: "center",
          gap: 8,
          color: "var(--muted)",
          fontSize: 11,
        }}
      >
        <span style={{ fontSize: 14 }}>💡</span>
        <span>
          Pode fechar esta aba — o processamento continua no worker e o status fica salvo
          automaticamente na sua biblioteca de projetos.
        </span>
      </div>
    </section>
  );
}
