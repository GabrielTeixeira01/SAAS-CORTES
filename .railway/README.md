# Deploy do ClipForge no Railway

Este diretório usa o Railway Infrastructure as Code atual (`railway/iac`). A definição cria cinco recursos no mesmo projeto: `web`, `api`, `worker`, PostgreSQL e Redis. A API executa `npm run db:deploy` como pre-deploy; uma migração com falha impede a troca do deploy.

## 1. Variáveis compartilhadas

Antes do primeiro deploy, crie estas variáveis compartilhadas no ambiente do Railway. Copie os valores correspondentes do seu `.env.production`, nunca o arquivo inteiro.

### URLs públicas

Use URLs HTTPS. No primeiro apply, você pode usar URLs temporárias válidas; depois gere os domínios Railway de `web` e `api`, atualize os quatro valores e faça novo deploy.

- `WEB_URL` — domínio público do serviço web
- `API_URL` — domínio público do serviço API
- `NEXT_PUBLIC_API_URL` — mesmo valor de `API_URL`; é incorporado ao build do frontend
- `CORS_ORIGINS` — domínio público do web, sem barra final

### Autenticação local e Google

- `AUTH_JWT_SECRET`
- `GOOGLE_CLIENT_ID`
- `GOOGLE_CLIENT_SECRET`

Cadastre no Google o callback `${API_URL}/v1/auth/google/callback` e autorize o domínio de `WEB_URL`.

### E-mail Gmail

- `GMAIL_USER`
- `GMAIL_APP_PASSWORD`
- `EMAIL_FROM`
- `EMAIL_REPLY_TO`

### Cloudflare R2

- `R2_ENDPOINT`
- `R2_ACCOUNT_ID`
- `R2_ACCESS_KEY_ID`
- `R2_SECRET_ACCESS_KEY`
- `R2_BUCKET`

Configure o CORS do bucket para o domínio de `WEB_URL`.

### IA

- `OLLAMA_API_KEY`

O worker está configurado inicialmente com `AI_PROVIDER=ollama`, modelo `gpt-oss:120b`, Whisper `small`, CPU/int8 e concorrência 1.

### Stripe

- `STRIPE_SECRET_KEY`
- `STRIPE_WEBHOOK_SECRET`
- `STRIPE_PRICE_STARTER_MONTHLY`
- `STRIPE_PRICE_STARTER_ANNUAL`
- `STRIPE_PRICE_PRO_MONTHLY`
- `STRIPE_PRICE_PRO_ANNUAL`
- `STRIPE_PORTAL_CONFIGURATION_ID`

Aponte o webhook para `${API_URL}/v1/billing/webhook`.

## 2. Aplicar a infraestrutura

Instale a Railway CLI 5.42.1 ou mais recente, autentique e vincule esta pasta ao ambiente desejado:

```powershell
npm install --global @railway/cli
railway login
railway link
npm run railway:check
npm run railway:plan
railway config apply
```

`railway config plan` é somente leitura. Revise o plano antes do `apply`, principalmente qualquer remoção de recurso ou variável.

## 3. Domínios e segundo deploy

Após criar os serviços:

1. Gere um domínio público para `web` e outro para `api` no Railway.
2. Atualize `WEB_URL`, `API_URL`, `NEXT_PUBLIC_API_URL` e `CORS_ORIGINS`.
3. Atualize callback Google, CORS do R2 e webhook Stripe.
4. Redeploy `web`, `api` e `worker`.
5. Verifique `/` no web e `/ready` na API.

## Observações

- Não configure Root Directory nos serviços: os Dockerfiles precisam do monorepo como contexto de build.
- Não envie `.env` nem `.env.production` ao GitHub.
- PostgreSQL e Redis usam referências internas geradas pelo Railway.
- A API aceita conexão sem TLS somente para hosts autenticados terminados em `.railway.internal`; conexões públicas continuam exigindo TLS.
- Reserve recursos adequados ao worker. Transcrição e renderização de vídeo são intensivos em CPU e memória.