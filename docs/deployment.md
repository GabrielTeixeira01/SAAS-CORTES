# Deploy e operação do MVP

## Topologia recomendada

| Componente | MVP | Escala posterior |
| --- | --- | --- |
| Web | Vercel, root `apps/web` | Vercel |
| API | Railway ou Render, container próprio | réplicas stateless atrás de load balancer |
| Worker | Railway/Render separado, concurrency 1 | autoscaling por profundidade da fila |
| PostgreSQL | serviço gerenciado | HA + pooling (PgBouncer) |
| Redis | serviço gerenciado com persistência | Redis dedicado para BullMQ |
| Objetos | Cloudflare R2 | mesmo bucket, lifecycle e replicação se necessário |
| Transcrição | faster-whisper local no worker (CPU/int8) | worker GPU com CUDA 12, cuBLAS e cuDNN 9 |

API e worker usam a mesma imagem base Node, mas comandos e escala diferentes. O worker precisa de FFmpeg com `libass`, fontes instaladas e `yt-dlp`; a API não precisa dessas dependências pesadas.

## Variáveis por serviço

- web: `NEXT_PUBLIC_API_URL`, chaves públicas do Clerk;
- API: `DATABASE_URL`, `REDIS_URL`, R2, Clerk, Stripe e origens CORS; com autenticação local, configure também `EMAIL_PROVIDER`, `EMAIL_FROM`, `EMAIL_REPLY_TO` e as credenciais do provedor (`GMAIL_USER`/`GMAIL_APP_PASSWORD` ou `RESEND_API_KEY`) para confirmação, recuperação e boas-vindas;
- worker: `DATABASE_URL`, `REDIS_URL`, R2, `OLLAMA_API_KEY`, opções faster-whisper e FFmpeg; para o aviso de projeto pronto, configure também `WEB_URL`, `EMAIL_NOTIFICATIONS_ENABLED=true`, `EMAIL_PROVIDER`, `EMAIL_FROM` e, opcionalmente, `EMAIL_REPLY_TO`. Com Resend, adicione `RESEND_API_KEY`; com Gmail, adicione `GMAIL_USER` e `GMAIL_APP_PASSWORD`;
- nunca exponha secrets de IA, R2, Stripe ou banco com prefixo `NEXT_PUBLIC_`.

Arquivos `.env.production` locais não são carregados automaticamente pelos containers. Cadastre esses valores como variáveis protegidas no serviço de deploy do worker e reinicie o processo depois de alterá-los.

Rode `npm run db:generate` no build e `npm run db:deploy` uma única vez por release antes de trocar tráfego. Não execute `prisma migrate dev` em produção.

## R2

Configure CORS do bucket para permitir `PUT`, `GET` e `HEAD` apenas das origens do dashboard. Exponha `content-type` e `etag`; limite o tamanho antes de assinar e confira tamanho/tipo com `HEAD` ao concluir. Object keys incluem usuário, projeto, vídeo e revisão do clipe. Downloads usam URLs assinadas curtas, normalmente 15 minutos.

Uma política de lifecycle pode remover:

- fontes de projetos apagados após um período de recuperação;
- revisões antigas de clipes depois de 30 dias;
- uploads incompletos sem registro concluído depois de 24 horas.

## Capacidade

No perfil padrão, transcrição e encode disputam CPU: use um worker com pelo menos 4 vCPU e concurrency 1. Meça tempo por minuto de fonte antes de aumentar concurrency. Para GPU, use uma imagem com CUDA 12, cuBLAS e cuDNN 9 e configure `WHISPER_DEVICE=cuda` e `WHISPER_COMPUTE_TYPE=float16`; em escala maior, separar transcrição GPU do render CPU em filas diferentes evita manter uma GPU ociosa durante o encode.

## Observabilidade mínima

- log JSON com `jobId`, `videoId`, `clipId`, estágio, tentativa e duração;
- métricas de fila: waiting, active, failed, stalled e idade do job mais antigo;
- métricas de produto: créditos debitados, segundos selecionados, clips por vídeo e taxa de falha por estágio;
- alertas para jobs stalled, quota de disco temporário, erros 5xx e aumento de falhas de IA;
- endpoint de saúde superficial na API e readiness do worker verificando banco, Redis, FFmpeg e storage.

## Segurança operacional

Mantenha `AUTH_MODE=clerk` em produção, valide ownership em toda leitura/escrita, bloqueie hosts privados na ingestão por URL e revalide redirects/DNS no downloader. Use limites de duração e bytes antes de executar a transcrição/análise, rate limit por usuário e débitos atômicos de créditos para impedir consumo concorrente acima do saldo.

Configure também uma regra de lifecycle no R2 para remover uploads sem conclusão após 24 horas. A API limita uploads pendentes e jobs ativos por usuário, mas o lifecycle é a barreira durável contra objetos órfãos quando um browser abandona o envio.

`MAX_STORED_BYTES_PER_USER` limita a soma registrada de fontes e saídas (20 GiB por padrão). `MAX_ACTIVE_JOBS_PER_USER`, `MAX_VIDEO_JOBS_PER_DAY` e `MAX_PENDING_UPLOADS_PER_USER` são proteções de admissão do MVP; ajuste por plano somente quando a política comercial estiver definida. Revisões antigas e objetos órfãos continuam dependendo do lifecycle do bucket, pois o banco guarda apenas a saída atual de cada clipe.

## Fase 2: GPU sob demanda

Quando o volume justificar, publique um job pequeno de transcrição em Modal/RunPod/Replicate, envie o source por URL GET assinada e receba apenas o JSON. A credencial R2 não deve ir ao container efêmero. O reframe inteligente pode ser outro estágio GPU/CPU que devolve somente a trilha suavizada; o render final continua no worker FFmpeg.
## Railway Infrastructure as Code

A configuração versionada está em `.railway/railway.ts` e usa o Railway IaC atual. Ela provisiona web, API, worker, PostgreSQL e Redis, usa os Dockerfiles do monorepo e executa as migrações como pre-deploy da API. Consulte `.railway/README.md` para cadastrar variáveis compartilhadas, gerar domínios e aplicar o plano.

Não adicione `railway.toml` ou `railway.json`: o formato Config as Code foi descontinuado pelo Railway e deixa de ser lido em 1º de dezembro de 2026.
