# ClipForge AI

[Português](README.md) · [English](README.en.md)

<p align="center">
  <strong>Turn long-form videos into vertical clips ready for review and export.</strong>
</p>

<p align="center">
  <a href="https://github.com/GabrielTeixeira01/SAAS-CORTES/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/GabrielTeixeira01/SAAS-CORTES/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/GabrielTeixeira01/SAAS-CORTES/actions/workflows/security.yml"><img alt="CodeQL" src="https://github.com/GabrielTeixeira01/SAAS-CORTES/actions/workflows/security.yml/badge.svg?branch=main"></a>
</p>

ClipForge is an evolving SaaS MVP that turns long-form videos into 9:16 clips. It accepts a file or video link, transcribes the audio, asks an LLM to suggest highlights, and renders captioned clips. Users can monitor jobs, review results, adjust framing, and export new versions.

> Portfolio project. The repository includes setup instructions, architecture notes, and implementation details. Full processing requires configured AI, storage, and email credentials. No public demo is currently configured.

## Product walkthrough

![ClipForge upload screen](apps/web/public/workflow-current-upload.png)

<details>
  <summary>See processing and generated clips</summary>

  <p><img src="apps/web/public/workflow-current-processing.png" alt="Processing progress screen" width="100%"></p>
  <p><img src="apps/web/public/workflow-current-results.png" alt="Generated vertical clips" width="100%"></p>
</details>

## Features

- Direct uploads to Cloudflare R2 or MinIO using signed URLs and multipart upload.
- HTTPS link ingestion and supported sources in the worker.
- Background processing with BullMQ, persisted progress, retries, and job recovery.
- Local speech-to-text with faster-whisper and word-level timestamps.
- Structured LLM highlight selection validated before clip creation.
- FFmpeg rendering in vertical format with ASS karaoke-style captions and framing options.
- Dashboard for monitoring jobs, reviewing clips, adjusting framing, and exporting revisions.
- Authentication, per-user project isolation, credits, and optional Stripe billing.

## Architecture

The API validates work and enqueues it. A separate worker runs the media pipeline. PostgreSQL stores durable state, Redis delivers jobs, and object storage holds source and output files.

```mermaid
flowchart LR
  Browser[Next.js dashboard] -->|API requests| API[Fastify API]
  API --> DB[(PostgreSQL + Prisma)]
  API -->|enqueue| Queue[(Redis + BullMQ)]
  API -->|signed upload URL| Browser
  Browser -->|direct upload| Storage[(R2 / MinIO)]
  Queue --> Worker[Node.js worker]
  Worker --> Source[URL / yt-dlp]
  Worker --> Whisper[faster-whisper]
  Worker --> LLM[Ollama Cloud]
  Worker --> FFmpeg[FFmpeg + libass]
  Worker -->|source and clips| Storage
  Worker -->|job state and progress| DB
  Browser -->|polling| API
```

## Tech stack

| Layer | Technologies |
| --- | --- |
| Web | Next.js, React, TypeScript |
| API | Fastify, TypeScript, Zod |
| Jobs | Redis, BullMQ |
| Data | PostgreSQL, Prisma |
| Media | Python, faster-whisper, yt-dlp, FFmpeg, libass |
| AI | Ollama Cloud, with provider configuration for alternatives |
| Storage | Cloudflare R2 or MinIO |
| Deployment | Docker and Railway |

## Run locally

Requirements: Node.js 22.9+, npm, Docker Compose, Python 3.11, and FFmpeg/ffprobe for the local media worker.

From PowerShell at the repository root:

```powershell
npm ci
Copy-Item .env.example .env
python -m pip install -r apps/worker/requirements.txt
docker compose up -d
```

Configure an AI provider in **.env**. Email sign-in also needs a configured email provider.
On Windows, set **PYTHON_PATH** to **python** in **.env** if **python3** is not available.

```powershell
npm run db:migrate
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). See [deployment](docs/deployment.md), [authentication](docs/authentication.md), and [.env.example](.env.example) for configuration details.

## Quality and security

GitHub Actions runs lint, type checking, automated tests, builds, dependency auditing, and Docker image builds. CodeQL analyzes the JavaScript/TypeScript code. See [.github/workflows](.github/workflows).

## Code tour

- [Worker pipeline](apps/worker/src/pipeline.ts)
- [API routes](apps/api/src/routes)
- [Video rendering and captions](packages/video/src)
- [Prisma schema](packages/database/prisma/schema.prisma)
- [Architecture](docs/architecture.md)
- [API reference](docs/api.md)
- [Video pipeline](docs/pipeline.md)

## Project scope

This project covers ingestion, processing, and export, with external services configured by the operator. AI, email, storage, billing, and source availability may involve separate costs and provider-specific constraints.
