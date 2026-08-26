# Planos, créditos e Stripe

## Regra de consumo

O backend cobra `ceil(segundos selecionados / 60)`. O intervalo é validado contra a duração descoberta pelo FFprobe e somente esse trecho é extraído para transcrição. A carteira é debitada em uma transação atômica, com condição `balance >= créditos`, antes do trabalho faturável; nunca é permitido saldo negativo. O payload do job guarda a reserva para tornar reentregas do BullMQ idempotentes.

## Catálogo

| Plano | Mensal | Anual | Créditos por mês |
| --- | ---: | ---: | ---: |
| Grátis | R$ 0,00 | — | 54, uma única vez no cadastro |
| Iniciante | R$ 48,00 | R$ 460,80 | 1.200 |
| Pró | R$ 97,00 | R$ 931,20 | 2.700 |

Assinaturas mensais e anuais recebem a franquia todo mês. O saldo é substituído pela nova franquia, sem acumular créditos. No anual, essa renovação mensal é interna e não cria nova cobrança no Stripe.

## Configuração Stripe

O projeto possui um provisionador idempotente que cria ou reutiliza os dois produtos, os quatro preços recorrentes em BRL e uma configuração do Portal do Cliente. Primeiro, adicione somente a chave secreta de teste ao `.env` (nunca envie essa chave em mensagens e nunca faça commit do arquivo):

```dotenv
STRIPE_SECRET_KEY=sk_test_...
```

Depois execute:

```powershell
npm run stripe:setup -- --write-env
```

O comando atualiza o `.env` automaticamente com:

```dotenv
STRIPE_PRICE_STARTER_MONTHLY=price_...
STRIPE_PRICE_STARTER_ANNUAL=price_...
STRIPE_PRICE_PRO_MONTHLY=price_...
STRIPE_PRICE_PRO_ANNUAL=price_...
STRIPE_PORTAL_CONFIGURATION_ID=bpc_...
```

Reinicie a API depois de alterar o `.env`, pois a configuração é carregada na inicialização do processo.

O modo de produção exige uma confirmação explícita e uma URL pública HTTPS:

```powershell
npm run stripe:setup -- --confirm-live --write-env --webhook-url=https://app.seudominio.com/v1/billing/webhook
```

Quando o provisionador cria um webhook novo, ele também grava o `STRIPE_WEBHOOK_SECRET` retornado pelo Stripe. Se o endpoint já existir, copie o segredo de assinatura no Dashboard, pois o Stripe não permite recuperá-lo novamente pela API.

O Portal é configurado para atualização de cartão e dados de cobrança, histórico de faturas, aplicação de cupons, troca de preço e cancelamento no fim do período. O webhook recebe:

- `checkout.session.completed`;
- `customer.subscription.created`;
- `customer.subscription.updated`;
- `customer.subscription.deleted`;
- `invoice.paid`;
- `invoice.payment_failed`.

O redirect do Checkout não concede créditos. A concessão acontece apenas depois de um estado confirmado por webhook como `active` ou `trialing`. Eventos duplicados são registrados em `webhook_events`, e cada concessão também possui chave idempotente própria.

## Renovação e cancelamento

A API executa manutenção de créditos a cada 15 minutos e toda leitura/admissão também faz uma verificação tardia. Isso cobre reinícios e indisponibilidade temporária. Cancelamento mantém o saldo até `currentPeriodEnd`; depois, o saldo pago é expirado. `past_due` e `unpaid` não recebem nova franquia.

## Teste local

O Stripe CLI não faz parte das dependências npm e precisa ser instalado separadamente. Depois de autenticar com `stripe login`, encaminhe eventos do ambiente de teste e copie o `whsec_...` exibido para o `.env`:

```powershell
stripe listen --forward-to localhost:3333/v1/billing/webhook
```

Em outro terminal, valide alguns eventos:

```powershell
stripe trigger invoice.paid
stripe trigger invoice.payment_failed
```

O endpoint usa o corpo HTTP original e valida a assinatura antes de processar qualquer evento. Eventos repetidos e concessões de crédito possuem proteção de idempotência.

```powershell
npm run db:deploy
$env:RUN_CREDIT_INTEGRATION_TESTS='1'
$env:NODE_ENV='test'
npm run test -w @clipforge/database
npm run stripe:setup:test
```

Confirme manualmente os quatro checkouts, uma troca de plano no Portal, cancelamento ao fim do período e reenvio do mesmo evento. O saldo e o histórico devem ser conferidos em `GET /v1/billing/subscription`.

Antes de aceitar pagamentos reais, conclua no Dashboard do Stripe os dados legais da empresa, a verificação de identidade, o nome que aparece na fatura, a conta bancária de repasse e as URLs públicas de termos e privacidade. Esses dados pertencem ao titular da conta e não devem ser inferidos pelo código.
