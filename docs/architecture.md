# Arquitetura e modelo de dados

O ClipForge é um monorepo que separa o runtime web do processamento pesado. A API nunca executa FFmpeg durante uma requisição: ela valida, persiste e publica uma mensagem curta na fila. API e workers podem escalar independentemente.

## Visão dos componentes

| Componente | Tecnologia | Responsabilidade |
| --- | --- | --- |
| Web | Next.js App Router | autenticação, dashboard, upload, acompanhamento e edição de clipes |
| API | Fastify | acesso, projetos, vídeos, jobs, billing e URLs assinadas |
| Worker | Node.js + Python | download, transcrição, análise editorial, render e publicação |
| Banco | PostgreSQL + Prisma | fonte de verdade para estado, usuários, créditos e auditoria |
| Fila | Redis + BullMQ | entrega, retries e concorrência dos jobs |
| Storage | Cloudflare R2 / MinIO | fontes, transcrições e clipes renderizados |
| IA | faster-whisper + Ollama Cloud | transcrição local e seleção dos melhores momentos |
| Mídia | yt-dlp + FFmpeg/libass | ingestão por URL, corte, crop 9:16, encode e legendas |

```mermaid
flowchart LR
  B[Browser / Next.js] --> A[Fastify API]
  A --> P[(PostgreSQL)]
  A -->|URL PUT assinada| B
  B -->|upload direto| R[(R2 / MinIO)]
  B -->|link HTTPS| A
  A -->|job idempotente| Q[(Redis / BullMQ)]
  Q --> W[Video worker]
  W -->|link de plataforma| Y[yt-dlp]
  W --> R
  W --> T[faster-whisper local]
  W --> O[Ollama Cloud]
  W --> F[FFmpeg + libass]
  W --> P
  B -->|polling| A
  A -->|URL GET temporária| B
```

## Fluxo de processamento

1. O usuário envia um arquivo diretamente ao storage por URL assinada ou informa uma URL HTTPS.
2. A API valida limites, reserva os créditos atomicamente e cria um `ProcessingJob` idempotente.
3. O worker baixa a fonte, extrai metadados e divide o áudio em blocos.
4. O faster-whisper gera texto e timestamps por palavra; a Ollama retorna momentos candidatos estruturados.
5. O FFmpeg produz clipes verticais e queima legendas ASS com efeito karaokê.
6. Os artefatos são enviados ao storage e o PostgreSQL é atualizado antes da conclusão do job.
7. A interface acompanha o progresso pela API e recebe URLs temporárias para reprodução e download.

Falhas definitivas registram código, mensagem e stack. Quando aplicável, a reserva de créditos é estornada de forma idempotente.

## Estados principais

- `Video`: `UPLOADING → QUEUED → PROCESSING → COMPLETED`, com `FAILED` e `CANCELED` terminais.
- `ProcessingJob`: `QUEUED → ACTIVE/RETRYING → COMPLETED`, com erro estruturado e progresso de 0–100.
- `Clip`: `SUGGESTED → QUEUED/RENDERING → READY`; cada exportação incrementa `revision` e usa outra object key.

O PostgreSQL é a fonte de verdade do status. O BullMQ é o mecanismo de entrega, não o registro definitivo da experiência do usuário.

## Autenticação e autorização

Em desenvolvimento, `AUTH_MODE=local` usa cadastro e login por e-mail, senha com hash scrypt e sessão em cookie `HttpOnly`; apenas o hash do token é persistido. O OAuth do Google pode ser habilitado com credenciais próprias. Em produção, a API exige origens CORS explícitas e um segredo de sessão forte.

Todos os acessos a projetos, vídeos, jobs e clipes são filtrados pelo proprietário autenticado. URLs informadas pelo usuário passam por validação de protocolo, DNS e IP para bloquear destinos privados e reduzir risco de SSRF.

## Planos e créditos

O saldo é mantido em `CreditWallet` e toda alteração gera um `CreditTransaction`. Débitos, estornos e renovações usam chaves idempotentes e bloqueio transacional. O plano Grátis concede 54 créditos uma única vez no cadastro; planos pagos recebem uma nova franquia mensal, inclusive quando a cobrança é anual.

O Stripe é a autoridade para assinaturas pagas. Checkout e Portal iniciam operações; mudanças de plano e concessões só são confirmadas por webhooks idempotentes.

## Modelo de dados

| Entidade | Responsabilidade | Campos relevantes |
| --- | --- | --- |
| `User` | identidade local ou externa | provider, email, senha e versão de autenticação |
| `UserSession` | sessão local revogável | hash do token, expiração e versão de autenticação |
| `Project` | agrupador do trabalho | owner, nome e status |
| `Video` | fonte e transcrição | origem, object key, metadados, transcript e status |
| `ProcessingJob` | execução durável | tipo, stage, progress, queue id, attempts, erro e resultado |
| `Clip` | sugestão e artefato | timestamps, score, justificativa, estilo, revision e output key |
| `Plan` | catálogo comercial | preços e créditos mensais |
| `Subscription` | estado espelhado do Stripe | plano, ciclo, status, período e renovação |
| `CreditWallet` | saldo atual | saldo não negativo |
| `CreditTransaction` | razão contábil auditável | débito/crédito, saldo posterior e chave idempotente |
| `WebhookEvent` | deduplicação | provedor, event id, tipo e processamento |

O schema completo, índices e relações estão em `packages/database/prisma/schema.prisma`. Bytes ficam no storage; no banco ficam chaves, metadados e JSON pesquisável. URLs assinadas nunca são persistidas porque expiram.

## Idempotência e recuperação de falhas

- o ID de `ProcessingJob` também é usado como `jobId` do BullMQ;
- confirmar o mesmo upload novamente devolve o job existente;
- falha ao publicar na fila é persistida e o vídeo volta a um estado recuperável;
- retries usam backoff exponencial e o worker atualiza heartbeat e progresso;
- arquivos temporários vivem em diretório exclusivo por job e são removidos em `finally`;
- uma reexportação não sobrescreve silenciosamente uma revisão anterior;
- webhooks e lançamentos de crédito possuem chaves idempotentes.

## Ambiente local e produção

Localmente, PostgreSQL, Redis e MinIO são iniciados por `npm run start:local`; web, API e worker rodam como processos separados. Em produção, os mesmos contratos permitem escalar API e workers independentemente, trocar MinIO por Cloudflare R2 e usar PostgreSQL e Redis gerenciados.

## Evolução para reframe inteligente

Na fase 2, um estágio anterior ao render poderá produzir `cropTrack`, uma série temporal de `{time, x, y}`. MediaPipe/OpenCV detectará rostos; diarização ou energia do áudio ajudará a escolher quem fala; suavização e limites de velocidade evitarão saltos. O renderer passará a usar a trilha em expressões `crop=x(t):y(t)`, mantendo o restante do contrato.
