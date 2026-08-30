# Checklist para publicar o ClipForge

Este guia reúne o que precisa estar pronto antes de liberar o sistema para usuários externos.

## 1. Hospedagem e domínio

- [ ] Publicar o frontend em Vercel ou Railway.
- [ ] Publicar API e worker como serviços separados no Railway.
- [ ] Configurar domínio próprio e HTTPS.
- [ ] Definir URLs de produção: `WEB_URL`, `API_URL`, `NEXT_PUBLIC_API_URL` e `CORS_ORIGINS`.

## 2. Banco, fila e arquivos

- [ ] Criar PostgreSQL gerenciado e usar sua `DATABASE_URL`.
- [ ] Criar Redis gerenciado e usar sua `REDIS_URL`.
- [ ] Criar bucket Cloudflare R2 ou S3 para fontes e clipes processados.
- [ ] Configurar CORS do bucket apenas para os domínios do dashboard.
- [ ] Configurar lifecycle: uploads incompletos após 24 horas e retenção dos vídeos concluídos conforme a política do produto.
- [ ] Não usar MinIO, PostgreSQL ou Redis locais em produção.

## 3. Autenticação e segurança

- [ ] Definir `NODE_ENV=production`.
- [ ] Usar um `AUTH_JWT_SECRET` aleatório e forte.
- [ ] Configurar Clerk, ou autenticação local com Google e confirmação de e-mail.
- [ ] Remover variáveis de desenvolvimento como `DEV_USER_ID` e `NEXT_PUBLIC_DEV_USER_ID` do ambiente publicado.
- [ ] Registrar origens autorizadas no Clerk/Google e configurar callback de login.
- [ ] Nunca publicar chaves de banco, R2, Stripe, e-mail ou IA no GitHub ou no frontend.

## 4. IA e processamento de vídeo

- [ ] Configurar uma chave válida do Ollama remoto em `OLLAMA_API_KEY`.
- [ ] Confirmar `OLLAMA_API_URL=https://ollama.com/api` e o modelo escolhido.
- [ ] Criar um worker separado com FFmpeg, faster-whisper e `WORKER_CONCURRENCY=1`.
- [ ] Começar com pelo menos 4 vCPU no worker e medir o tempo por minuto de vídeo.
- [ ] Escalar por réplicas de worker: uma réplica processa um vídeo por vez; os demais trabalhos ficam na fila Redis.

## 5. E-mails

- [ ] Configurar Resend ou Gmail com `EMAIL_FROM` e `EMAIL_REPLY_TO` válidos.
- [ ] Verificar o domínio/remetente no provedor de e-mail.
- [ ] Testar cadastro, confirmação de e-mail, recuperação de senha, boas-vindas e aviso de projeto pronto.

## 6. Pagamentos

- [ ] Criar produtos e preços reais no Stripe, se os planos pagos forem liberados.
- [ ] Configurar `STRIPE_SECRET_KEY`, preços, portal e `STRIPE_WEBHOOK_SECRET` de produção.
- [ ] Apontar o webhook para `https://api.seu-dominio.com/v1/billing/webhook`.
- [ ] Realizar pagamento, renovação, cancelamento e reembolso de teste antes do lançamento.

## 7. Deploy e operação

- [ ] Cadastrar segredos apenas no provedor de hospedagem.
- [ ] Executar `npm run db:deploy` uma vez por release; não executar `prisma migrate dev` em produção.
- [ ] Habilitar backups do PostgreSQL.
- [ ] Monitorar erros 5xx, uso de CPU/memória, espaço temporário e fila Redis.
- [ ] Criar alertas para jobs parados, falhas de IA e falhas de e-mail.
- [ ] Revisar Termos, Privacidade e o endereço de suporte antes da divulgação.

## 8. Teste final em staging

- [ ] Criar uma conta real e confirmar o e-mail.
- [ ] Enviar um vídeo, aguardar processamento e baixar os clipes.
- [ ] Confirmar que o e-mail de projeto pronto mostra a animação no topo.
- [ ] Testar a exclusão automática conforme `VIDEO_RETENTION_DAYS`.
- [ ] Testar em celular e desktop.

## Capacidade inicial

O número de pessoas navegando não é o mesmo que o número de vídeos processando. O gargalo é o worker:

- `WORKER_CONCURRENCY=1` significa um pipeline de vídeo ativo por réplica de worker.
- Duas réplicas permitem dois vídeos simultâneos; os outros entram na fila.
- No Railway, use PostgreSQL, Redis e armazenamento externos compartilhados pela API e pelos workers.
- Aumente o número de réplicas somente depois de acompanhar tempo de processamento, CPU, memória e custo.
