import {
  CreditLedgerError,
  consumeProcessingCredits,
  ensureCreditAccountCurrent,
  parseCreditReservation,
  prisma,
  refundProcessingCredits,
  reserveProcessingCredits,
} from "@clipforge/database";
import { PipelineError } from "./errors.js";

function creditError(error: unknown): never {
  if (error instanceof CreditLedgerError) {
    if (error.code === "INSUFFICIENT_CREDITS") {
      throw new PipelineError("INSUFFICIENT_CREDITS", "Créditos insuficientes para processar este vídeo");
    }
    throw new PipelineError(error.code, error.message);
  }
  throw error;
}

/** Rejects exhausted accounts before downloading a potentially large source. */
export async function assertCreditsAvailable(input: {
  processingJobId: string;
  userId: string;
}): Promise<void> {
  const owner = await prisma.user.findUnique({
    where: { id: input.userId },
    select: { authProvider: true, emailVerifiedAt: true },
  });
  if (owner?.authProvider === "LOCAL" && !owner.emailVerifiedAt) {
    throw new PipelineError(
      "EMAIL_NOT_VERIFIED",
      "Confirme seu e-mail antes de processar vídeos",
    );
  }
  const processingJob = await prisma.processingJob.findUnique({
    where: { id: input.processingJobId },
    select: { payload: true },
  });
  const existing = processingJob ? parseCreditReservation(processingJob.payload) : null;
  if (existing?.state === "RESERVED" || existing?.state === "CONSUMED") return;

  await ensureCreditAccountCurrent(input.userId);
  const wallet = await prisma.creditWallet.findUnique({ where: { userId: input.userId } });
  if (!wallet || wallet.balance < 1) {
    throw new PipelineError("INSUFFICIENT_CREDITS", "Você não tem créditos para processar outro vídeo");
  }
}

export async function reserveCredits(input: {
  processingJobId: string;
  userId: string;
  videoId: string;
  credits: number;
}): Promise<void> {
  try {
    await reserveProcessingCredits(input);
  } catch (error) {
    creditError(error);
  }
}

export async function consumeCreditReservation(processingJobId: string): Promise<void> {
  await consumeProcessingCredits(processingJobId);
}

export async function releaseCreditReservation(processingJobId: string): Promise<void> {
  await refundProcessingCredits(processingJobId);
}
