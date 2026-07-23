import type { FastifyPluginAsync } from "fastify";
import Stripe from "stripe";
import {
  SubscriptionPlan,
  SubscriptionProvider,
  SubscriptionStatus,
  prisma,
} from "@clipforge/database";
import {
  AppError,
  createBillingPortalSessionSchema,
  createCheckoutSessionSchema,
} from "@clipforge/shared";
import { getEnv } from "../config/env.js";
import { parseWith, requireCurrentUser } from "../lib/http.js";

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

function inferPlan(priceId: string | null): SubscriptionPlan | null {
  if (!priceId) return null;
  const env = getEnv();
  if (priceId === env.STRIPE_PRICE_BUSINESS) return SubscriptionPlan.BUSINESS;
  if (priceId === env.STRIPE_PRICE_PRO) return SubscriptionPlan.PRO;
  if (priceId === env.STRIPE_PRICE_CREATOR) return SubscriptionPlan.CREATOR;
  return null;
}

function minutesForPlan(plan: SubscriptionPlan): number {
  const env = getEnv();
  if (plan === SubscriptionPlan.BUSINESS) return env.PLAN_BUSINESS_MINUTES;
  if (plan === SubscriptionPlan.PRO) return env.PLAN_PRO_MINUTES;
  if (plan === SubscriptionPlan.CREATOR) return env.PLAN_CREATOR_MINUTES;
  return env.FREE_MONTHLY_MINUTES;
}

function assertReturnUrl(value: string): void {
  const configuredOrigin = new URL(getEnv().WEB_URL).origin;
  if (new URL(value).origin !== configuredOrigin) {
    throw new AppError("VALIDATION_ERROR", "Checkout return URLs must use the configured web origin", 400);
  }
}

function unixDate(value: number | null | undefined): Date | null {
  return value ? new Date(value * 1_000) : null;
}

async function syncStripeSubscription(subscription: Stripe.Subscription): Promise<void> {
  const customerId =
    typeof subscription.customer === "string"
      ? subscription.customer
      : subscription.customer.id;
  const priceId = subscription.items.data[0]?.price.id ?? null;
  const inferredPlan = inferPlan(priceId);
  const metadataUserId = subscription.metadata.userId;
  const existing = await prisma.subscription.findFirst({
    where: {
      OR: [
        { providerCustomerId: customerId },
        { providerSubscriptionId: subscription.id },
        ...(metadataUserId ? [{ userId: metadataUserId }] : []),
      ],
    },
  });
  if (!existing && !metadataUserId) return;
  const plan = inferredPlan ?? existing?.plan ?? SubscriptionPlan.FREE;

  const data = {
    provider: SubscriptionProvider.STRIPE,
    providerCustomerId: customerId,
    providerSubscriptionId: subscription.id,
    providerPriceId: priceId,
    plan,
    status: mapSubscriptionStatus(subscription.status),
    monthlyMinuteLimit: minutesForPlan(plan),
    cancelAtPeriodEnd: subscription.cancel_at_period_end,
    currentPeriodStart: unixDate(subscription.current_period_start),
    currentPeriodEnd: unixDate(subscription.current_period_end),
    trialEndsAt: unixDate(subscription.trial_end),
    cancelAt: unixDate(subscription.cancel_at),
    canceledAt: unixDate(subscription.canceled_at),
    endedAt: unixDate(subscription.ended_at),
  };
  if (existing) {
    await prisma.subscription.update({ where: { id: existing.id }, data });
  } else {
    await prisma.subscription.create({ data: { ...data, userId: metadataUserId! } });
  }
}

export const billingRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.post("/billing/checkout", async (request, reply) => {
    const env = getEnv();
    const user = requireCurrentUser(request);
    const input = parseWith(createCheckoutSessionSchema, request.body);
    if (env.stripePriceIds.size === 0) {
      throw new AppError("INTERNAL_ERROR", "No Stripe prices are configured", 503);
    }
    if (!env.stripePriceIds.has(input.priceId)) {
      throw new AppError("VALIDATION_ERROR", "Unknown subscription price", 400);
    }
    assertReturnUrl(input.successUrl);
    assertReturnUrl(input.cancelUrl);

    let subscription = await prisma.subscription.findUnique({ where: { userId: user.id } });
    if (
      subscription?.providerSubscriptionId &&
      subscription.status !== SubscriptionStatus.CANCELED &&
      subscription.status !== SubscriptionStatus.INCOMPLETE_EXPIRED
    ) {
      throw new AppError(
        "CONFLICT",
        "An existing subscription must be managed before starting another checkout",
        409,
      );
    }
    if (!subscription) {
      const customer = await stripe().customers.create({
        email: user.email,
        ...(user.name ? { name: user.name } : {}),
        metadata: { userId: user.id },
      });
      try {
        subscription = await prisma.subscription.create({
          data: {
            userId: user.id,
            provider: SubscriptionProvider.STRIPE,
            providerCustomerId: customer.id,
            plan: SubscriptionPlan.FREE,
            status: SubscriptionStatus.INCOMPLETE,
            monthlyMinuteLimit: env.FREE_MONTHLY_MINUTES,
          },
        });
      } catch (error) {
        const concurrent = await prisma.subscription.findUnique({ where: { userId: user.id } });
        if (!concurrent) throw error;
        subscription = concurrent;
        await stripe().customers.del(customer.id).catch((cleanupError) => {
          request.log.warn({ err: cleanupError, customerId: customer.id }, "Could not remove duplicate Stripe customer");
        });
      }
    }

    const openSessions = await stripe().checkout.sessions.list({
      customer: subscription.providerCustomerId,
      status: "open",
      limit: 10,
    });
    const openSession = openSessions.data.find(
      (candidate) => candidate.metadata?.priceId === input.priceId,
    );
    if (openSession?.url) {
      return reply.code(200).send({ id: openSession.id, url: openSession.url, reused: true });
    }

    const session = await stripe().checkout.sessions.create(
      {
        mode: "subscription",
        customer: subscription.providerCustomerId,
        client_reference_id: user.id,
        line_items: [{ price: input.priceId, quantity: 1 }],
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
        allow_promotion_codes: true,
        subscription_data: { metadata: { userId: user.id } },
        metadata: { userId: user.id, priceId: input.priceId },
      },
      {
        // Collapses concurrent double-clicks while still allowing a fresh session later.
        idempotencyKey: `checkout:${user.id}:${input.priceId}:${Math.floor(Date.now() / 1_800_000)}`,
      },
    );
    if (!session.url) throw new AppError("INTERNAL_ERROR", "Stripe did not return a checkout URL", 502);
    return reply.code(201).send({ id: session.id, url: session.url });
  });

  fastify.get("/billing/subscription", async (request) => {
    const user = requireCurrentUser(request);
    const env = getEnv();
    const subscription = await prisma.subscription.findUnique({ where: { userId: user.id } });
    const now = new Date();
    const usage = await prisma.usagePeriod.findFirst({
      where: { userId: user.id, periodStart: { lte: now }, periodEnd: { gt: now } },
      orderBy: { periodStart: "desc" },
    });
    return {
      plans: [
        { plan: SubscriptionPlan.CREATOR, monthlyMinuteLimit: env.PLAN_CREATOR_MINUTES },
        { plan: SubscriptionPlan.PRO, monthlyMinuteLimit: env.PLAN_PRO_MINUTES },
        { plan: SubscriptionPlan.BUSINESS, monthlyMinuteLimit: env.PLAN_BUSINESS_MINUTES },
      ],
      subscription: subscription
        ? {
            plan: subscription.plan,
            status: subscription.status,
            monthlyMinuteLimit: subscription.monthlyMinuteLimit,
            cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
            currentPeriodEnd: subscription.currentPeriodEnd,
          }
        : {
            plan: SubscriptionPlan.FREE,
            status: null,
            monthlyMinuteLimit: env.FREE_MONTHLY_MINUTES,
          },
      usage: usage
        ? {
            includedSeconds: usage.includedSeconds,
            usedSeconds: usage.usedSeconds,
            reservedSeconds: usage.reservedSeconds,
            periodStart: usage.periodStart,
            periodEnd: usage.periodEnd,
          }
        : null,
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
    const session = await stripe().billingPortal.sessions.create({
      customer: subscription.providerCustomerId,
      return_url: input.returnUrl,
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

      if (
        event.type === "customer.subscription.created" ||
        event.type === "customer.subscription.updated" ||
        event.type === "customer.subscription.deleted"
      ) {
        let current = event.data.object;
        try {
          current = await stripe().subscriptions.retrieve(current.id);
        } catch (error) {
          request.log.warn({ err: error, subscriptionId: current.id }, "Could not refresh Stripe subscription state");
        }
        await syncStripeSubscription(current);
      } else if (event.type === "checkout.session.completed") {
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
              ...(stripeSubscriptionId
                ? { providerSubscriptionId: stripeSubscriptionId }
                : {}),
            },
          });
        }
      }
      return reply.send({ received: true });
    },
  );
};
