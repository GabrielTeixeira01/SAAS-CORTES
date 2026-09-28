export const STRIPE_CATALOG = [
  {
    slug: "STARTER",
    name: "ClipForge Lite",
    description: "120 créditos por mês para criação e edição de clipes.",
    prices: {
      MONTHLY: { amount: 3_990, interval: "month", nickname: "Lite mensal" },
      ANNUAL: { amount: 38_304, interval: "year", nickname: "Lite anual" },
    },
  },
  {
    slug: "PRO",
    name: "ClipForge Creator",
    description: "360 créditos por mês para operações com maior volume.",
    prices: {
      MONTHLY: { amount: 6_990, interval: "month", nickname: "Creator mensal" },
      ANNUAL: { amount: 67_104, interval: "year", nickname: "Creator anual" },
    },
  },
];

export const STRIPE_WEBHOOK_EVENTS = [
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.paid",
  "invoice.payment_failed",
];

export function isMatchingRecurringPrice(price, specification) {
  return Boolean(
    price.active &&
    price.currency === "brl" &&
    price.unit_amount === specification.amount &&
    price.recurring?.interval === specification.interval &&
    price.recurring?.interval_count === 1,
  );
}

export function upsertEnvValues(contents, values) {
  const newline = contents.includes("\r\n") ? "\r\n" : "\n";
  const lines = contents.length > 0 ? contents.split(/\r?\n/) : [];
  if (lines.at(-1) === "") lines.pop();

  for (const [name, value] of Object.entries(values)) {
    const line = `${name}=${value}`;
    const index = lines.findIndex((candidate) => candidate.startsWith(`${name}=`));
    if (index >= 0) lines[index] = line;
    else lines.push(line);
  }

  return `${lines.join(newline)}${newline}`;
}
