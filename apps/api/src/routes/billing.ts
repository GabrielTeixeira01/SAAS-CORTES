import type { FastifyPluginAsync } from "fastify";
import Stripe from "stripe";
import {
  BillingCycle,
  Prisma,
  SubscriptionProvider,
  SubscriptionStatus,
  grantSubscriptionCycleCredits,
  ensureCreditAccountCurrent,
  prisma,
} from "@clipforge/database";
import {
  AppError,
  createBillingPortalSessionSchema,
  createCheckoutSessionSchema,
  paginationQuerySchema,
  type BillingCycleValue,
  type PaidPlanSlug,
} from "@clipforge/shared";
import { getEnv } from "../config/env.js";
import { parseWith, requireCurrentUser, requireVerifiedUser } from "../lib/http.js";

let stripeClient: Stripe | undefined;

function stripe(): Stripe {
  const key = getEnv().STRIPE_SECRET_KEY;
  if (!key) throw new AppError("INTERNAL_ERROR", "Billing is not configured", 503);
  stripeClient ??= new Stripe(key);
  return stripeClient;
}

function mapSubscriptionStatus(status: Stripe.Subscription.Status): SubscriptionStatus {
  const mapped = status.toUpperCase() as keyof typeof SubscriptionStatus;
  return SubscriptionStatus[mapped] ?? SubscriptionStatus.INCOMPLETE;
}

function inferPrice(priceId: string | null): {
  plan: PaidPlanSlug;
  billingCycle: BillingCycleValue;
} | null {
  if (!priceId) return null;
  const prices = getEnv().stripePrices;
  for (const plan of ["STARTER", "PRO"] as const) {
    for (const billingCycle of ["MONTHLY", "ANNUAL"] as const) {
      if (prices[plan][billingCycle] === priceId) return { plan, billingCycle };
    }
  }
  return null;
}

function assertReturnUrl(value: string): void {
  const configuredOrigin = new URL(getEnv().WEB_URL).origin;
  if (new URL(value).origin !== configuredOrigin) {
    throw new AppError(
      "VALIDATION_ERROR",
      "Checkout return URLs must use the configured web origin",
      400,
    );
  }
}

function unixDate(value: number | null | undefined): Date | null {
  return value ? new Date(value * 1_000) : null;
}

function isEntitledStatus(status: SubscriptionStatus): boolean {
  return status === SubscriptionStatus.ACTIVE || status === SubscriptionStatus.TRIALING;
}

export async function syncStripeSubscription(subscription: Stripe.Subscription): Promise<void> {
  const customerId =
    typeof subscription.customer === "string"
      ? subscription.customer
      : subscription.customer.id;
  const priceId = subscription.items.data[0]?.price.id ?? null;
  const inferred = inferPrice(priceId);
  const metadataUserId = subscription.metadata.userId;
  const existing = await prisma.subscription.findFirst({
    where: {
      OR: [
        { providerCustomerId: customerId },
        { providerSubscriptionId: subscription.id },
        ...(metadataUserId ? [{ userId: metadataUserId }] : []),
      ],
    },
    include: { plan: true },
  });
  if (!existing && (!metadataUserId || !inferred)) return;

  const plan = inferred
    ? await prisma.plan.findUnique({ where: { slug: inferred.plan } })
    : existing?.plan;
  if (!plan) return;

  const status = mapSubscriptionStatus(subscription.status);
  const currentPeriodStart = unixDate(subscription.current_period_start);
  const currentPeriodEnd = unixDate(subscription.current_period_end);
  const data = {
    provider: SubscriptionProvider.STRIPE,
    providerCustomerId: customerId,
    providerSubscriptionId: subscription.id,
    providerPriceId: priceId,
    planId: plan.id,
    billingCycle: inferred?.billingCycle === "ANNUAL"
      ? BillingCycle.ANNUAL
      : inferred?.billingCycle === "MONTHLY"
        ? BillingCycle.MONTHLY
        : existing?.billingCycle ?? BillingCycle.MONTHLY,
    status,
    monthlyCreditLimit: plan.monthlyCredits,
    cancelAtPeriodEnd: subscription.cancel_at_period_end,
    currentPeriodStart,
    currentPeriodEnd,
    trialEndsAt: unixDate(subscription.trial_end),
    cancelAt: unixDate(subscription.cancel_at),
    canceledAt: unixDate(subscription.canceled_at),
    endedAt: unixDate(subscription.ended_at),
  };

  const saved = existing
    ? await prisma.subscription.update({ where: { id: existing.id }, data })
    : await prisma.subscription.create({ data: { ...data, userId: metadataUserId! } });

  if (!isEntitledStatus(status) || !currentPeriodStart || plan.slug === "FREE") return;
  const newlyActivated = !existing || !isEntitledStatus(existing.status);
  const planChanged = existing?.planId !== plan.id;
  const periodChanged = existing?.currentPeriodStart?.getTime() !== currentPeriodStart.getTime();
  if (newlyActivated || planChanged || periodChanged) {
    await grantSubscriptionCycleCredits({
      subscriptionId: saved.id,
      cycleStartedAt: currentPeriodStart,
      type: newlyActivated || planChanged ? "SUBSCRIPTION_START" : "SUBSCRIPTION_RENEWAL",
      preserveExistingBalance: newlyActivated,
      idempotencyKey: `stripe-credit-sync:${saved.id}:${existing?.updatedAt.toISOString() ?? "new"}:${plan.id}:${currentPeriodStart.toISOString()}`,
    });
  }
}

async function syncInvoiceSubscription(invoice: Stripe.Invoice): Promise<void> {
  const subscriptionId =
    typeof invoice.subscription === "string"
      ? invoice.subscription
      : invoice.subscription?.id;
  if (!subscriptionId) return;
  await syncStripeSubscription(await stripe().subscriptions.retrieve(subscriptionId));
}

async function processStripeEvent(event: Stripe.Event, log: {
  warn: (input: unknown, message: string) => void;
}): Promise<void> {
  if (
    event.type === "customer.subscription.created" ||
    event.type === "customer.subscription.updated" ||
    event.type === "customer.subscription.deleted"
  ) {
    let current = event.data.object;
    try {
      current = await stripe().subscriptions.retrieve(current.id);
    } catch (error) {
      log.warn(
        { err: error, subscriptionId: current.id },
        "Could not refresh Stripe subscription state",
      );
    }
    await syncStripeSubscription(current);
    return;
  }

  if (event.type === "invoice.paid" || event.type === "invoice.payment_failed") {
    await syncInvoiceSubscription(event.data.object);
    return;
  }

  if (event.type === "checkout.session.completed") {
    const session = event.data.object;
    const userId = session.client_reference_id ?? session.metadata?.userId;
    const customerId =
      typeof session.customer === "string" ? session.customer : session.customer?.id;
    const stripeSubscriptionId =
      typeof session.subscription === "string"
        ? session.subscription
        : session.subscription?.id;
    if (userId && customerId) {
      await prisma.subscription.updateMany({
        where: { userId },
        data: {
          providerCustomerId: customerId,
          ...(stripeSubscriptionId ? { providerSubscriptionId: stripeSubscriptionId } : {}),
        },
      });
    }
  }
}

export const billingRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get("/billing/plans", { config: { auth: false } }, async () => {
    const plans = await prisma.plan.findMany({
      where: { active: true },
      orderBy: { monthlyPrice: "asc" },
    });
    return {
      plans: plans.map((plan) => ({
        plan: plan.slug,
        name: plan.name,
        monthlyPrice: Number(plan.monthlyPrice),
        annualPrice: plan.annualPrice === null ? null : Number(plan.annualPrice),
        monthlyCredits: plan.monthlyCredits,
      })),
    };
  });

  fastify.post("/billing/checkout", async (request, reply) => {
    const env = getEnv();
    const user = requireVerifiedUser(request);
    const input = parseWith(createCheckoutSessionSchema, request.body);
    const priceId = env.stripePrices[input.plan][input.billingCycle];
    if (!priceId) {
      throw new AppError("INTERNAL_ERROR", "The selected Stripe price is not configured", 503);
    }
    assertReturnUrl(input.successUrl);
    assertReturnUrl(input.cancelUrl);

    let subscription = await prisma.subscription.findUnique({ where: { userId: user.id } });
    if (
      subscription?.providerSubscriptionId &&
      subscription.status !== SubscriptionStatus.CANCELED &&
      subscription.status !== SubscriptionStatus.EXPIRED &&
      subscription.status !== SubscriptionStatus.INCOMPLETE_EXPIRED
    ) {
      throw new AppError(
        "CONFLICT",
        "Use the billing portal to change an existing subscription",
        409,
      );
    }

    if (!subscription) {
      const [customer, freePlan] = await Promise.all([
        stripe().customers.create({
          email: user.email,
          ...(user.name ? { name: user.name } : {}),
          metadata: { userId: user.id },
        }),
        prisma.plan.findUniqueOrThrow({ where: { slug: "FREE" } }),
      ]);
      try {
        subscription = await prisma.subscription.create({
          data: {
            userId: user.id,
            planId: freePlan.id,
            provider: SubscriptionProvider.STRIPE,
            providerCustomerId: customer.id,
            status: SubscriptionStatus.INCOMPLETE,
            monthlyCreditLimit: freePlan.monthlyCredits,
          },
        });
      } catch (error) {
        const concurrent = await prisma.subscription.findUnique({ where: { userId: user.id } });
        if (!concurrent) throw error;
        subscription = concurrent;
        await stripe().customers.del(customer.id).catch((cleanupError) => {
          request.log.warn(
            { err: cleanupError, customerId: customer.id },
            "Could not remove duplicate Stripe customer",
          );
        });
      }
    }

    const openSessions = await stripe().checkout.sessions.list({
      customer: subscription.providerCustomerId,
      status: "open",
      limit: 10,
    });
    const sessionKey = `${input.plan}:${input.billingCycle}`;
    const openSession = openSessions.data.find(
      (candidate) => candidate.metadata?.selection === sessionKey,
    );
    if (openSession?.url) {
      return reply.send({ id: openSession.id, url: openSession.url, reused: true });
    }

    const session = await stripe().checkout.sessions.create(
      {
        mode: "subscription",
        customer: subscription.providerCustomerId,
        client_reference_id: user.id,
        line_items: [{ price: priceId, quantity: 1 }],
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
        allow_promotion_codes: true,
        subscription_data: { metadata: { userId: user.id } },
        metadata: { userId: user.id, selection: sessionKey },
      },
      {
        idempotencyKey: `checkout:${user.id}:${sessionKey}:${Math.floor(Date.now() / 1_800_000)}`,
      },
    );
    if (!session.url) {
      throw new AppError("INTERNAL_ERROR", "Stripe did not return a checkout URL", 502);
    }
    return reply.code(201).send({ id: session.id, url: session.url });
  });

  fastify.get("/billing/subscription", async (request) => {
    const user = requireCurrentUser(request);
    await ensureCreditAccountCurrent(user.id);
    const [plans, subscription, wallet, transactions] = await Promise.all([
      prisma.plan.findMany({ where: { active: true }, orderBy: { monthlyPrice: "asc" } }),
      prisma.subscription.findUnique({ where: { userId: user.id }, include: { plan: true } }),
      prisma.creditWallet.findUniqueOrThrow({ where: { userId: user.id } }),
      prisma.creditTransaction.findMany({
        where: { userId: user.id },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 20,
      }),
    ]);
    const freePlan = plans.find((plan) => plan.slug === "FREE");
    return {
      plans: plans.map((plan) => ({
        plan: plan.slug,
        name: plan.name,
        monthlyPrice: Number(plan.monthlyPrice),
        annualPrice: plan.annualPrice === null ? null : Number(plan.annualPrice),
        monthlyCredits: plan.monthlyCredits,
      })),
      subscription: subscription
        ? {
            plan: subscription.plan.slug,
            status: subscription.status,
            billingCycle: subscription.billingCycle,
            monthlyCreditLimit: subscription.monthlyCreditLimit,
            cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
            currentPeriodEnd: subscription.currentPeriodEnd,
            nextCreditResetAt: subscription.nextCreditResetAt,
          }
        : {
            plan: "FREE" as const,
            status: null,
            billingCycle: null,
            monthlyCreditLimit: freePlan?.monthlyCredits ?? 54,
            cancelAtPeriodEnd: false,
            currentPeriodEnd: null,
            nextCreditResetAt: null,
          },
      wallet: { balance: wallet.balance, updatedAt: wallet.updatedAt },
      transactions,
    };
  });

  fastify.get("/billing/credits/transactions", async (request) => {
    const user = requireCurrentUser(request);
    const input = parseWith(paginationQuerySchema, request.query);
    const transactions = await prisma.creditTransaction.findMany({
      where: { userId: user.id },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: input.limit + 1,
      ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
    });
    const hasMore = transactions.length > input.limit;
    if (hasMore) transactions.pop();
    return {
      transactions,
      nextCursor: hasMore ? transactions.at(-1)?.id ?? null : null,
    };
  });

  fastify.post("/billing/portal", async (request, reply) => {
    const user = requireCurrentUser(request);
    const input = parseWith(createBillingPortalSessionSchema, request.body);
    assertReturnUrl(input.returnUrl);
    const subscription = await prisma.subscription.findUnique({ where: { userId: user.id } });
    if (!subscription?.providerCustomerId) {
      throw new AppError("NOT_FOUND", "No Stripe customer is available for this account", 404);
    }
    const portalConfigurationId = getEnv().STRIPE_PORTAL_CONFIGURATION_ID;
    const session = await stripe().billingPortal.sessions.create({
      customer: subscription.providerCustomerId,
      return_url: input.returnUrl,
      ...(portalConfigurationId ? { configuration: portalConfigurationId } : {}),
    });
    return reply.code(201).send({ url: session.url });
  });

  fastify.post(
    "/billing/webhook",
    {
      config: {
        auth: false,
        rawBody: true,
        rateLimit: { max: 600, timeWindow: "1 minute" },
      },
    },
    async (request, reply) => {
      const env = getEnv();
      if (!env.STRIPE_WEBHOOK_SECRET) {
        throw new AppError("INTERNAL_ERROR", "Stripe webhooks are not configured", 503);
      }
      const signature = request.headers["stripe-signature"];
      if (typeof signature !== "string" || !request.rawBody) {
        throw new AppError("BAD_REQUEST", "Missing Stripe signature or raw request body", 400);
      }
      let event: Stripe.Event;
      try {
        event = stripe().webhooks.constructEvent(
          request.rawBody,
          signature,
          env.STRIPE_WEBHOOK_SECRET,
        );
      } catch (error) {
        request.log.warn({ err: error }, "Rejected invalid Stripe webhook signature");
        throw new AppError("BAD_REQUEST", "Invalid Stripe webhook signature", 400);
      }

      const alreadyProcessed = await prisma.webhookEvent.findUnique({
        where: { provider_eventId: { provider: "STRIPE", eventId: event.id } },
      });
      if (alreadyProcessed) return reply.send({ received: true, duplicate: true });

      await processStripeEvent(event, request.log);
      try {
        await prisma.webhookEvent.create({
          data: { provider: "STRIPE", eventId: event.id, type: event.type },
        });
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) {
          throw error;
        }
      }
      return reply.send({ received: true });
    },
  );
};
