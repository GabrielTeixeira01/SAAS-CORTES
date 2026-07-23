import { Prisma, prisma } from "@clipforge/database";
import { PipelineError } from "./errors.js";
import { toJsonValue } from "./job-state.js";

type ReservationState = "RESERVED" | "CONSUMED" | "RELEASED";

interface UsageReservation {
  periodId: string;
  seconds: number;
  state: ReservationState;
}

function jsonObject(value: Prisma.JsonValue): Record<string, Prisma.JsonValue> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).filter((entry) => entry[1] !== undefined)) as Record<string, Prisma.JsonValue>
    : {};
}

function parseReservation(value: Prisma.JsonValue): UsageReservation | null {
  const object = jsonObject(value);
  const reservation = object.usageReservation;
  if (!reservation || typeof reservation !== "object" || Array.isArray(reservation)) return null;
  const periodId = reservation.periodId;
  const seconds = reservation.seconds;
  const state = reservation.state;
  if (
    typeof periodId !== "string" ||
    typeof seconds !== "number" ||
    !Number.isInteger(seconds) ||
    seconds <= 0 ||
    (state !== "RESERVED" && state !== "CONSUMED" && state !== "RELEASED")
  ) {
    return null;
  }
  return { periodId, seconds, state };
}

function payloadWithReservation(
  payload: Prisma.JsonValue,
  reservation: UsageReservation,
): Prisma.InputJsonValue {
  return toJsonValue({ ...jsonObject(payload), usageReservation: reservation });
}

function calendarMonth(now: Date): { start: Date; end: Date } {
  return {
    start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
    end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)),
  };
}

function isSerializableConflict(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034";
}

/** Rejects definitely exhausted accounts before downloading a potentially huge source. */
export async function assertUsageAvailable(input: {
  processingJobId: string;
  userId: string;
  freeMonthlyMinutes: number;
  minimumSeconds?: number;
}): Promise<void> {
  const processingJob = await prisma.processingJob.findUnique({
    where: { id: input.processingJobId },
    select: { payload: true },
  });
  const existing = processingJob ? parseReservation(processingJob.payload) : null;
  if (existing?.state === "RESERVED" || existing?.state === "CONSUMED") return;

  const now = new Date();
  const subscription = await prisma.subscription.findUnique({ where: { userId: input.userId } });
  const activeSubscription =
    subscription &&
    (subscription.status === "ACTIVE" || subscription.status === "TRIALING") &&
    subscription.currentPeriodStart &&
    subscription.currentPeriodEnd &&
    subscription.currentPeriodStart <= now &&
    subscription.currentPeriodEnd > now
      ? subscription
      : null;
  const fallbackPeriod = calendarMonth(now);
  const periodStart = activeSubscription?.currentPeriodStart ?? fallbackPeriod.start;
  const periodEnd = activeSubscription?.currentPeriodEnd ?? fallbackPeriod.end;
  const includedSeconds =
    (activeSubscription?.monthlyMinuteLimit ?? input.freeMonthlyMinutes) * 60;
  const usage = await prisma.usagePeriod.findUnique({
    where: {
      userId_periodStart_periodEnd: { userId: input.userId, periodStart, periodEnd },
    },
  });
  const remaining =
    includedSeconds - (usage?.usedSeconds ?? 0) - (usage?.reservedSeconds ?? 0);
  if (remaining < (input.minimumSeconds ?? 30)) {
    throw new PipelineError(
      "MONTHLY_LIMIT_EXCEEDED",
      "There are not enough processing minutes left to download another video",
    );
  }
}

/** Serializes reservation state transitions for duplicate/stalled BullMQ deliveries. */
async function lockProcessingJob(
  transaction: Prisma.TransactionClient,
  processingJobId: string,
): Promise<boolean> {
  const rows = await transaction.$queryRaw<Array<{ id: string }>>(
    Prisma.sql`SELECT id FROM processing_jobs WHERE id = CAST(${processingJobId} AS uuid) FOR UPDATE`,
  );
  return rows.length === 1;
}

export async function reserveUsage(input: {
  processingJobId: string;
  userId: string;
  seconds: number;
  freeMonthlyMinutes: number;
}): Promise<UsageReservation> {
  const seconds = Math.max(1, Math.ceil(input.seconds));
  try {
    return await prisma.$transaction(
      async (transaction) => {
        if (!(await lockProcessingJob(transaction, input.processingJobId))) {
          throw new PipelineError("JOB_NOT_FOUND", "Cannot reserve usage for a missing job");
        }
        const processingJob = await transaction.processingJob.findUnique({
          where: { id: input.processingJobId },
          select: { payload: true },
        });
        if (!processingJob) {
          throw new PipelineError("JOB_NOT_FOUND", "Cannot reserve usage for a missing job");
        }
        const existing = parseReservation(processingJob.payload);
        if (existing?.state === "RESERVED" || existing?.state === "CONSUMED") return existing;

        const now = new Date();
        const subscription = await transaction.subscription.findUnique({
          where: { userId: input.userId },
        });
        const activeSubscription =
          subscription &&
          (subscription.status === "ACTIVE" || subscription.status === "TRIALING") &&
          subscription.currentPeriodStart &&
          subscription.currentPeriodEnd &&
          subscription.currentPeriodStart <= now &&
          subscription.currentPeriodEnd > now
            ? subscription
            : null;
        const fallbackPeriod = calendarMonth(now);
        const periodStart = activeSubscription?.currentPeriodStart ?? fallbackPeriod.start;
        const periodEnd = activeSubscription?.currentPeriodEnd ?? fallbackPeriod.end;
        const includedSeconds = activeSubscription
          ? activeSubscription.monthlyMinuteLimit * 60
          : input.freeMonthlyMinutes * 60;
        if (includedSeconds <= 0) {
          throw new PipelineError(
            "MONTHLY_LIMIT_EXCEEDED",
            "No processing minutes are available for the current plan",
          );
        }

        const period = await transaction.usagePeriod.upsert({
          where: {
            userId_periodStart_periodEnd: {
              userId: input.userId,
              periodStart,
              periodEnd,
            },
          },
          create: {
            userId: input.userId,
            subscriptionId: activeSubscription?.id ?? null,
            periodStart,
            periodEnd,
            includedSeconds,
          },
          update: {
            subscriptionId: activeSubscription?.id ?? null,
            includedSeconds,
          },
        });
        if (period.usedSeconds + period.reservedSeconds + seconds > period.includedSeconds) {
          throw new PipelineError(
            "MONTHLY_LIMIT_EXCEEDED",
            "This video exceeds the remaining monthly processing allowance",
          );
        }

        await transaction.usagePeriod.update({
          where: { id: period.id },
          data: { reservedSeconds: { increment: seconds } },
        });
        const reservation: UsageReservation = {
          periodId: period.id,
          seconds,
          state: "RESERVED",
        };
        await transaction.processingJob.update({
          where: { id: input.processingJobId },
          data: { payload: payloadWithReservation(processingJob.payload, reservation) },
        });
        return reservation;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (error) {
    if (error instanceof PipelineError) throw error;
    if (isSerializableConflict(error)) {
      throw new PipelineError(
        "USAGE_RESERVATION_CONFLICT",
        "Usage changed concurrently; retrying reservation",
        true,
        error,
      );
    }
    throw error;
  }
}

export async function consumeUsageReservation(processingJobId: string): Promise<void> {
  await prisma.$transaction(async (transaction) => {
    if (!(await lockProcessingJob(transaction, processingJobId))) return;
    const job = await transaction.processingJob.findUnique({
      where: { id: processingJobId },
      select: { payload: true },
    });
    if (!job) return;
    const reservation = parseReservation(job.payload);
    if (!reservation || reservation.state !== "RESERVED") return;
    const consumed = await transaction.usagePeriod.updateMany({
      where: { id: reservation.periodId, reservedSeconds: { gte: reservation.seconds } },
      data: {
        reservedSeconds: { decrement: reservation.seconds },
        usedSeconds: { increment: reservation.seconds },
        lastUsageRecordedAt: new Date(),
      },
    });
    if (consumed.count !== 1) {
      throw new PipelineError("USAGE_RESERVATION_MISSING", "Usage reservation could not be consumed", true);
    }
    await transaction.processingJob.update({
      where: { id: processingJobId },
      data: {
        payload: payloadWithReservation(job.payload, { ...reservation, state: "CONSUMED" }),
      },
    });
  });
}

export async function releaseUsageReservation(processingJobId: string): Promise<void> {
  await prisma.$transaction(async (transaction) => {
    if (!(await lockProcessingJob(transaction, processingJobId))) return;
    const job = await transaction.processingJob.findUnique({
      where: { id: processingJobId },
      select: { payload: true },
    });
    if (!job) return;
    const reservation = parseReservation(job.payload);
    if (!reservation || reservation.state !== "RESERVED") return;
    await transaction.usagePeriod.updateMany({
      where: { id: reservation.periodId, reservedSeconds: { gte: reservation.seconds } },
      data: { reservedSeconds: { decrement: reservation.seconds } },
    });
    await transaction.processingJob.update({
      where: { id: processingJobId },
      data: {
        payload: payloadWithReservation(job.payload, { ...reservation, state: "RELEASED" }),
      },
    });
  });
}
