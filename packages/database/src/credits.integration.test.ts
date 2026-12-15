import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import {
  BillingCycle,
  CreditTransactionType,
  ProcessingJobStatus,
  ProcessingStage,
  ProcessingJobType,
  SubscriptionStatus,
  VideoSourceType,
  VideoStatus,
} from "@prisma/client";
import { FREE_SIGNUP_CREDITS } from "@clipforge/shared";
import {
  CreditLedgerError,
  consumeProcessingCredits,
  ensureCreditWallet,
  expireEndedSubscriptionCredits,
  grantSubscriptionCycleCredits,
  renewSubscriptionCredits,
  refundProcessingCredits,
  reserveProcessingCredits,
} from "./credits.js";
import { prisma } from "./client.js";

const integration = describe.skipIf(process.env.RUN_CREDIT_INTEGRATION_TESTS !== "1");
const createdUserIds: string[] = [];

async function createUser(options: { local?: boolean; verified?: boolean } = {}) {
  const token = randomUUID();
  const user = await prisma.user.create({
    data: {
      authProvider: options.local ? "LOCAL" : "NEXTAUTH",
      authProviderUserId: `credit-test-${token}`,
      email: `credit-test-${token}@example.test`,
      ...(options.verified ? { emailVerifiedAt: new Date() } : {}),
    },
  });
  createdUserIds.push(user.id);
  return user;
}

async function createProcessingJob(userId: string) {
  const project = await prisma.project.create({
    data: { userId, name: "Credit integration test" },
  });
  const video = await prisma.video.create({
    data: {
      projectId: project.id,
      sourceType: VideoSourceType.UPLOAD,
      status: VideoStatus.QUEUED,
    },
  });
  const job = await prisma.processingJob.create({
    data: {
      projectId: project.id,
      videoId: video.id,
      type: ProcessingJobType.FULL_PIPELINE,
      status: ProcessingJobStatus.QUEUED,
      stage: ProcessingStage.QUEUED,
    },
  });
  return { project, video, job };
}

afterEach(async () => {
  if (createdUserIds.length === 0) return;
  await prisma.user.deleteMany({ where: { id: { in: createdUserIds.splice(0) } } });
});

afterAll(async () => {
  await prisma.$disconnect();
});

integration("credit ledger integration", () => {
  it("grants the configured signup credits exactly once under concurrency", async () => {
    const user = await createUser();
    await Promise.all(Array.from({ length: 6 }, () => ensureCreditWallet(user.id)));
    const [wallet, grants] = await Promise.all([
      prisma.creditWallet.findUniqueOrThrow({ where: { userId: user.id } }),
      prisma.creditTransaction.count({
        where: { userId: user.id, type: CreditTransactionType.FREE_SIGNUP },
      }),
    ]);
    expect(wallet.balance).toBe(FREE_SIGNUP_CREDITS);
    expect(grants).toBe(1);
  });

  it("does not let an unverified local account consume signup credits", async () => {
    const user = await createUser({ local: true });
    await ensureCreditWallet(user.id);
    const { video, job } = await createProcessingJob(user.id);
    await expect(reserveProcessingCredits({
      processingJobId: job.id,
      userId: user.id,
      videoId: video.id,
      credits: 1,
    })).rejects.toMatchObject({ code: "EMAIL_NOT_VERIFIED" });
    expect((await prisma.creditWallet.findUniqueOrThrow({ where: { userId: user.id } })).balance).toBe(FREE_SIGNUP_CREDITS);

    await prisma.user.update({
      where: { id: user.id },
      data: { emailVerifiedAt: new Date() },
    });
    await reserveProcessingCredits({
      processingJobId: job.id,
      userId: user.id,
      videoId: video.id,
      credits: 1,
    });
    expect((await prisma.creditWallet.findUniqueOrThrow({ where: { userId: user.id } })).balance).toBe(FREE_SIGNUP_CREDITS - 1);
  });

  it("never allows concurrent processing debits to make the balance negative", async () => {
    const user = await createUser();
    await ensureCreditWallet(user.id);
    await prisma.creditWallet.update({ where: { userId: user.id }, data: { balance: 1 } });
    const first = await createProcessingJob(user.id);
    const second = await createProcessingJob(user.id);
    const results = await Promise.allSettled([
      reserveProcessingCredits({
        processingJobId: first.job.id,
        userId: user.id,
        videoId: first.video.id,
        credits: 1,
      }),
      reserveProcessingCredits({
        processingJobId: second.job.id,
        userId: user.id,
        videoId: second.video.id,
        credits: 1,
      }),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejection = results.find((result) => result.status === "rejected");
    expect(rejection?.status === "rejected" && rejection.reason).toBeInstanceOf(CreditLedgerError);
    const wallet = await prisma.creditWallet.findUniqueOrThrow({ where: { userId: user.id } });
    expect(wallet.balance).toBe(0);
  });

  it("refunds a consumed processing debit exactly once after failure", async () => {
    const user = await createUser();
    await ensureCreditWallet(user.id);
    await prisma.creditWallet.update({ where: { userId: user.id }, data: { balance: 10 } });
    const { video, job } = await createProcessingJob(user.id);
    await reserveProcessingCredits({
      processingJobId: job.id,
      userId: user.id,
      videoId: video.id,
      credits: 3,
    });
    await consumeProcessingCredits(job.id);

    await Promise.all([refundProcessingCredits(job.id), refundProcessingCredits(job.id)]);

    const [wallet, refunds] = await Promise.all([
      prisma.creditWallet.findUniqueOrThrow({ where: { userId: user.id } }),
      prisma.creditTransaction.count({
        where: {
          processingJobId: job.id,
          type: CreditTransactionType.VIDEO_PROCESSING_REFUND,
        },
      }),
    ]);
    expect(wallet.balance).toBe(10);
    expect(refunds).toBe(1);
  });
  it("adds the first plan allowance to the existing balance and ignores a duplicate grant", async () => {
    const user = await createUser();
    await ensureCreditWallet(user.id);
    await prisma.creditWallet.update({ where: { userId: user.id }, data: { balance: 17 } });
    const plan = await prisma.plan.findUniqueOrThrow({ where: { slug: "STARTER" } });
    const cycleStartedAt = new Date("2026-01-10T12:00:00.000Z");
    const subscription = await prisma.subscription.create({
      data: {
        userId: user.id,
        planId: plan.id,
        providerCustomerId: `cus_${randomUUID()}`,
        providerSubscriptionId: `sub_${randomUUID()}`,
        billingCycle: BillingCycle.MONTHLY,
        status: SubscriptionStatus.ACTIVE,
        monthlyCreditLimit: plan.monthlyCredits,
        currentPeriodStart: cycleStartedAt,
        currentPeriodEnd: new Date("2026-02-10T12:00:00.000Z"),
      },
    });
    const input = {
      subscriptionId: subscription.id,
      cycleStartedAt,
      type: "SUBSCRIPTION_START" as const,
      preserveExistingBalance: true,
    };
    await Promise.all([grantSubscriptionCycleCredits(input), grantSubscriptionCycleCredits(input)]);
    const wallet = await prisma.creditWallet.findUniqueOrThrow({ where: { userId: user.id } });
    const grants = await prisma.creditTransaction.count({
      where: { subscriptionId: subscription.id, type: CreditTransactionType.SUBSCRIPTION_START },
    });
    expect(wallet.balance).toBe(137);
    expect(grants).toBe(1);
  });

  it("renews an annual subscription internally every month", async () => {
    const user = await createUser();
    await ensureCreditWallet(user.id);
    await prisma.creditWallet.update({ where: { userId: user.id }, data: { balance: 8 } });
    const plan = await prisma.plan.findUniqueOrThrow({ where: { slug: "PRO" } });
    const subscription = await prisma.subscription.create({
      data: {
        userId: user.id,
        planId: plan.id,
        providerCustomerId: `cus_${randomUUID()}`,
        providerSubscriptionId: `sub_${randomUUID()}`,
        billingCycle: BillingCycle.ANNUAL,
        status: SubscriptionStatus.ACTIVE,
        monthlyCreditLimit: plan.monthlyCredits,
        currentPeriodStart: new Date("2026-01-01T00:00:00.000Z"),
        currentPeriodEnd: new Date("2027-01-01T00:00:00.000Z"),
        nextCreditResetAt: new Date("2026-02-01T00:00:00.000Z"),
      },
    });
    expect(await renewSubscriptionCredits(subscription.id, new Date("2026-02-01T00:00:01.000Z"))).toBe(1);
    const [wallet, renewed] = await Promise.all([
      prisma.creditWallet.findUniqueOrThrow({ where: { userId: user.id } }),
      prisma.subscription.findUniqueOrThrow({ where: { id: subscription.id } }),
    ]);
    expect(wallet.balance).toBe(360);
    expect(renewed.nextCreditResetAt?.toISOString()).toBe("2026-03-01T00:00:00.000Z");
  });

  it("resets to the confirmed allowance on upgrades and downgrades", async () => {
    const user = await createUser();
    await ensureCreditWallet(user.id);
    const [starter, pro] = await Promise.all([
      prisma.plan.findUniqueOrThrow({ where: { slug: "STARTER" } }),
      prisma.plan.findUniqueOrThrow({ where: { slug: "PRO" } }),
    ]);
    const cycleStartedAt = new Date("2026-04-01T00:00:00.000Z");
    const subscription = await prisma.subscription.create({
      data: {
        userId: user.id,
        planId: starter.id,
        providerCustomerId: `cus_${randomUUID()}`,
        providerSubscriptionId: `sub_${randomUUID()}`,
        status: SubscriptionStatus.ACTIVE,
        monthlyCreditLimit: starter.monthlyCredits,
        currentPeriodStart: cycleStartedAt,
        currentPeriodEnd: new Date("2026-05-01T00:00:00.000Z"),
      },
    });
    await grantSubscriptionCycleCredits({
      subscriptionId: subscription.id,
      cycleStartedAt,
      type: "SUBSCRIPTION_START",
      idempotencyKey: `test:start:${subscription.id}`,
    });
    await prisma.subscription.update({
      where: { id: subscription.id },
      data: { planId: pro.id, monthlyCreditLimit: pro.monthlyCredits },
    });
    await grantSubscriptionCycleCredits({
      subscriptionId: subscription.id,
      cycleStartedAt,
      type: "SUBSCRIPTION_START",
      idempotencyKey: `test:upgrade:${subscription.id}`,
    });
    expect((await prisma.creditWallet.findUniqueOrThrow({ where: { userId: user.id } })).balance)
      .toBe(360);
    await prisma.subscription.update({
      where: { id: subscription.id },
      data: { planId: starter.id, monthlyCreditLimit: starter.monthlyCredits },
    });
    await grantSubscriptionCycleCredits({
      subscriptionId: subscription.id,
      cycleStartedAt,
      type: "SUBSCRIPTION_START",
      idempotencyKey: `test:downgrade:${subscription.id}`,
    });
    expect((await prisma.creditWallet.findUniqueOrThrow({ where: { userId: user.id } })).balance)
      .toBe(120);
  });

  it("keeps canceled-plan credits through the paid period and expires them afterward", async () => {
    const user = await createUser();
    await ensureCreditWallet(user.id);
    await prisma.creditWallet.update({ where: { userId: user.id }, data: { balance: 300 } });
    const plan = await prisma.plan.findUniqueOrThrow({ where: { slug: "STARTER" } });
    const subscription = await prisma.subscription.create({
      data: {
        userId: user.id,
        planId: plan.id,
        providerCustomerId: `cus_${randomUUID()}`,
        providerSubscriptionId: `sub_${randomUUID()}`,
        status: SubscriptionStatus.CANCELED,
        monthlyCreditLimit: plan.monthlyCredits,
        currentPeriodStart: new Date("2026-07-01T00:00:00.000Z"),
        currentPeriodEnd: new Date("2026-08-01T00:00:00.000Z"),
      },
    });
    expect(await expireEndedSubscriptionCredits(
      subscription.id,
      new Date("2026-07-31T23:59:59.000Z"),
    )).toBe(false);
    expect((await prisma.creditWallet.findUniqueOrThrow({ where: { userId: user.id } })).balance)
      .toBe(300);
    expect(await expireEndedSubscriptionCredits(
      subscription.id,
      new Date("2026-08-01T00:00:00.000Z"),
    )).toBe(true);
    expect((await prisma.creditWallet.findUniqueOrThrow({ where: { userId: user.id } })).balance)
      .toBe(0);
  });

  it("deduplicates a Stripe webhook event at the database boundary", async () => {
    const eventId = `evt_${randomUUID()}`;
    const results = await Promise.allSettled([
      prisma.webhookEvent.create({ data: { provider: "STRIPE", eventId, type: "invoice.paid" } }),
      prisma.webhookEvent.create({ data: { provider: "STRIPE", eventId, type: "invoice.paid" } }),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(await prisma.webhookEvent.count({ where: { provider: "STRIPE", eventId } })).toBe(1);
    await prisma.webhookEvent.deleteMany({ where: { provider: "STRIPE", eventId } });
  });
});
