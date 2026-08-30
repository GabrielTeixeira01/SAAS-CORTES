import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import Stripe from "stripe";

import {
  STRIPE_CATALOG,
  STRIPE_WEBHOOK_EVENTS,
  isMatchingRecurringPrice,
  upsertEnvValues,
} from "./stripe-config.mjs";

const argumentsSet = new Set(process.argv.slice(2));
const writeEnv = argumentsSet.has("--write-env");
const confirmLive = argumentsSet.has("--confirm-live");
const webhookArgument = process.argv.slice(2).find((value) => value.startsWith("--webhook-url="));
const webhookUrl = webhookArgument?.slice("--webhook-url=".length) || process.env.STRIPE_WEBHOOK_URL;
const secretKey = process.env.STRIPE_SECRET_KEY?.trim();
const webUrl = (process.env.WEB_URL || "http://localhost:3000").replace(/\/$/, "");

if (!secretKey || !/^sk_(test|live)_/.test(secretKey)) {
  throw new Error("Defina uma STRIPE_SECRET_KEY válida no arquivo .env antes de executar o provisionamento.");
}
if (secretKey.startsWith("sk_live_") && !confirmLive) {
  throw new Error("A chave é de produção. Execute novamente com --confirm-live para autorizar alterações reais.");
}
if (secretKey.startsWith("sk_live_") && !/^https:\/\//i.test(webUrl)) {
  throw new Error("Em produção, WEB_URL precisa apontar para o endereço HTTPS público do sistema.");
}
if (secretKey.startsWith("sk_live_") && !webhookUrl) {
  throw new Error("Em produção, informe --webhook-url=https://seu-dominio/v1/billing/webhook.");
}
if (webhookUrl && !/^https:\/\//i.test(webhookUrl)) {
  throw new Error("O endpoint de webhook público precisa usar HTTPS. Para localhost, use o Stripe CLI.");
}

const stripe = new Stripe(secretKey, { maxNetworkRetries: 2, timeout: 30_000 });

async function listAll(listPage) {
  const items = [];
  let startingAfter;
  do {
    const page = await listPage(startingAfter);
    items.push(...page.data);
    if (!page.has_more || page.data.length === 0) break;
    startingAfter = page.data.at(-1).id;
  } while (startingAfter);
  return items;
}

async function ensureProduct(entry, allProducts) {
  let product = allProducts.find((candidate) => candidate.metadata?.clipforgePlan === entry.slug);
  if (!product) {
    product = await stripe.products.create({
      name: entry.name,
      description: entry.description,
      metadata: { clipforgePlan: entry.slug, managedBy: "clipforge-stripe-setup" },
    });
    console.log(`Produto criado: ${entry.name} (${product.id})`);
  } else {
    product = await stripe.products.update(product.id, {
      active: true,
      name: entry.name,
      description: entry.description,
      metadata: { clipforgePlan: entry.slug, managedBy: "clipforge-stripe-setup" },
    });
    console.log(`Produto reutilizado: ${entry.name} (${product.id})`);
  }
  return product;
}

async function ensurePrice(product, entry, cycle, specification) {
  const prices = await listAll((startingAfter) => stripe.prices.list({
    product: product.id,
    active: true,
    limit: 100,
    ...(startingAfter ? { starting_after: startingAfter } : {}),
  }));
  let price = prices.find((candidate) => isMatchingRecurringPrice(candidate, specification));
  if (!price) {
    price = await stripe.prices.create({
      product: product.id,
      currency: "brl",
      unit_amount: specification.amount,
      recurring: { interval: specification.interval, interval_count: 1 },
      nickname: specification.nickname,
      metadata: {
        clipforgePlan: entry.slug,
        clipforgeCycle: cycle,
        managedBy: "clipforge-stripe-setup",
      },
    });
    console.log(`Preço criado: ${specification.nickname} (${price.id})`);
  } else {
    console.log(`Preço reutilizado: ${specification.nickname} (${price.id})`);
  }
  return price;
}

async function ensurePortalConfiguration(catalog) {
  const requestedId = process.env.STRIPE_PORTAL_CONFIGURATION_ID?.trim();
  const features = {
    customer_update: {
      enabled: true,
      allowed_updates: ["name", "email", "address", "phone", "tax_id"],
    },
    invoice_history: { enabled: true },
    payment_method_update: { enabled: true },
    subscription_cancel: {
      enabled: true,
      mode: "at_period_end",
      proration_behavior: "none",
      cancellation_reason: {
        enabled: true,
        options: ["too_expensive", "missing_features", "switched_service", "unused", "other"],
      },
    },
    subscription_update: {
      enabled: true,
      default_allowed_updates: ["price", "promotion_code"],
      proration_behavior: "create_prorations",
      schedule_at_period_end: {
        conditions: [
          { type: "decreasing_item_amount" },
          { type: "shortening_interval" },
        ],
      },
      products: catalog.map((entry) => ({
        product: entry.product.id,
        prices: [entry.prices.MONTHLY.id, entry.prices.ANNUAL.id],
      })),
    },
  };
  const input = {
    business_profile: { headline: "Gerencie seu plano e seus pagamentos do ClipForge." },
    default_return_url: webUrl,
    features,
    metadata: { managedBy: "clipforge-stripe-setup" },
  };

  if (requestedId) {
    const configuration = await stripe.billingPortal.configurations.update(requestedId, input);
    console.log(`Portal atualizado: ${configuration.id}`);
    return configuration;
  }
  const configuration = await stripe.billingPortal.configurations.create(input);
  console.log(`Portal criado: ${configuration.id}`);
  return configuration;
}

async function ensureWebhook() {
  if (!webhookUrl) return null;
  const endpoints = await listAll((startingAfter) => stripe.webhookEndpoints.list({
    limit: 100,
    ...(startingAfter ? { starting_after: startingAfter } : {}),
  }));
  const existing = endpoints.find((endpoint) => endpoint.url === webhookUrl && endpoint.status === "enabled");
  if (existing) {
    const endpoint = await stripe.webhookEndpoints.update(existing.id, {
      enabled_events: STRIPE_WEBHOOK_EVENTS,
      description: "ClipForge subscriptions",
      metadata: { managedBy: "clipforge-stripe-setup" },
    });
    console.log(`Webhook atualizado: ${endpoint.id}`);
    return { endpoint, secret: null };
  }
  const endpoint = await stripe.webhookEndpoints.create({
    url: webhookUrl,
    enabled_events: STRIPE_WEBHOOK_EVENTS,
    description: "ClipForge subscriptions",
    metadata: { managedBy: "clipforge-stripe-setup" },
  });
  console.log(`Webhook criado: ${endpoint.id}`);
  return { endpoint, secret: endpoint.secret || null };
}

async function writeConfigurationToEnv(values) {
  const envPath = path.resolve(".env");
  const temporaryPath = `${envPath}.stripe-setup.tmp`;
  const current = await readFile(envPath, "utf8").catch(() => "");
  await writeFile(temporaryPath, upsertEnvValues(current, values), { encoding: "utf8", mode: 0o600 });
  await rename(temporaryPath, envPath);
  console.log("Arquivo .env atualizado com os identificadores gerados.");
}

async function main() {
  const account = await stripe.accounts.retrieve();
  console.log(`Conta Stripe conectada: ${account.id} (${secretKey.startsWith("sk_live_") ? "produção" : "teste"})`);

  const products = await listAll((startingAfter) => stripe.products.list({
    limit: 100,
    ...(startingAfter ? { starting_after: startingAfter } : {}),
  }));
  const catalog = [];
  for (const entry of STRIPE_CATALOG) {
    const product = await ensureProduct(entry, products);
    const monthly = await ensurePrice(product, entry, "MONTHLY", entry.prices.MONTHLY);
    const annual = await ensurePrice(product, entry, "ANNUAL", entry.prices.ANNUAL);
    await stripe.products.update(product.id, { default_price: monthly.id });
    catalog.push({ ...entry, product, prices: { MONTHLY: monthly, ANNUAL: annual } });
  }

  const portal = await ensurePortalConfiguration(catalog);
  const webhook = await ensureWebhook();
  const values = {
    STRIPE_PRICE_STARTER_MONTHLY: catalog[0].prices.MONTHLY.id,
    STRIPE_PRICE_STARTER_ANNUAL: catalog[0].prices.ANNUAL.id,
    STRIPE_PRICE_PRO_MONTHLY: catalog[1].prices.MONTHLY.id,
    STRIPE_PRICE_PRO_ANNUAL: catalog[1].prices.ANNUAL.id,
    STRIPE_PORTAL_CONFIGURATION_ID: portal.id,
    ...(webhookUrl ? { STRIPE_WEBHOOK_URL: webhookUrl } : {}),
    ...(webhook?.secret ? { STRIPE_WEBHOOK_SECRET: webhook.secret } : {}),
  };

  if (writeEnv) await writeConfigurationToEnv(values);
  console.log("\nConfiguração gerada:");
  for (const [name, value] of Object.entries(values)) {
    const displayed = name.includes("SECRET") && writeEnv ? "[gravado com segurança no .env]" : value;
    console.log(`${name}=${displayed}`);
  }
  if (!webhookUrl) {
    console.log("\nWebhook público não criado. Em desenvolvimento, use o Stripe CLI com encaminhamento para localhost:3333/v1/billing/webhook.");
  } else if (!webhook?.secret) {
    console.log("\nO webhook já existia e seu segredo não pode ser recuperado pela API. Confirme no Dashboard se o STRIPE_WEBHOOK_SECRET do .env pertence a esse endpoint.");
  }
}

await main();
