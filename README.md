# ClipForge

MVP de um SaaS que transforma vídeos longos em clipes verticais 9:16. O usuário envia um arquivo ou link; um worker assíncrono transcreve o áudio localmente com faster-whisper, pede ao Ollama Cloud uma seleção editorial, corta e reenquadra o vídeo com FFmpeg, gera legendas `.ass` com efeito karaokê e publica os resultados no Cloudflare R2.

## O que está implementado

- upload direto para R2/MinIO com URL assinada, sem passar o arquivo pela API;
- ingestão por URL HTTPS e suporte a YouTube no worker via `yt-dlp`;
- fila BullMQ/Redis, retries e progresso persistido no PostgreSQL;
- transcrição local com faster-whisper em chunks de áudio e timestamps por palavra;
- análise estruturada dos momentos virais com Ollama Cloud, validação Zod e limites de 30–90 s;
- enquadramento central, manual ou com acompanhamento de rosto, encode H.264/AAC e legendas karaokê queimadas pelo FFmpeg/libass;
- dashboard Next.js com upload, polling, player, timeline, edição dos clipes produzidos, nova renderização e download;
- autenticação Clerk em produção e identidade local explícita em desenvolvimento;
- planos Grátis, Iniciante e Pró, carteira atômica de créditos, Checkout/Portal Stripe e webhooks idempotentes;
- barreiras de admissão por usuário para uploads pendentes, jobs simultâneos e novos vídeos por dia.

## Estrutura

```text
apps/
  api/       Fastify: autenticação, projetos, uploads, jobs, clipes e billing
  web/       Next.js App Router: dashboard, geração e biblioteca de clipes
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

cd "C:\Users\ri-qu\OneDrive\Área de Trabalho\SAAs"
npm run services:start
npm run db:migrate
npm run dev

Com PostgreSQL, Redis para Windows e MinIO instalados, inicialize todo o ambiente local (serviços, migrações e aplicação) com um único comando:

```powershell
npm run start:local
```

Com os serviços ativos, valide a jornada principal usando um vídeo curto:

```powershell
npm run smoke:e2e -- "C:\caminho\video.mp4"
```

O smoke test cria duas identidades de desenvolvimento, confirma o isolamento entre contas, envia o vídeo, aguarda o processamento e valida o download de um clipe.

O comando permanece em execução enquanto a aplicação estiver ativa. Para executar cada etapa separadamente:

```powershell
npm run services:start
npm run db:migrate
npm run dev
```

Os dados ficam em `%LOCALAPPDATA%\ClipForge`, fora do repositório e da pasta sincronizada pelo OneDrive. Após interromper a aplicação com `Ctrl+C`, encerre os serviços locais com:

```powershell
npm run stop:local
```

Depois, abra `http://localhost:3000`. O projeto usa `AUTH_MODE=local` por padrão: o cadastro e o login são feitos obrigatoriamente por e-mail, as senhas são armazenadas com hash scrypt e as sessões usam um cookie `HttpOnly` cujo token é salvo no banco apenas como hash. Antes de iniciar após uma atualização, execute `npm run db:deploy`. Em produção, defina um `AUTH_JWT_SECRET` aleatório com pelo menos 32 bytes e configure `CORS_ORIGINS` com origens explícitas.

### Login com Google e marca do ClipForge

O botão **Continuar com Google** já usa o OAuth próprio da aplicação. Para ativá-lo, crie um cliente OAuth 2.0 do tipo **Aplicativo da Web** no Google Cloud Console e preencha `GOOGLE_CLIENT_ID` e `GOOGLE_CLIENT_SECRET` no `.env`.

- adicione a origem JavaScript `https://seu-dominio.com`;
- adicione a URI de redirecionamento `https://api.seu-dominio.com/v1/auth/google/callback` (localmente, `http://localhost:3333/v1/auth/google/callback`);
- em **Google Auth Platform → Branding**, use o nome **ClipForge AI** e envie a logo publicada em `https://seu-dominio.com/clipsforge-logo.png`;
- informe as URLs públicas da página inicial, política de privacidade e termos de uso.

É essa configuração de Branding do Google que faz a logo e o nome do ClipForge aparecerem na tela de consentimento do Google. A tela inicial de login do próprio produto já mostra a marca ClipForge AI.

### Metadados do YouTube

Para validar links e obter título, thumbnail e duração pela API oficial, habilite a **YouTube Data API v3** no Google Cloud, crie uma chave de API com a API restrita a esse serviço e configure `YOUTUBE_API_KEY` somente no serviço da API. Não use o prefixo `NEXT_PUBLIC_`: a chave nunca deve ser enviada ao navegador.

Essa integração usa `videos.list` apenas para metadados e disponibilidade. A API oficial não fornece o arquivo do vídeo nem elimina bloqueios aplicados ao download pela plataforma de origem.

Para o pipeline real, preencha `OLLAMA_API_KEY` e instale as dependências de `apps/worker/requirements.txt`. O MinIO local usa o console em `http://localhost:9001` e as credenciais do `.env.example`. O modelo faster-whisper é baixado na primeira transcrição e mantido no cache local.

## Qualidade

```bash
npm run typecheck
npm test
npm run build
```

Os testes unitários cobrem créditos por duração/trecho, geração ASS, timestamps, parsing do ffprobe, transcrição e validação/retry da Ollama. Os testes transacionais de créditos exigem PostgreSQL e rodam com `RUN_CREDIT_INTEGRATION_TESTS=1 npm run test -w @clipforge/database`.

## Documentação

- [Arquitetura e banco](docs/architecture.md)
- [Endpoints da API](docs/api.md)
- [Pipeline, FFmpeg e legendas](docs/pipeline.md)
- [Prompt editorial de momentos virais](docs/prompt-viral.md)
- [Deploy e operação](docs/deployment.md)
- [Planos, créditos e Stripe](docs/credits-and-billing.md)

## Limites conscientes do MVP

O acompanhamento de rosto usa detecção frontal e não identifica quem está falando; cenas complexas podem precisar de ajuste manual. Templates elaborados e publicação direta em redes sociais ficam para versões posteriores. Links de plataformas dependem do suporte e dos termos de uso do `yt-dlp`; uma instalação pública deve informar o usuário sobre direitos autorais e limitar abuso. Veja [medição de desempenho e limitações do rastreamento](docs/performance.md).
