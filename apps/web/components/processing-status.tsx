"use client";

import { Check, FileVideo2, Scissors, Sparkles, Subtitles, WandSparkles } from "lucide-react";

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

  return (
    <section className="processing-card" aria-live="polite">
      <div className="processing-heading">
        <div>
          <span className="eyebrow">Pipeline em andamento</span>
          <h2>{job ? currentMessage(job) : "Enviando seu vídeo"}</h2>
        </div>
        <strong>{displayProgress}%</strong>
      </div>

      <div
        className="progress-track"
        role="progressbar"
        aria-label="Progresso do processamento"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={displayProgress}
      >
        <span style={{ width: `${displayProgress}%` }} />
      </div>

      <div className="stage-grid">
        {stages.map(({ label, threshold, icon: Icon }, index) => {
          const complete = displayProgress >= (stages[index + 1]?.threshold ?? 100);
          const active = displayProgress >= threshold && !complete;
          return (
            <div className={`stage ${complete ? "stage-complete" : ""} ${active ? "stage-active" : ""}`} key={label}>
              <span className="stage-icon">{complete ? <Check size={15} /> : <Icon size={15} />}</span>
              <span>{label}</span>
            </div>
          );
        })}
      </div>

      <p className="processing-note">
        Pode fechar esta aba: o processamento continua no worker e o status fica salvo.
      </p>
    </section>
  );
}
