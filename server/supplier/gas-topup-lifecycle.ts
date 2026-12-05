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
