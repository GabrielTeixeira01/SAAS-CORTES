# Avisos por e-mail

O worker envia um aviso ao e-mail do usuário depois que o processamento principal do vídeo termina e todos os clipes ficam prontos.

## Provedor

A integração aceita Resend ou Gmail. Escolha apenas um provedor em `EMAIL_PROVIDER`.

### Gmail

1. Ative a verificação em duas etapas na Conta Google usada para envio.
2. Crie uma senha de app na segurança da Conta Google. Nunca use a senha normal da conta.
3. Configure:

```env
EMAIL_NOTIFICATIONS_ENABLED=true
EMAIL_PROVIDER=gmail
GMAIL_USER=seuemail@gmail.com
GMAIL_APP_PASSWORD=senha-de-app-de-16-caracteres
EMAIL_FROM=ClipForge <seuemail@gmail.com>
EMAIL_REPLY_TO=seuemail@gmail.com
WEB_URL=https://app.seudominio.com
```

O Gmail tem limites de envio e é adequado para início e baixo volume. Para uma operação com volume maior, prefira um provedor transacional com domínio próprio. A mesma configuração é usada pela API para confirmação de conta, recuperação de senha e boas-vindas, e pelo worker para avisos de projeto pronto.

O e-mail de boas-vindas usa o nome informado no cadastro. Em contas locais, ele é enviado uma vez após a confirmação do endereço; em contas Google, é enviado somente na primeira criação da conta, não a cada login.

### Resend

Para usar a API HTTP do Resend:

1. Crie uma conta no Resend.
2. Adicione um domínio ou subdomínio de envio, por exemplo `email.seudominio.com`.
3. Publique no seu DNS os registros SPF e DKIM fornecidos pelo Resend.
4. Depois que o domínio estiver verificado, crie uma API key.
5. Configure o `.env`:

```env
EMAIL_NOTIFICATIONS_ENABLED=true
EMAIL_PROVIDER=resend
RESEND_API_KEY=re_sua_chave
EMAIL_FROM=ClipForge <projetos@seudominio.com>
EMAIL_REPLY_TO=suporte@seudominio.com
WEB_URL=https://app.seudominio.com
```

Reinicie o worker depois de alterar o `.env`.

Sem as credenciais do provedor escolhido ou sem `EMAIL_FROM`, o processamento continua normalmente e o envio é ignorado. Falhas temporárias do provedor também não mudam um projeto concluído para falha.

Cada envio usa o ID do processamento como chave de idempotência para evitar dois avisos do mesmo job. O botão do e-mail abre diretamente `?view=project&project=<id>`.

## Login

O modelo `User` já contém `email`, `name` e `emailVerifiedAt`. Quando o login for ligado, ele deve criar ou atualizar esses campos. A notificação não depende de um provedor de autenticação específico e usa sempre o e-mail associado ao proprietário do projeto.

No modo de desenvolvimento, defina `DEV_USER_EMAIL` com um endereço que você controla para testar o recebimento.
