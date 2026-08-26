# API HTTP

Base local: `http://localhost:3333`. Respostas e erros são JSON; erros seguem `{ "error": { "code", "message", "requestId", "details?" } }`.

Em produção, envie `Authorization: Bearer <Clerk JWT>`. Em desenvolvimento com `AUTH_MODE=dev`, a API aceita `x-dev-user-id`, `x-dev-user-email` e `x-dev-user-name`; valores ausentes usam os defaults do ambiente.

## Projetos

| Método | Rota | Uso |
| --- | --- | --- |
| `POST` | `/v1/projects` | cria `{name, description?}` |
| `GET` | `/v1/projects?limit&cursor` | lista projetos do usuário |
| `GET` | `/v1/projects/:projectId` | detalhe e vídeos recentes |
| `PATCH` | `/v1/projects/:projectId` | altera nome/descrição |
| `DELETE` | `/v1/projects/:projectId` | arquiva sem apagar objetos no request |

## Upload e ingestão

### 1. Solicitar upload

`POST /v1/projects/:projectId/videos/upload-url`

```json
{
  "filename": "episodio-12.mp4",
  "mimeType": "video/mp4",
  "sizeBytes": 734003200
}
```

Retorna `201` com `video` e `upload: {method, url, headers, expiresAt}`. O browser faz `PUT` diretamente para `upload.url` usando exatamente os headers assinados.

### 2. Confirmar e enfileirar

`POST /v1/projects/:projectId/videos/:videoId/complete`

```json
{
  "etag": "opcional",
  "requestedClipCount": 12,
  "captionLanguage": "pt"
}
```

A API confirma existência/tamanho/tipo com `HEAD`, cria o job e retorna `202`. `captionLanguage` aceita `pt` ou `en` e usa português por padrão. Repetir a chamada é idempotente e devolve o job existente.

### Link

`POST /v1/projects/:projectId/videos/from-url`

```json
{
  "url": "https://www.youtube.com/watch?v=example",
  "title": "Entrevista completa",
  "requestedClipCount": 12,
  "captionLanguage": "en"
}
```

Somente HTTPS é aceito. O worker ainda revalida DNS, redirects, tamanho e duração ao adquirir a mídia.

Outras leituras: `GET /v1/projects/:projectId/videos`, `GET /v1/videos/:videoId` e `GET /v1/videos/:videoId/source-url`.

## Jobs

`GET /v1/jobs/:jobId` retorna `Cache-Control: no-store` e, enquanto não terminal, `Retry-After: 2`.

```json
{
  "job": {
    "id": "…",
    "status": "ACTIVE",
    "progress": {
      "percent": 63,
      "stage": "RENDERING_CLIPS",
      "message": "Renderizando clipe 3 de 7"
    },
    "error": null
  }
}
```

Também existe `GET /v1/projects/:projectId/jobs?limit&cursor` para histórico. O frontend usa polling de 2 segundos e reduz a frequência depois de erros de rede.

## Clipes

| Método | Rota | Uso |
| --- | --- | --- |
| `GET` | `/v1/projects/:projectId/clips` | lista; aceita `videoId`, `status`, `limit`, `cursor` |
| `GET` | `/v1/clips/:clipId` | detalhe do corte |
| `PATCH` | `/v1/clips/:clipId` | ajusta título, segundos e/ou legenda |
| `POST` | `/v1/clips/:clipId/export` | cria job de nova revisão |
| `GET` | `/v1/clips/:clipId/download-url` | URL GET assinada temporária |

Exemplo de ajuste:

```json
{
  "startSeconds": 82.4,
  "endSeconds": 137.75,
  "subtitleStyle": {
    "fontFamily": "Montserrat ExtraBold",
    "fontSize": 64,
    "primaryColor": "#FFFFFF",
    "highlightColor": "#B7FF4A",
    "outlineColor": "#000000",
    "outlineWidth": 5,
    "position": "BOTTOM"
  }
}
```

O intervalo ajustado pode ter 5–180 s e nunca ultrapassar o vídeo. O fluxo automático continua selecionando apenas sugestões de 30–90 s.

## Billing

- `POST /v1/billing/checkout` com `plan` (`STARTER` ou `PRO`), `billingCycle` (`MONTHLY` ou `ANNUAL`), `successUrl` e `cancelUrl` cria o Stripe Checkout. O backend resolve o Price ID;
- `GET /v1/billing/subscription` devolve catálogo de planos, assinatura, saldo e as 20 transações mais recentes;
- `GET /v1/billing/credits/transactions?limit=20&cursor=<uuid>` devolve o histórico paginado de créditos;
- `POST /v1/billing/portal` com `returnUrl` abre o Stripe Billing Portal para gerenciar a assinatura;
- `POST /v1/billing/webhook` exige assinatura Stripe válida sobre o raw body e deduplica cada `event.id`.

## Saúde

`GET /health` não exige autenticação e serve para liveness. Readiness do worker é um processo separado porque API saudável não significa que FFmpeg ou a fila têm capacidade disponível.
