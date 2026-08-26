# Autenticação

O ClipForge usa Clerk no frontend e valida o token de sessão novamente na API. A página inicial pode ser visitada sem login, mas criar vídeos, abrir projetos e acessar créditos exige uma sessão autenticada.

## Ativação

1. Crie uma aplicação no Clerk.
2. Em **SSO connections**, habilite Google e Apple para cadastro e login.
3. Habilite login/cadastro por endereço de e-mail nas configurações da instância.
4. Copie as chaves de desenvolvimento para o `.env`:

```env
AUTH_MODE=clerk
NEXT_PUBLIC_REQUIRE_AUTH=true
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_sua_chave
CLERK_SECRET_KEY=sk_test_sua_chave
CLERK_AUTHORIZED_PARTIES=http://localhost:3000
```

5. Reinicie frontend e API.

Nunca envie `CLERK_SECRET_KEY` ao navegador ou ao GitHub. Apenas a chave publicável `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` pode ser exposta no frontend.

## Produção

Use as chaves de produção do Clerk, cadastre o domínio publicado e atualize:

```env
AUTH_MODE=clerk
CLERK_AUTHORIZED_PARTIES=https://app.seudominio.com
NEXT_PUBLIC_TERMS_URL=https://seudominio.com/termos
NEXT_PUBLIC_PRIVACY_URL=https://seudominio.com/privacidade
```

Google e Apple exigem credenciais OAuth próprias na instância de produção. Publique Termos de Serviço e Política de Privacidade revisados antes de aceitar cadastros reais.

## E-mail do usuário

Na primeira requisição autenticada, a API obtém do Clerk o endereço principal verificado e grava `email`, `name` e `emailVerifiedAt` no usuário. Esse mesmo endereço recebe o aviso de projeto concluído.

Sem `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `NEXT_PUBLIC_REQUIRE_AUTH=true` mantém o bloqueio ativo e exibe apenas uma prévia não funcional do cadastro. Isso impede que a ausência acidental das chaves libere a criação de vídeos.
