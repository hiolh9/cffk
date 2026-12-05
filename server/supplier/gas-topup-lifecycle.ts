import { and, eq } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { sideShiftGasTopup } from "@/database/drizzle/schema-sideshift";

export const GAS_TOPUP_STATUSES = [
  "PLANNED",
  "QUOTED",
  "SIGNING",
  "BROADCAST",
  "SOURCE_CONFIRMED",
  "SETTLING",
  "RECONCILING",
  "COMPLETED",
  "PAUSED_MANUAL_REVIEW",
  "FAILED",
  "EXPIRED",
] as const;

export type GasTopupStatus = typeof GAS_TOPUP_STATUSES[number];

const transitions: Record<GasTopupStatus, readonly GasTopupStatus[]> = {
  PLANNED: ["QUOTED", "FAILED", "EXPIRED", "PAUSED_MANUAL_REVIEW"],
  QUOTED: ["SIGNING", "FAILED", "EXPIRED", "PAUSED_MANUAL_REVIEW"],
  SIGNING: ["BROADCAST", "FAILED", "PAUSED_MANUAL_REVIEW"],
  BROADCAST: ["SOURCE_CONFIRMED", "FAILED", "PAUSED_MANUAL_REVIEW"],
  SOURCE_CONFIRMED: ["SETTLING", "PAUSED_MANUAL_REVIEW"],
  SETTLING: ["RECONCILING", "FAILED", "PAUSED_MANUAL_REVIEW"],
  RECONCILING: ["COMPLETED", "PAUSED_MANUAL_REVIEW"],
  COMPLETED: [],
  PAUSED_MANUAL_REVIEW: [],
  FAILED: [],
  EXPIRED: [],
};

export type GasTopupCompletionEvidence = {
  sourceTxHash?: string | null;
  settlementTxHash?: string | null;
  observedGasAmount?: string | null;
  destinationBalanceBefore?: string | null;
  destinationBalanceAfter?: string | null;
  ledgerEventId?: string | null;
};

/**
 * Validates monotonic gas-refill lifecycle transitions. Unknown signing,
 * broadcast or settlement outcomes must be paused, never retried automatically.
 */
export function assertGasTopupTransition(
  current: GasTopupStatus,
  next: GasTopupStatus,
  evidence: GasTopupCompletionEvidence = {},
) {
  if (!GAS_TOPUP_STATUSES.includes(current) || !GAS_TOPUP_STATUSES.includes(next)) {
    throw new Error("GAS_TOPUP_STATUS_INVALID");
  }
  if (!transitions[current].includes(next)) {
    throw new Error("GAS_TOPUP_TRANSITION_NOT_ALLOWED");
  }
  if (next === "COMPLETED") {
    const hash = /^0x[0-9a-f]{64}$/i;
    if (!evidence.sourceTxHash || !hash.test(evidence.sourceTxHash)
      || !evidence.settlementTxHash || !hash.test(evidence.settlementTxHash)
      || !evidence.ledgerEventId
      || !evidence.observedGasAmount
      || !/^(?:0|[1-9]\d*)(?:\.\d{1,18})?$/.test(evidence.observedGasAmount)
      || !evidence.destinationBalanceBefore
      || !evidence.destinationBalanceAfter) {
      throw new Error("GAS_TOPUP_COMPLETION_EVIDENCE_INCOMPLETE");
    }
  }
  return true;
}

/** An ambiguous signer/broadcast response is terminal for automation. */
export function gasTopupMustPauseForManualReview(input: {
  signerOutcomeUnknown?: boolean;
  broadcastOutcomeUnknown?: boolean;
  settlementMismatch?: boolean;
  destinationBalanceMismatch?: boolean;
  quoteExpired?: boolean;
}) {
  return Boolean(input.signerOutcomeUnknown || input.broadcastOutcomeUnknown
    || input.settlementMismatch || input.destinationBalanceMismatch || input.quoteExpired);
}


export type CreateGasTopupIntentInput = {
  idempotencyKey: string;
  network: string;
  gasAssetSymbol: string;
  gasAccountId: string;
  walletAddress: string;
  sourceAssetSymbol: string;
  sourceTokenContractAddress: string;
  sourceAccountId: string;
  expectedGasAmount: string;
  maximumSourceCostMyrMinor: number;
};

function validGasDecimal(value: string, decimals = 18) {
  return new RegExp("^(?:0|[1-9]\\d*)(?:\\.\\d{1," + decimals + "})?$").test(String(value ?? ""));
}

/** Creates the durable PLANNED row before any remote SideShift shift is created. */
export async function createGasTopupIntent(
  database: D1Database,
  input: CreateGasTopupIntentInput,
  now = new Date(),
) {
  if (!/^[A-Z0-9:_-]{8,160}$/.test(input.idempotencyKey)
    || !/^[A-Z0-9_-]{2,24}$/.test(input.network)
    || !/^(ETH|POL|BNB|AVAX)$/.test(input.gasAssetSymbol)
    || !/^0x[0-9a-f]{40}$/i.test(input.walletAddress)
    || !/^0x[0-9a-f]{40}$/i.test(input.sourceTokenContractAddress)
    || !input.gasAccountId || !input.sourceAccountId
    || !/^(USDC|USDT|PYUSD)$/.test(input.sourceAssetSymbol)
    || !validGasDecimal(input.expectedGasAmount)
    || Number(input.expectedGasAmount) <= 0
    || !Number.isSafeInteger(input.maximumSourceCostMyrMinor)
    || input.maximumSourceCostMyrMinor <= 0) {
    throw new Error("GAS_TOPUP_INTENT_INPUT_INVALID");
  }
  const db = createDrizzleDb(database);
  const topupId = crypto.randomUUID();
  const [inserted] = await db.insert(sideShiftGasTopup).values({
    topupId,
    idempotencyKey: input.idempotencyKey,
    network: input.network,
    gasAssetSymbol: input.gasAssetSymbol,
    gasAccountId: input.gasAccountId,
    walletAddress: input.walletAddress.toLowerCase(),
    sourceAssetSymbol: input.sourceAssetSymbol,
    sourceTokenContractAddress: input.sourceTokenContractAddress.toLowerCase(),
    sourceAccountId: input.sourceAccountId,
    sourceAmount: "0",
    sourceDecimals: 0,
    expectedGasAmount: input.expectedGasAmount,
    expectedGasDecimals: 18,
    maximumSourceCostMyrMinor: input.maximumSourceCostMyrMinor,
    status: "PLANNED",
    createdAt: now,
    updatedAt: now,
  }).onConflictDoNothing().returning({ topupId: sideShiftGasTopup.topupId });
  const [row] = await db.select().from(sideShiftGasTopup)
    .where(eq(sideShiftGasTopup.idempotencyKey, input.idempotencyKey)).limit(1);
  if (!row) throw new Error("GAS_TOPUP_INTENT_PERSIST_FAILED");
  if (row.network !== input.network
    || row.gasAssetSymbol !== input.gasAssetSymbol
    || row.gasAccountId !== input.gasAccountId
    || row.walletAddress.toLowerCase() !== input.walletAddress.toLowerCase()
    || row.sourceAssetSymbol !== input.sourceAssetSymbol
    || row.sourceTokenContractAddress.toLowerCase() !== input.sourceTokenContractAddress.toLowerCase()
    || row.sourceAccountId !== input.sourceAccountId
    || row.expectedGasAmount !== input.expectedGasAmount
    || row.maximumSourceCostMyrMinor !== input.maximumSourceCostMyrMinor) {
    throw new Error("GAS_TOPUP_IDEMPOTENCY_KEY_CONFLICT");
  }
  return { row, created: Boolean(inserted) };
}

/** Binds a newly created fixed shift to the pre-existing intent using compare-and-set. */
export async function attachGasTopupQuote(
  database: D1Database,
  topupId: string,
  input: {
    quoteId: string;
    quoteExpiresAt: Date;
    shiftId: string;
    depositAddress: string;
    depositAmount: string;
    sourceDecimals: number;
    quotedSourceCostMyrMinor: number;
    destinationBalanceBefore: string;
  },
  now = new Date(),
) {
  if (!topupId || !input.quoteId || !input.shiftId
    || !/^0x[0-9a-f]{40}$/i.test(input.depositAddress)
    || !validGasDecimal(input.depositAmount, 36) || Number(input.depositAmount) <= 0
    || !validGasDecimal(input.destinationBalanceBefore, 18)
    || !Number.isInteger(input.sourceDecimals) || input.sourceDecimals < 0 || input.sourceDecimals > 36
    || !Number.isSafeInteger(input.quotedSourceCostMyrMinor) || input.quotedSourceCostMyrMinor <= 0
    || !(input.quoteExpiresAt instanceof Date) || !Number.isFinite(input.quoteExpiresAt.getTime())
    || input.quoteExpiresAt.getTime() <= now.getTime() + 30_000) {
    throw new Error("GAS_TOPUP_QUOTE_BINDING_INVALID");
  }
  const db = createDrizzleDb(database);
  const [row] = await db.select().from(sideShiftGasTopup)
    .where(eq(sideShiftGasTopup.topupId, topupId)).limit(1);
  if (!row) throw new Error("GAS_TOPUP_NOT_FOUND");
  assertGasTopupTransition(row.status as GasTopupStatus, "QUOTED");
  if (row.shiftId || row.quoteId) {
    if (row.shiftId === input.shiftId && row.quoteId === input.quoteId) return row;
    throw new Error("GAS_TOPUP_SHIFT_ALREADY_BOUND");
  }
  if (input.quotedSourceCostMyrMinor > row.maximumSourceCostMyrMinor) {
    throw new Error("GAS_TOPUP_SOURCE_COST_LIMIT_EXCEEDED");
  }
  const [changed] = await db.update(sideShiftGasTopup).set({
    quoteId: input.quoteId,
    quoteExpiresAt: input.quoteExpiresAt,
    shiftId: input.shiftId,
    depositAddress: input.depositAddress.toLowerCase(),
    depositAmount: input.depositAmount,
    sourceAmount: input.depositAmount,
    sourceDecimals: input.sourceDecimals,
    quotedSourceCostMyrMinor: input.quotedSourceCostMyrMinor,
    destinationBalanceBefore: input.destinationBalanceBefore,
    status: "QUOTED",
    updatedAt: now,
  }).where(and(
    eq(sideShiftGasTopup.topupId, topupId),
    eq(sideShiftGasTopup.status, "PLANNED"),
  )).returning({ topupId: sideShiftGasTopup.topupId });
  if (!changed) throw new Error("GAS_TOPUP_STATE_CHANGED_CONCURRENTLY");
  const [updated] = await db.select().from(sideShiftGasTopup)
    .where(eq(sideShiftGasTopup.topupId, topupId)).limit(1);
  if (!updated || updated.status !== "QUOTED" || updated.shiftId !== input.shiftId) {
    throw new Error("GAS_TOPUP_QUOTE_BINDING_PERSIST_FAILED");
  }
  return updated;
}

/** Monotonic compare-and-set transition; ambiguous remote outcomes are never retried. */
export async function transitionGasTopup(
  database: D1Database,
  topupId: string,
  next: GasTopupStatus,
  patch: Partial<{
    sourceTxHash: string;
    sourceTxNonce: string;
    sourceTxBlockNumber: number;
    settlementTxHash: string;
    destinationBalanceBefore: string;
    destinationBalanceAfter: string;
    observedGasAmount: string;
    ledgerEventId: string;
    failureCode: string | null;
    operatorNote: string | null;
  }> = {},
  now = new Date(),
) {
  const db = createDrizzleDb(database);
  const [row] = await db.select().from(sideShiftGasTopup)
    .where(eq(sideShiftGasTopup.topupId, topupId)).limit(1);
  if (!row) throw new Error("GAS_TOPUP_NOT_FOUND");
  const evidence = {
    sourceTxHash: patch.sourceTxHash ?? row.sourceTxHash,
    settlementTxHash: patch.settlementTxHash ?? row.settlementTxHash,
    observedGasAmount: patch.observedGasAmount ?? row.observedGasAmount,
    destinationBalanceBefore: patch.destinationBalanceBefore ?? row.destinationBalanceBefore,
    destinationBalanceAfter: patch.destinationBalanceAfter ?? row.destinationBalanceAfter,
    ledgerEventId: patch.ledgerEventId ?? row.ledgerEventId,
  };
  assertGasTopupTransition(row.status as GasTopupStatus, next, evidence);
  const [changed] = await db.update(sideShiftGasTopup).set({
    ...patch,
    status: next,
    updatedAt: now,
    ...(next === "COMPLETED" ? { completedAt: now } : {}),
  }).where(and(
    eq(sideShiftGasTopup.topupId, topupId),
    eq(sideShiftGasTopup.status, row.status),
  )).returning({ topupId: sideShiftGasTopup.topupId });
  if (!changed) throw new Error("GAS_TOPUP_STATE_CHANGED_CONCURRENTLY");
  return next;
}
