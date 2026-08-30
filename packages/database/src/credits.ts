import { addUtcMonths, FREE_SIGNUP_CREDITS } from "@clipforge/shared";
import {
  CreditTransactionType,
  Prisma,
  SubscriptionStatus,
  type CreditWallet,
} from "@prisma/client";
import { prisma } from "./client.js";

const CREDIT_TRANSACTION_OPTIONS = { maxWait: 15_000, timeout: 30_000 } as const;

export type CreditReservationState = "RESERVED" | "CONSUMED" | "REFUNDED";

export type CreditReservation = {
  credits: number;
  transactionId: string;
  state: CreditReservationState;
};

export class CreditLedgerError extends Error {
  constructor(
    readonly code:
      | "USER_NOT_FOUND"
      | "JOB_NOT_FOUND"
      | "EMAIL_NOT_VERIFIED"
      | "INSUFFICIENT_CREDITS"
      | "CREDIT_RESERVATION_MISSING"
      | "CREDIT_RESERVATION_REFUNDED",
    message: string,
  ) {
    super(message);
    this.name = "CreditLedgerError";
  }
}

function jsonObject(value: Prisma.JsonValue): Record<string, Prisma.JsonValue> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).filter((entry) => entry[1] !== undefined)) as Record<string, Prisma.JsonValue>
    : {};
}

export function parseCreditReservation(value: Prisma.JsonValue): CreditReservation | null {
  const reservation = jsonObject(value).creditReservation;
  if (!reservation || typeof reservation !== "object" || Array.isArray(reservation)) return null;
  const credits = reservation.credits;
  const transactionId = reservation.transactionId;
  const state = reservation.state;
  if (
    typeof credits !== "number" ||
    !Number.isInteger(credits) ||
    credits <= 0 ||
    typeof transactionId !== "string" ||
    !transactionId ||
    (state !== "RESERVED" && state !== "CONSUMED" && state !== "REFUNDED")
  ) {
    return null;
  }
  return { credits, transactionId, state };
}

function payloadWithReservation(
  payload: Prisma.JsonValue,
  reservation: CreditReservation,
): Prisma.InputJsonValue {
  return {
    ...jsonObject(payload),
    creditReservation: {
      credits: reservation.credits,
      transactionId: reservation.transactionId,
      state: reservation.state,
    },
  } as Prisma.InputJsonValue;
}

async function lockUser(transaction: Prisma.TransactionClient, userId: string): Promise<void> {
  const users = await transaction.$queryRaw<Array<{ id: string }>>(
    Prisma.sql`SELECT id FROM users WHERE id = CAST(${userId} AS uuid) FOR UPDATE`,
  );
  if (users.length !== 1) throw new CreditLedgerError("USER_NOT_FOUND", "Credit owner was not found");
}

async function lockProcessingJob(
  transaction: Prisma.TransactionClient,
  processingJobId: string,
): Promise<void> {
  const jobs = await transaction.$queryRaw<Array<{ id: string }>>(
    Prisma.sql`SELECT id FROM processing_jobs WHERE id = CAST(${processingJobId} AS uuid) FOR UPDATE`,
  );
  if (jobs.length !== 1) throw new CreditLedgerError("JOB_NOT_FOUND", "Processing job was not found");
}

export async function ensureCreditWalletInTransaction(
  transaction: Prisma.TransactionClient,
  userId: string,
): Promise<CreditWallet> {
  await lockUser(transaction, userId);
  let wallet = await transaction.creditWallet.findUnique({ where: { userId } });
  if (wallet) return wallet;

  wallet = await transaction.creditWallet.create({ data: { userId, balance: 0 } });

  const idempotencyKey = `free-signup:${userId}`;
  const existingGrant = await transaction.creditTransaction.findUnique({
    where: { idempotencyKey },
  });
  if (existingGrant) return wallet;

  wallet = await transaction.creditWallet.update({
    where: { userId },
    data: { balance: { increment: FREE_SIGNUP_CREDITS } },
  });
  await transaction.creditTransaction.create({
    data: {
      userId,
      amount: FREE_SIGNUP_CREDITS,
      balanceAfter: wallet.balance,
      type: CreditTransactionType.FREE_SIGNUP,
      description: "Créditos gratuitos de boas-vindas",
      idempotencyKey,
    },
  });
  return wallet;
}

export async function ensureCreditWallet(userId: string): Promise<CreditWallet> {
  return prisma.$transaction(
    (transaction) => ensureCreditWalletInTransaction(transaction, userId),
    CREDIT_TRANSACTION_OPTIONS,
  );
}

async function setCreditAllowanceInTransaction(input: {
  transaction: Prisma.TransactionClient;
  userId: string;
  credits: number;
  preserveExistingBalance: boolean;
  type: "SUBSCRIPTION_START" | "SUBSCRIPTION_RENEWAL";
  description: string;
  idempotencyKey: string;
  subscriptionId: string;
}): Promise<CreditWallet> {
  if (!Number.isInteger(input.credits) || input.credits <= 0) {
    throw new RangeError("Subscription credit allowance must be a positive integer");
  }
  let wallet = await ensureCreditWalletInTransaction(input.transaction, input.userId);
  const existing = await input.transaction.creditTransaction.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
  });
  if (existing) return wallet;

  wallet = await input.transaction.creditWallet.update({
    where: { userId: input.userId },
    data: input.preserveExistingBalance
      ? { balance: { increment: input.credits } }
      : { balance: input.credits },
  });
  await input.transaction.creditTransaction.create({
    data: {
      userId: input.userId,
      subscriptionId: input.subscriptionId,
      amount: input.credits,
      balanceAfter: wallet.balance,
      type: input.type,
      description: input.description,
      idempotencyKey: input.idempotencyKey,
    },
  });
  return wallet;
}

export async function grantSubscriptionCycleCredits(input: {
  subscriptionId: string;
  cycleStartedAt: Date;
  type: "SUBSCRIPTION_START" | "SUBSCRIPTION_RENEWAL";
  preserveExistingBalance?: boolean;
  idempotencyKey?: string;
}): Promise<CreditWallet | null> {
  return prisma.$transaction(async (transaction) => {
    await transaction.$queryRaw(
      Prisma.sql`SELECT id FROM subscriptions WHERE id = CAST(${input.subscriptionId} AS uuid) FOR UPDATE`,
    );
    const subscription = await transaction.subscription.findUnique({
      where: { id: input.subscriptionId },
      include: { plan: true },
    });
    if (!subscription) return null;
    if (
      subscription.status !== SubscriptionStatus.ACTIVE &&
      subscription.status !== SubscriptionStatus.TRIALING
    ) {
      return null;
    }

    const wallet = await setCreditAllowanceInTransaction({
      transaction,
      userId: subscription.userId,
      credits: subscription.plan.monthlyCredits,
      preserveExistingBalance: input.preserveExistingBalance ?? false,
      type: input.type,
      description: input.type === "SUBSCRIPTION_START"
        ? `Créditos iniciais do plano ${subscription.plan.name}`
        : `Renovação mensal do plano ${subscription.plan.name}`,
      idempotencyKey: input.idempotencyKey ?? `subscription-cycle:${subscription.id}:${subscription.planId}:${input.cycleStartedAt.toISOString()}`,
      subscriptionId: subscription.id,
    });
    await transaction.subscription.update({
      where: { id: subscription.id },
      data: {
        monthlyCreditLimit: subscription.plan.monthlyCredits,
        nextCreditResetAt: addUtcMonths(input.cycleStartedAt),
      },
    });
    return wallet;
  }, CREDIT_TRANSACTION_OPTIONS);
}

export async function renewSubscriptionCredits(
  subscriptionId: string,
  now = new Date(),
): Promise<number> {
  return prisma.$transaction(async (transaction) => {
    await transaction.$queryRaw(
      Prisma.sql`SELECT id FROM subscriptions WHERE id = CAST(${subscriptionId} AS uuid) FOR UPDATE`,
    );
    const subscription = await transaction.subscription.findUnique({
      where: { id: subscriptionId },
      include: { plan: true },
    });
    if (!subscription) return 0;
    if (
      subscription.status !== SubscriptionStatus.ACTIVE &&
      subscription.status !== SubscriptionStatus.TRIALING
    ) {
      return 0;
    }
    if (subscription.currentPeriodEnd && subscription.currentPeriodEnd <= now) return 0;

    let nextReset = subscription.nextCreditResetAt;
    let renewed = 0;
    if (!nextReset && subscription.currentPeriodStart) {
      await setCreditAllowanceInTransaction({
        transaction,
        userId: subscription.userId,
        credits: subscription.plan.monthlyCredits,
        preserveExistingBalance: true,
        type: "SUBSCRIPTION_START",
        description: `Créditos iniciais do plano ${subscription.plan.name}`,
        idempotencyKey: `subscription-cycle:${subscription.id}:${subscription.planId}:${subscription.currentPeriodStart.toISOString()}`,
        subscriptionId: subscription.id,
      });
      nextReset = addUtcMonths(subscription.currentPeriodStart);
      renewed += 1;
    }

    let safety = 0;
    while (
      nextReset &&
      nextReset <= now &&
      (!subscription.currentPeriodEnd || nextReset < subscription.currentPeriodEnd) &&
      safety < 24
    ) {
      await setCreditAllowanceInTransaction({
        transaction,
        userId: subscription.userId,
        credits: subscription.plan.monthlyCredits,
        preserveExistingBalance: false,
        type: "SUBSCRIPTION_RENEWAL",
        description: `Renovação mensal do plano ${subscription.plan.name}`,
        idempotencyKey: `subscription-cycle:${subscription.id}:${subscription.planId}:${nextReset.toISOString()}`,
        subscriptionId: subscription.id,
      });
      nextReset = addUtcMonths(nextReset);
      renewed += 1;
      safety += 1;
    }

    if (nextReset?.getTime() !== subscription.nextCreditResetAt?.getTime()) {
      await transaction.subscription.update({
        where: { id: subscription.id },
        data: {
          monthlyCreditLimit: subscription.plan.monthlyCredits,
          nextCreditResetAt: nextReset,
        },
      });
    }
    return renewed;
  }, CREDIT_TRANSACTION_OPTIONS);
}

export async function renewDueCreditWallets(now = new Date(), limit = 100): Promise<number> {
  const due = await prisma.subscription.findMany({
    where: {
      status: { in: [SubscriptionStatus.ACTIVE, SubscriptionStatus.TRIALING] },
      AND: [
        {
          OR: [
            { nextCreditResetAt: { lte: now } },
            { nextCreditResetAt: null, currentPeriodStart: { not: null } },
          ],
        },
        {
          OR: [
            { currentPeriodEnd: null },
            { currentPeriodEnd: { gt: now } },
          ],
        },
      ],
    },
    select: { id: true },
    orderBy: { nextCreditResetAt: "asc" },
    take: limit,
  });
  let renewed = 0;
  for (const subscription of due) {
    renewed += await renewSubscriptionCredits(subscription.id, now);
  }
  return renewed;
}

export async function expireEndedSubscriptionCredits(
  subscriptionId: string,
  now = new Date(),
): Promise<boolean> {
  return prisma.$transaction(async (transaction) => {
    await transaction.$queryRaw(
      Prisma.sql`SELECT id FROM subscriptions WHERE id = CAST(${subscriptionId} AS uuid) FOR UPDATE`,
    );
    const subscription = await transaction.subscription.findUnique({
      where: { id: subscriptionId },
    });
    if (!subscription?.currentPeriodEnd || subscription.currentPeriodEnd > now) return false;
    if (
      subscription.status === SubscriptionStatus.ACTIVE ||
      subscription.status === SubscriptionStatus.TRIALING
    ) return false;

    await lockUser(transaction, subscription.userId);
    const wallet = await transaction.creditWallet.findUnique({
      where: { userId: subscription.userId },
    });
    if (wallet && wallet.balance > 0) {
      const reset = await transaction.creditWallet.update({
        where: { userId: subscription.userId },
        data: { balance: 0 },
      });
      await transaction.creditTransaction.upsert({
        where: { idempotencyKey: `subscription-expiry:${subscription.id}:${subscription.currentPeriodEnd.toISOString()}` },
        create: {
          userId: subscription.userId,
          subscriptionId: subscription.id,
          amount: -wallet.balance,
          balanceAfter: reset.balance,
          type: CreditTransactionType.ADMIN_ADJUSTMENT,
          description: "Expiração dos créditos ao fim da assinatura",
          idempotencyKey: `subscription-expiry:${subscription.id}:${subscription.currentPeriodEnd.toISOString()}`,
        },
        update: {},
      });
    }
    await transaction.subscription.update({
      where: { id: subscription.id },
      data: { status: SubscriptionStatus.EXPIRED, nextCreditResetAt: null },
    });
    return true;
  }, CREDIT_TRANSACTION_OPTIONS);
}

export async function expireEndedCreditWallets(now = new Date(), limit = 100): Promise<number> {
  const ended = await prisma.subscription.findMany({
    where: {
      status: {
        in: [
          SubscriptionStatus.CANCELED,
          SubscriptionStatus.PAST_DUE,
          SubscriptionStatus.UNPAID,
        ],
      },
      currentPeriodEnd: { lte: now },
    },
    select: { id: true },
    take: limit,
  });
  let expired = 0;
  for (const subscription of ended) {
    if (await expireEndedSubscriptionCredits(subscription.id, now)) expired += 1;
  }
  return expired;
}

export async function ensureCreditAccountCurrent(userId: string, now = new Date()): Promise<void> {
  await ensureCreditWallet(userId);
  const subscription = await prisma.subscription.findUnique({
    where: { userId },
    select: { id: true },
  });
  if (subscription) {
    await renewSubscriptionCredits(subscription.id, now);
    await expireEndedSubscriptionCredits(subscription.id, now);
  }
}

export async function reserveProcessingCredits(input: {
  processingJobId: string;
  userId: string;
  videoId: string;
  credits: number;
}): Promise<CreditReservation> {
  if (!Number.isInteger(input.credits) || input.credits <= 0) {
    throw new RangeError("Reserved credits must be a positive integer");
  }
  return prisma.$transaction(async (transaction) => {
    await lockProcessingJob(transaction, input.processingJobId);
    const job = await transaction.processingJob.findUnique({
      where: { id: input.processingJobId },
      select: { payload: true },
    });
    if (!job) throw new CreditLedgerError("JOB_NOT_FOUND", "Processing job was not found");
    const existing = parseCreditReservation(job.payload);
    if (existing?.state === "RESERVED" || existing?.state === "CONSUMED") return existing;
    if (existing?.state === "REFUNDED") {
      throw new CreditLedgerError("CREDIT_RESERVATION_REFUNDED", "Processing credits were already refunded");
    }

    const owner = await transaction.user.findUnique({
      where: { id: input.userId },
      select: { authProvider: true, emailVerifiedAt: true },
    });
    if (!owner) throw new CreditLedgerError("USER_NOT_FOUND", "Credit owner was not found");
    if (owner.authProvider === "LOCAL" && !owner.emailVerifiedAt) {
      throw new CreditLedgerError(
        "EMAIL_NOT_VERIFIED",
        "Email verification is required before processing",
      );
    }

    await ensureCreditWalletInTransaction(transaction, input.userId);
    const charged = await transaction.creditWallet.updateMany({
      where: { userId: input.userId, balance: { gte: input.credits } },
      data: { balance: { decrement: input.credits } },
    });
    if (charged.count !== 1) {
      throw new CreditLedgerError(
        "INSUFFICIENT_CREDITS",
        `This processing requires ${input.credits} credits`,
      );
    }
    const wallet = await transaction.creditWallet.findUniqueOrThrow({
      where: { userId: input.userId },
    });
    const debit = await transaction.creditTransaction.create({
      data: {
        userId: input.userId,
        videoId: input.videoId,
        processingJobId: input.processingJobId,
        amount: -input.credits,
        balanceAfter: wallet.balance,
        type: CreditTransactionType.VIDEO_PROCESSING,
        description: "Processamento de vídeo",
        idempotencyKey: `video-processing:${input.processingJobId}`,
      },
    });
    const reservation: CreditReservation = {
      credits: input.credits,
      transactionId: debit.id,
      state: "RESERVED",
    };
    await transaction.processingJob.update({
      where: { id: input.processingJobId },
      data: { payload: payloadWithReservation(job.payload, reservation) },
    });
    return reservation;
  }, CREDIT_TRANSACTION_OPTIONS);
}

export async function consumeProcessingCredits(processingJobId: string): Promise<void> {
  await prisma.$transaction(async (transaction) => {
    await lockProcessingJob(transaction, processingJobId);
    const job = await transaction.processingJob.findUnique({
      where: { id: processingJobId },
      select: { payload: true },
    });
    if (!job) return;
    const reservation = parseCreditReservation(job.payload);
    if (!reservation || reservation.state === "CONSUMED" || reservation.state === "REFUNDED") return;
    await transaction.processingJob.update({
      where: { id: processingJobId },
      data: {
        payload: payloadWithReservation(job.payload, { ...reservation, state: "CONSUMED" }),
      },
    });
  }, CREDIT_TRANSACTION_OPTIONS);
}

export async function refundProcessingCredits(processingJobId: string): Promise<void> {
  await prisma.$transaction(async (transaction) => {
    await lockProcessingJob(transaction, processingJobId);
    const job = await transaction.processingJob.findUnique({
      where: { id: processingJobId },
      select: { payload: true, videoId: true, project: { select: { userId: true } } },
    });
    if (!job) return;
    const reservation = parseCreditReservation(job.payload);
    if (!reservation || reservation.state === "REFUNDED") return;

    const wallet = await transaction.creditWallet.update({
      where: { userId: job.project.userId },
      data: { balance: { increment: reservation.credits } },
    });
    await transaction.creditTransaction.create({
      data: {
        userId: job.project.userId,
        videoId: job.videoId,
        processingJobId,
        amount: reservation.credits,
        balanceAfter: wallet.balance,
        type: CreditTransactionType.VIDEO_PROCESSING_REFUND,
        description: "Estorno de processamento de vídeo",
        idempotencyKey: `video-processing-refund:${processingJobId}`,
      },
    });
    await transaction.processingJob.update({
      where: { id: processingJobId },
      data: {
        payload: payloadWithReservation(job.payload, { ...reservation, state: "REFUNDED" }),
      },
    });
  }, CREDIT_TRANSACTION_OPTIONS);
}
