# ClipForge AI

[Português](README.md) · [English](README.en.md)

<p align="center">
  <strong>Transforme vídeos longos em clipes verticais prontos para revisar e publicar.</strong>
</p>

<p align="center">
  <a href="https://github.com/GabrielTeixeira01/SAAS-CORTES/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/GabrielTeixeira01/SAAS-CORTES/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/GabrielTeixeira01/SAAS-CORTES/actions/workflows/security.yml"><img alt="CodeQL" src="https://github.com/GabrielTeixeira01/SAAS-CORTES/actions/workflows/security.yml/badge.svg?branch=main"></a>
</p>

ClipForge é um MVP de SaaS para transformar vídeos longos em cortes verticais 9:16. A aplicação recebe um arquivo ou link, transcreve o áudio, sugere momentos com IA e renderiza clipes com legendas. O usuário acompanha o processamento e pode ajustar os cortes antes de exportar.

> Projeto de portfólio em evolução. O repositório documenta arquitetura, setup e decisões técnicas. O processamento completo depende de credenciais de IA, armazenamento e e-mail; não há demo pública configurada aqui.

## Visão do produto

![Tela de envio de vídeo do ClipForge](apps/web/public/workflow-current-upload.png)

<details>
  <summary>Ver o processamento e os resultados</summary>

  <p><img src="apps/web/public/workflow-current-processing.png" alt="Acompanhamento das etapas de processamento" width="100%"></p>
  <p><img src="apps/web/public/workflow-current-results.png" alt="Biblioteca de cortes verticais gerados" width="100%"></p>
</details>

## O que está implementado

- Upload direto para Cloudflare R2 ou MinIO com URLs assinadas e multipart.
- Ingestão de links HTTPS e fontes compatíveis com o worker.
- Fila assíncrona BullMQ com progresso persistido, retries e recuperação de jobs.
- Transcrição local com faster-whisper e timestamps por palavra.
- Seleção editorial estruturada por LLM, validada antes de criar cortes.
- Renderização vertical com FFmpeg, legendas ASS estilo karaokê e opções de reenquadramento.
- Dashboard para acompanhar tarefas, revisar cortes, ajustar o enquadramento e exportar novas versões.
- Autenticação, projetos isolados por usuário, créditos e integração opcional com Stripe.

## Arquitetura

A API valida e agenda o trabalho; o worker executa o pipeline de mídia em segundo plano. PostgreSQL guarda o estado durável, Redis entrega os jobs e o storage recebe arquivos e resultados.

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

### Decisões técnicas em destaque

- **Processamento fora da API:** tarefas de mídia não ocupam uma requisição HTTP longa.
- **Estado recuperável:** o banco é a fonte de verdade dos jobs; a fila cuida da entrega e das tentativas.
- **Uploads escaláveis:** o navegador envia arquivos diretamente ao storage, sem fazer a API intermediar os bytes.
- **Limites de domínio:** acesso a projetos é filtrado pelo usuário e URLs externas são validadas antes do download.
- **Cobrança auditável:** créditos usam transações idempotentes e webhooks do Stripe são deduplicados.

## Stack

| Camada | Tecnologias |
| --- | --- |
| Interface | Next.js, React, TypeScript |
| API | Fastify, TypeScript, Zod |
| Jobs | Redis, BullMQ |
| Dados | PostgreSQL, Prisma |
| Mídia | Python, faster-whisper, yt-dlp, FFmpeg, libass |
| IA | Ollama Cloud; opção de provedor alternativo via configuração |
| Armazenamento | Cloudflare R2 ou MinIO |
| Deploy | Docker e Railway |

## Executar localmente

### Requisitos

- Node.js 22.9 ou superior e npm.
- Docker com Docker Compose.
- Python 3.11 e FFmpeg/ffprobe disponíveis para executar o worker de mídia localmente.

### Inicialização

No PowerShell, na raiz do repositório:

```powershell
npm ci
Copy-Item .env.example .env
python -m pip install -r apps/worker/requirements.txt
docker compose up -d
```

Edite o arquivo **.env** e configure pelo menos um provedor de IA. Para usar o login por código de e-mail, configure também um provedor de e-mail. Mantenha credenciais reais apenas no arquivo local ou no gerenciador de segredos do deploy.

No Windows, ajuste **PYTHON_PATH** para **python** no arquivo **.env** se o comando **python3** não estiver disponível.

```powershell
npm run db:migrate
npm run dev
```

Abra [http://localhost:3000](http://localhost:3000). As instruções detalhadas de autenticação, storage e produção estão em [docs/deployment.md](docs/deployment.md) e [docs/authentication.md](docs/authentication.md). As variáveis disponíveis e seus valores locais de exemplo estão em [.env.example](.env.example).

## Qualidade e segurança

O GitHub Actions executa lint, typecheck, testes, build, auditoria de dependências e builds das imagens Docker. O CodeQL analisa o código JavaScript/TypeScript. Os workflows ficam em [.github/workflows](.github/workflows).

Comandos de qualidade:

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

## Onde explorar o código

- [Pipeline do worker](apps/worker/src/pipeline.ts) — coordenação das etapas de processamento.
- [API e rotas](apps/api/src/routes) — autenticação, projetos, uploads, jobs, clipes e billing.
- [Renderização e legendas](packages/video/src) — FFmpeg, enquadramento e geração de ASS.
- [Schema do banco](packages/database/prisma/schema.prisma) — entidades, relações e índices.
- [Documentação da arquitetura](docs/architecture.md)
- [Documentação da API](docs/api.md)
- [Detalhes do pipeline de vídeo](docs/pipeline.md)
- [Deploy e operação](docs/deployment.md)
- [Créditos e billing](docs/credits-and-billing.md)

## Escopo atual

O projeto cobre o fluxo de ingestão, processamento e exportação, mas ainda depende de serviços externos configurados pelo operador. O acesso a modelos de IA, e-mail, storage e cobrança pode gerar custos próprios. Downloads de plataformas também dependem das regras e da disponibilidade de cada fonte.
