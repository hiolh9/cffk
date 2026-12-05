import assert from "node:assert/strict";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { test } from "bun:test";
import { assertGasTopupTransition, gasTopupMustPauseForManualReview } from "../../server/supplier/gas-topup-lifecycle";

test("gas topup lifecycle permits only forward state transitions", () => {
  assert.equal(assertGasTopupTransition("PLANNED", "QUOTED"), true);
  assert.equal(assertGasTopupTransition("QUOTED", "SIGNING"), true);
  assert.throws(() => assertGasTopupTransition("PLANNED", "BROADCAST"), /TRANSITION_NOT_ALLOWED/);
  assert.throws(() => assertGasTopupTransition("COMPLETED", "PLANNED"), /TRANSITION_NOT_ALLOWED/);
});

test("gas topup cannot complete without source, settlement, destination and ledger evidence", () => {
  assert.throws(() => assertGasTopupTransition("RECONCILING", "COMPLETED"), /COMPLETION_EVIDENCE_INCOMPLETE/);
  assert.equal(assertGasTopupTransition("RECONCILING", "COMPLETED", {
    sourceTxHash: `0x${"1".repeat(64)}`,
    settlementTxHash: `0x${"2".repeat(64)}`,
    observedGasAmount: "0.025",
    destinationBalanceBefore: "0.001",
    destinationBalanceAfter: "0.026",
    ledgerEventId: "asset-event-123",
  }), true);
});

test("unknown external outcomes pause gas topup automation", () => {
  assert.equal(gasTopupMustPauseForManualReview({ signerOutcomeUnknown: true }), true);
  assert.equal(gasTopupMustPauseForManualReview({ broadcastOutcomeUnknown: true }), true);
  assert.equal(gasTopupMustPauseForManualReview({ settlementMismatch: true }), true);
  assert.equal(gasTopupMustPauseForManualReview({}), false);
});
