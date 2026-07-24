# ClipForge

MVP de um SaaS que transforma vídeos longos em clipes verticais 9:16. O usuário envia um arquivo ou link; um worker assíncrono transcreve o áudio localmente com faster-whisper, pede ao Ollama Cloud uma seleção editorial, corta e reenquadra o vídeo com FFmpeg, gera legendas `.ass` com efeito karaokê e publica os resultados no Cloudflare R2.

## O que está implementado

- upload direto para R2/MinIO com URL assinada, sem passar o arquivo pela API;
- ingestão por URL HTTPS e suporte a YouTube no worker via `yt-dlp`;
- fila BullMQ/Redis, retries e progresso persistido no PostgreSQL;
- transcrição local com faster-whisper em chunks de áudio e timestamps por palavra;
- análise estruturada dos momentos virais com Ollama Cloud, validação Zod e limites de 30–90 s;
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

### Executar sem Docker (Windows)

O ambiente nativo usa PostgreSQL, Redis e MinIO locais. Os executáveis Redis e MinIO instalados pelo `winget` são iniciados em `C:\tmp\clipforge-native`; o PostgreSQL do projeto usa a mesma pasta e a porta `5432`.

```powershell
npm run native:start
npm run db:migrate
npm run dev
```

Para parar somente os serviços nativos do projeto:

```powershell
npm run native:stop
```

O console do MinIO fica em `http://localhost:9001`. O PostgreSQL instalado anteriormente na porta `51501` permanece intacto; o projeto usa um cluster separado para não alterar dados existentes.

### Windows sem Docker

Com PostgreSQL, Redis para Windows e MinIO instalados, o projeto inicializa os serviços nativos e cria banco e bucket automaticamente:

```powershell
npm run services:start
npm run db:migrate
npm run dev
```

Os dados ficam em `%LOCALAPPDATA%\ClipForge`, fora do repositório e da pasta sincronizada pelo OneDrive. Para encerrar os serviços:

```powershell
npm run services:stop
```

Depois, abra `http://localhost:3000`. No modo local, `AUTH_MODE=dev` habilita os headers `x-dev-user-*`; o backend rejeita esse modo quando `NODE_ENV=production`.

Para o pipeline real, preencha `OLLAMA_API_KEY` e instale as dependências de `apps/worker/requirements.txt`. O MinIO local usa o console em `http://localhost:9001` e as credenciais do `.env.example`. O modelo faster-whisper é baixado na primeira transcrição e mantido no cache local.

## Qualidade

```bash
npm run typecheck
npm test
npm run build
```

Os testes unitários cobrem geração ASS, timestamps, parsing do ffprobe, o processo local de transcrição e validação/retry da resposta da Ollama. Testes de integração que chamam serviços externos e storage não rodam por padrão.

## Documentação

- [Arquitetura e banco](docs/architecture.md)
- [Endpoints da API](docs/api.md)
- [Pipeline, FFmpeg e legendas](docs/pipeline.md)
- [Prompt editorial de momentos virais](docs/prompt-viral.md)
- [Deploy e operação](docs/deployment.md)

## Limites conscientes do MVP

O reframe é central fixo; detecção de rosto e pessoa falando ficam para a fase 2. Também ficam fora desta versão templates elaborados, publicação em redes sociais e transcrição multilíngue. Links de plataformas dependem do suporte e dos termos de uso do `yt-dlp`; uma instalação pública deve informar o usuário sobre direitos autorais e limitar abuso.
