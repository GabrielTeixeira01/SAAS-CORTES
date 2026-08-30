"use client";

export function GenerationDemo() {
  return (
    <section
      className="generation-showcase generation-showcase-compact"
      aria-label="Demonstração da geração de clipes com IA"
    >
      <div className="generation-demo generation-demo-rendered">
        <video
          autoPlay
          aria-label="Demonstração da ClipForge gerando cinco cortes de um vídeo"
          className="generation-demo-rendered-video"
          loop
          muted
          playsInline
          preload="auto"
          src="/generation-demo-animation.mp4?v=argentina-cortes-v11-velocidade-normal"
        />
      </div>
    </section>
  );
}
