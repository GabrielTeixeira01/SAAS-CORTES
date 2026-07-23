# ClipForge

MVP de um SaaS que transforma vídeos longos em clipes verticais 9:16. O usuário envia um arquivo ou link; um worker assíncrono transcreve o áudio, pede ao Claude uma seleção editorial, corta e reenquadra o vídeo com FFmpeg, gera legendas `.ass` com efeito karaokê e publica os resultados no Cloudflare R2.

## O que está implementado

- upload direto para R2/MinIO com URL assinada, sem passar o arquivo pela API;
- ingestão por URL HTTPS e suporte a YouTube no worker via `yt-dlp`;
- fila BullMQ/Redis, retries e progresso persistido no PostgreSQL;
- transcrição Whisper em chunks de áudio com timestamps por palavra;
- análise estruturada dos momentos virais com Claude, validação Zod e limites de 30–90 s;
- crop central 9:16, encode H.264/AAC e legendas karaokê queimadas pelo FFmpeg/libass;
- dashboard Next.js com upload, polling, player, timeline, ajuste dos cortes, estilo de legenda, reexportação e download;
- autenticação Clerk em produção e identidade local explícita em desenvolvimento;
- assinatura Stripe completa (Checkout, portal e webhook), reserva mensal de minutos e quota de storage;
- barreiras de admissão por usuário para uploads pendentes, jobs simultâneos e novos vídeos por dia.

## Estrutura

```text
apps/
  api/       Fastify: autenticação, projetos, uploads, jobs, clipes e billing
  web/       Next.js App Router: dashboard e editor de cortes
  worker/    consumidor BullMQ e orquestração do pipeline de vídeo
packages/
  database/  schema Prisma e cliente PostgreSQL
  queue/     contratos e producer BullMQ
  shared/    schemas Zod e contratos compartilhados
  storage/   cliente R2/S3, chaves e URLs assinadas
  video/     FFmpeg/ffprobe, ASS, transcrição e prompt/parser viral
docs/        arquitetura, API, pipeline, prompt e deploy
```

## Execução local

Pré-requisitos: Node.js 22.9+, FFmpeg com `libass`, PostgreSQL, Redis e um bucket S3-compatible. Para links do YouTube, instale também `yt-dlp`. O arquivo `compose.yaml` sobe PostgreSQL, Redis e MinIO; Docker é opcional se esses serviços já existirem.

```bash
cp .env.example .env
npm install
npm run db:generate
npm run db:push
npm run dev
```

Depois, abra `http://localhost:3000`. No modo local, `AUTH_MODE=dev` habilita os headers `x-dev-user-*`; o backend rejeita esse modo quando `NODE_ENV=production`.

Para o pipeline real, preencha `OPENAI_API_KEY` e `ANTHROPIC_API_KEY`. O MinIO local usa o console em `http://localhost:9001` e as credenciais do `.env.example`.

## Qualidade

```bash
npm run typecheck
npm test
npm run build
```

Os testes unitários cobrem geração ASS, timestamps, parsing do ffprobe e validação da resposta do Claude. Testes de integração que chamam IA e storage não rodam por padrão para não consumir créditos.

## Documentação

- [Arquitetura e banco](docs/architecture.md)
- [Endpoints da API](docs/api.md)
- [Pipeline, FFmpeg e legendas](docs/pipeline.md)
- [Prompt editorial do Claude](docs/prompt-viral.md)
- [Deploy e operação](docs/deployment.md)

## Limites conscientes do MVP

O reframe é central fixo; detecção de rosto e pessoa falando ficam para a fase 2. Também ficam fora desta versão templates elaborados, publicação em redes sociais e transcrição multilíngue. Links de plataformas dependem do suporte e dos termos de uso do `yt-dlp`; uma instalação pública deve informar o usuário sobre direitos autorais e limitar abuso.
