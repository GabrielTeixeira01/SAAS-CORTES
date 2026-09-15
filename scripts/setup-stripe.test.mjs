import assert from "node:assert/strict";
import test from "node:test";

import {
  STRIPE_CATALOG,
  STRIPE_WEBHOOK_EVENTS,
  isMatchingRecurringPrice,
  upsertEnvValues,
} from "./stripe-config.mjs";

test("the Stripe catalog matches the application plans", () => {
  assert.deepEqual(STRIPE_CATALOG.map((entry) => entry.slug), ["STARTER", "PRO"]);
  assert.equal(STRIPE_CATALOG[0].prices.MONTHLY.amount, 5_900);
  assert.equal(STRIPE_CATALOG[0].prices.ANNUAL.amount, 56_640);
  assert.equal(STRIPE_CATALOG[1].prices.MONTHLY.amount, 11_900);
  assert.equal(STRIPE_CATALOG[1].prices.ANNUAL.amount, 114_240);
});

test("the webhook catalog covers the subscription lifecycle", () => {
  assert.ok(STRIPE_WEBHOOK_EVENTS.includes("checkout.session.completed"));
  assert.ok(STRIPE_WEBHOOK_EVENTS.includes("customer.subscription.updated"));
  assert.ok(STRIPE_WEBHOOK_EVENTS.includes("customer.subscription.deleted"));
  assert.ok(STRIPE_WEBHOOK_EVENTS.includes("invoice.paid"));
  assert.ok(STRIPE_WEBHOOK_EVENTS.includes("invoice.payment_failed"));
});

test("recurring prices must match amount, currency and interval", () => {
  const price = {
    active: true,
    currency: "brl",
    unit_amount: 4_800,
    recurring: { interval: "month", interval_count: 1 },
  };
  assert.equal(isMatchingRecurringPrice(price, { amount: 4_800, interval: "month" }), true);
  assert.equal(isMatchingRecurringPrice(price, { amount: 4_900, interval: "month" }), false);
  assert.equal(isMatchingRecurringPrice(price, { amount: 4_800, interval: "year" }), false);
});

test("environment updates preserve unrelated configuration", () => {
  const result = upsertEnvValues("PORT=3333\nSTRIPE_PRICE_STARTER_MONTHLY=old\n", {
    STRIPE_PRICE_STARTER_MONTHLY: "price_new",
    STRIPE_PORTAL_CONFIGURATION_ID: "bpc_123",
  });
  assert.equal(
    result,
    "PORT=3333\nSTRIPE_PRICE_STARTER_MONTHLY=price_new\nSTRIPE_PORTAL_CONFIGURATION_ID=bpc_123\n",
  );
});
