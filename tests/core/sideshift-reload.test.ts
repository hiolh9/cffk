import assert from "node:assert/strict";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { test } from "bun:test";
import { canRetryUnattemptedSideShiftFunding } from "../../server/supplier/sideshift-reload";
import { getMooGoldReloadBalanceDeltaDisposition, isMooGoldReloadBalanceDeltaAcceptable, isSideShiftCreditManualReviewError } from "../../server/supplier/sideshift-credit";

const now = new Date("2026-12-03T14:00:00.000Z");

test("SideShift retries only an unattempted MANUAL_REQUIRED transfer while the fixed quote is still valid", () => {
  assert.equal(canRetryUnattemptedSideShiftFunding({
    status: "WAITING_DEPOSIT",
    walletTransferStatus: "MANUAL_REQUIRED",
    walletTransferHash: null,
    walletTransferAttemptedAt: null,
    expiresAt: new Date(now.getTime() + 60_000),
  }, now), true);
  assert.equal(canRetryUnattemptedSideShiftFunding({
    status: "WAITING_DEPOSIT",
    walletTransferStatus: "MANUAL_REQUIRED",
    walletTransferHash: null,
    walletTransferAttemptedAt: null,
    expiresAt: null,
  }, now), false);
});

test("SideShift never auto-retries a transfer that may already have been signed, broadcast, or expired", () => {
  const base = {
    status: "WAITING_DEPOSIT",
    walletTransferStatus: "MANUAL_REQUIRED",
    walletTransferHash: null,
    walletTransferAttemptedAt: null,
    expiresAt: new Date(now.getTime() + 60_000),
  };
  assert.equal(canRetryUnattemptedSideShiftFunding({ ...base, walletTransferStatus: "BROADCAST_UNKNOWN" }, now), false);
  assert.equal(canRetryUnattemptedSideShiftFunding({ ...base, walletTransferStatus: "SIGNING" }, now), false);
  assert.equal(canRetryUnattemptedSideShiftFunding({ ...base, walletTransferHash: "0x" + "1".repeat(64) }, now), false);
  assert.equal(canRetryUnattemptedSideShiftFunding({ ...base, status: "SETTLED_PENDING_CONFIRMATION" }, now), false);
  assert.equal(canRetryUnattemptedSideShiftFunding({ ...base, expiresAt: new Date(now.getTime() + 30_000) }, now), false);
  assert.equal(canRetryUnattemptedSideShiftFunding({ ...base, expiresAt: new Date(now.getTime() - 1) }, now), false);
});



test("SideShift never auto-retries MANUAL_REQUIRED after a Turnkey signing attempt", () => {
  const attempted = {
    status: "WAITING_DEPOSIT",
    walletTransferStatus: "MANUAL_REQUIRED",
    walletTransferHash: null,
    walletTransferAttemptedAt: new Date(now.getTime() - 60_000),
    expiresAt: new Date(now.getTime() + 60_000),
  };
  assert.equal(canRetryUnattemptedSideShiftFunding(attempted, now), false);
  assert.equal(canRetryUnattemptedSideShiftFunding({
    ...attempted,
    walletTransferStatus: "REJECTED",
    walletTransferAttemptedAt: null,
  }, now), false);
});

test("MooGold automatic credit reconciliation accepts only a positive delta within a conservative quote tolerance", () => {
  assert.equal(isMooGoldReloadBalanceDeltaAcceptable(400, 398), true);
  assert.equal(isMooGoldReloadBalanceDeltaAcceptable(400, 420), true);
  assert.equal(isMooGoldReloadBalanceDeltaAcceptable(400, 430), false);
  assert.equal(isMooGoldReloadBalanceDeltaAcceptable(400, 0), false);
  assert.equal(isMooGoldReloadBalanceDeltaAcceptable(0, 400), false);
});


test("MooGold balance reconciliation retries missing credit but stops on a mismatched positive credit", () => {
  assert.equal(getMooGoldReloadBalanceDeltaDisposition(400, 0), "WAITING_FOR_MOOGOLD_BALANCE");
  assert.equal(getMooGoldReloadBalanceDeltaDisposition(400, 398), "BALANCE_CONFIRMED");
  assert.equal(getMooGoldReloadBalanceDeltaDisposition(400, 430), "MANUAL_REVIEW_REQUIRED");
  assert.equal(isSideShiftCreditManualReviewError("SIDESHIFT_MOOGOLD_BALANCE_DELTA_OUTSIDE_EXPECTED_RANGE"), true);
  assert.equal(isSideShiftCreditManualReviewError("SIDESHIFT_TRONGRID_RATE_LIMITED"), false);
});
