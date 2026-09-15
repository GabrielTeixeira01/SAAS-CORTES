# Relatório de prontidão comercial — ClipForge

Data da avaliação: 10 de setembro de 2026.

## Resumo executivo

O ClipForge já possui uma base funcional de SaaS: autenticação local com Google OAuth, processamento assíncrono de vídeos, geração e edição de clipes, armazenamento de arquivos, planos, créditos e integração com Stripe.

No estado atual, o produto está adequado para desenvolvimento e testes locais, mas ainda não deve receber pagamentos reais nem dados de clientes em produção. Os principais bloqueadores são infraestrutura pública, configuração completa dos serviços externos, validação de segurança, documentos legais e testes de ponta a ponta.

## Prioridade 0 — bloqueadores do lançamento

- [ ] Publicar o frontend Next.js em um endereço HTTPS público.
- [ ] Publicar a API Fastify em um serviço separado e com HTTPS.
- [ ] Publicar o worker de processamento como serviço separado.
- [ ] Criar PostgreSQL gerenciado e configurar `DATABASE_URL`.
- [ ] Criar Redis gerenciado e configurar `REDIS_URL`.
- [ ] Criar bucket Cloudflare R2 ou S3 e preencher todas as credenciais.
- [ ] Substituir `seudominio.com` pelos endereços públicos reais fornecidos pela hospedagem.
- [ ] Cadastrar os secrets diretamente na plataforma de hospedagem.
- [ ] Executar as migrações de produção com `npm run db:deploy`.
- [ ] Obter um build e uma suíte de testes totalmente aprovados em CI.

## Autenticação e contas

- [x] Configurar `AUTH_MODE=local` para usar a autenticação própria.
- [x] Gerar `AUTH_JWT_SECRET` distinto para desenvolvimento e produção.
- [x] Preencher `GOOGLE_CLIENT_ID` e `GOOGLE_CLIENT_SECRET`.
- [ ] Cadastrar no Google a origem HTTPS pública do frontend.
- [ ] Cadastrar o callback `https://ENDERECO-DA-API/v1/auth/google/callback`.
- [ ] Configurar Branding, Audience, e-mail de suporte, termos e privacidade no Google Auth Platform.
- [ ] Alterar o aplicativo Google de **Testing** para **In production** quando o ambiente público estiver pronto.
- [ ] Remover `DEV_USER_ID`, `DEV_USER_EMAIL` e `NEXT_PUBLIC_DEV_USER_ID` do ambiente publicado.
- [ ] Testar criação de conta, login, logout, expiração de sessão e recuperação de acesso.
- [x] Confirmar por auditoria de código que o acesso a projetos, vídeos, clipes e jobs valida o proprietário do recurso. As rotas usam os helpers centralizados em `apps/api/src/lib/ownership.ts`; o teste de ponta a ponta com duas contas continua obrigatório no staging.

## E-mail transacional

- [x] Selecionar Gmail como provedor de e-mail.
- [ ] Revogar a senha de aplicativo Gmail anteriormente exposta e gerar uma nova.
- [ ] Guardar a nova senha exclusivamente como secret da hospedagem.
- [ ] Definir `EMAIL_FROM` e `EMAIL_REPLY_TO` definitivos.
- [ ] Testar confirmação de e-mail, recuperação de senha, boas-vindas e aviso de projeto concluído.
- [ ] Avaliar a migração para um provedor transacional com domínio autenticado antes de aumentar o volume.

## Cobrança e modelo comercial

- [x] Definir preços, quantidade de créditos e limites de cada plano.
- [ ] Criar produtos e preços no Stripe em modo de teste.
- [ ] Configurar Checkout, Billing Portal e cupons aplicáveis.
- [ ] Configurar o webhook público em `/v1/billing/webhook`.
- [ ] Validar assinatura do webhook e idempotência dos eventos.
- [ ] Testar pagamento aprovado, pagamento recusado, renovação, troca de plano, cancelamento e reembolso.
- [ ] Conferir que créditos só sejam liberados após confirmação do Stripe.
- [ ] Definir política de cancelamento, reembolso e créditos não utilizados.
- [ ] Somente depois dos testes, trocar as chaves do Stripe para o modo live.

## IA e processamento de vídeo

- [ ] Configurar uma chave válida para o provedor de IA escolhido.
- [ ] Confirmar modelo, timeouts, retries e fallback em produção.
- [ ] Preparar o worker com FFmpeg, ffprobe, yt-dlp, Python e faster-whisper.
- [ ] Começar com `WORKER_CONCURRENCY=1` e medir CPU, memória, tempo e custo por minuto processado.
- [x] Instrumentar tempo por etapa, custo estimado por minuto de fonte e eventos de download nos logs estruturados.
- [ ] Testar vídeos curtos, longos, verticais, horizontais, sem áudio e com formatos inválidos.
- [ ] Testar falhas parciais e retries sem cobrança duplicada de créditos.
- [ ] Criar alertas para jobs stalled, fila acumulada, falhas da IA e disco temporário cheio.

## Armazenamento e retenção

- [ ] Configurar CORS do bucket somente para as origens públicas necessárias.
- [ ] Usar URLs assinadas com validade curta.
- [ ] Configurar lifecycle para uploads abandonados e arquivos expirados.
- [ ] Confirmar a exclusão de objetos quando o usuário ou projeto for removido.
- [x] Implementar limpeza idempotente de projetos pela fila, com oito tentativas automáticas.
- [ ] Definir e divulgar `VIDEO_RETENTION_DAYS`.
- [ ] Testar limites de upload, duração e armazenamento por usuário.
- [ ] Habilitar backups automáticos do PostgreSQL e testar restauração.

## Segurança e operação

- [ ] Garantir que nenhum secret esteja versionado ou exposto no frontend.
- [ ] Rotacionar qualquer credencial que tenha sido publicada em conversa, log ou captura de tela.
- [ ] Aplicar rate limit nos endpoints de autenticação, upload e processamento.
- [ ] Bloquear acesso a endereços privados na ingestão de vídeos por URL.
- [ ] Monitorar respostas 5xx, latência, CPU, memória, banco, Redis e profundidade da fila.
- [ ] Centralizar logs com `requestId`, `userId`, `jobId` e estágio do processamento, sem dados sensíveis.
- [ ] Criar procedimento de resposta a incidentes e canal de suporte.
- [ ] Verificar dependências vulneráveis e manter atualizações automatizadas.

## Jurídico, privacidade e atendimento

- [ ] Substituir os placeholders de nome empresarial, CNPJ, endereço e e-mail de suporte.
- [ ] Atualizar a Política de Privacidade para refletir os fornecedores realmente utilizados.
- [ ] Atualizar os Termos de Uso, planos, renovação, cancelamento, reembolso e limitações do serviço.
- [ ] Documentar finalidade, base legal, retenção e compartilhamento de dados conforme a LGPD.
- [ ] Disponibilizar canal para acesso, correção e exclusão de dados pessoais.
- [ ] Definir regras para conteúdo protegido por direitos autorais e responsabilização do usuário.
- [ ] Consultar contador sobre CNPJ, tributação e emissão fiscal.
- [ ] Submeter os documentos comerciais e de privacidade à revisão jurídica.

## Qualidade antes de cobrar

- [x] Corrigir o ambiente de testes que anteriormente falhava ao criar subprocessos com `spawn EPERM`.
- [x] Executar `npm run typecheck` com sucesso.
- [x] Executar `npm test` com sucesso, incluindo render real com FFmpeg quando `RUN_FFMPEG_INTEGRATION_TESTS=1`.
- [x] Executar `npm run build` com sucesso.
- [x] Criar CI para executar lint, typecheck, testes, migrações, build de containers e auditoria de dependências em cada alteração.
- [ ] Realizar testes em navegadores modernos, celular e desktop.
- [ ] Fazer um teste completo com uma conta nova e um pagamento em modo de teste.
- [x] Criar smoke test automatizado para projeto, upload, processamento, isolamento entre contas e download; a execução em staging e o pagamento Stripe continuam dependentes do ambiente externo.
- [ ] Fazer um beta gratuito e controlado antes de habilitar cobranças reais.

## Sequência recomendada

1. Publicar um ambiente de staging usando os subdomínios gratuitos da hospedagem.
2. Configurar PostgreSQL, Redis, R2, IA, e-mail e Google OAuth nesse ambiente.
3. Corrigir e executar build, typecheck e testes em CI.
4. Concluir Termos, Privacidade, suporte e rotinas de exclusão/retenção.
5. Configurar e testar todo o ciclo de cobrança no Stripe test mode.
6. Convidar um grupo pequeno para um beta gratuito.
7. Medir custo e tempo por vídeo, taxa de falha e demanda de suporte.
8. Ajustar preços e limites com base nos custos medidos.
9. Ativar Google Auth e Stripe em produção.
10. Liberar vendas gradualmente, com monitoramento e backups ativos.

## Critério mínimo de liberação

O ClipForge poderá começar a cobrar quando um usuário externo conseguir, em ambiente público e HTTPS, criar conta, confirmar acesso, enviar um vídeo, receber os clipes, baixar os resultados, receber notificações, contratar e cancelar um plano, enquanto o sistema registra o pagamento corretamente, impede acesso cruzado entre usuários, remove dados conforme a política publicada e produz alertas recuperáveis em caso de falha.
