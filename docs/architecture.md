# Arquitetura e modelo de dados

O monorepo mantém o runtime web separado do runtime pesado. A API nunca executa FFmpeg no ciclo de uma requisição: ela valida, persiste e publica uma mensagem curta na fila. Um ou mais workers podem escalar independentemente.

```mermaid
flowchart LR
  B[Browser / Next.js] -->|1. pede URL assinada| A[Fastify API]
  A --> P[(PostgreSQL)]
  A -->|2. URL PUT| B
  B -->|3. upload direto| R[(Cloudflare R2)]
  B -->|4. confirma upload| A
  A -->|5. job idempotente| Q[(Redis / BullMQ)]
  Q --> W[Video worker]
  W --> R
  W --> O[faster-whisper local]
  W --> C[Ollama Cloud]
  W --> F[FFmpeg + libass]
  W --> P
  B -->|6. polling| A
  A -->|7. URL GET temporária| B
```

## Estados principais

- `Video`: `UPLOADING → QUEUED → PROCESSING → COMPLETED`, com `FAILED` e `CANCELED` terminais.
- `ProcessingJob`: `QUEUED → ACTIVE/RETRYING → COMPLETED`, com erro estruturado e progresso de 0–100.
- `Clip`: `SUGGESTED → QUEUED/RENDERING → READY`; cada nova exportação incrementa `revision` e usa outra object key.

O PostgreSQL é a fonte de verdade do status. O BullMQ é o mecanismo de entrega, não o registro definitivo da experiência do usuário. Isso evita perder histórico quando o Redis remove jobs antigos.

## Schema

| Entidade | Responsabilidade | Campos relevantes |
| --- | --- | --- |
| `User` | identidade externa | provider, provider user id, email |
| `Project` | agrupador do trabalho | owner, nome, status |
| `Video` | fonte e transcrição | origem, object key, metadados, transcript JSON, status |
| `ProcessingJob` | execução durável | tipo, stage, progress, queue id, attempts, erro, resultado |
| `Clip` | sugestão e artefato | timestamps, score, justificativa, estilo, revision, output key |
| `Plan` | catálogo comercial | preços mensal/anual e créditos mensais |
| `Subscription` | estado espelhado do Stripe | plano, ciclo, price, status, período e próxima renovação de créditos |
| `CreditWallet` | saldo atual por usuário | saldo não negativo e atualização |
| `CreditTransaction` | razão contábil auditável | débito/crédito, saldo posterior, vídeo, job e chave idempotente |
| `WebhookEvent` | deduplicação de provedores | provedor, event id, tipo e data de processamento |

O schema completo, índices e relações estão em `packages/database/prisma/schema.prisma`. Bytes ficam no R2; no banco ficam apenas chaves, metadados e JSON pesquisável. URLs assinadas nunca são persistidas porque expiram.

## Idempotência e falhas

- o ID do registro `ProcessingJob` também é usado como `jobId` do BullMQ;
- confirmar o mesmo upload novamente devolve o job existente;
- falha ao publicar na fila é persistida e o vídeo volta a um estado recuperável;
- retries usam backoff exponencial e o worker atualiza heartbeat/progresso;
- arquivos temporários vivem em diretório exclusivo por job e são removidos em `finally`;
- uma reexportação não sobrescreve silenciosamente uma revisão anterior no storage.

## Evolução para reframe inteligente

Na fase 2, um estágio anterior ao render produz `cropTrack`, uma série temporal de `{time, x, y}`. MediaPipe/OpenCV detecta rostos; diarização ou energia do áudio ajuda a escolher quem fala; uma média móvel e limites de velocidade evitam saltos. O renderer passa a usar a trilha em expressões `crop=x(t):y(t)` ou gera trechos intermediários, mantendo o resto do contrato inalterado.
