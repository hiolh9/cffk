import assert from "node:assert/strict";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { test } from "bun:test";
import { ACTIVE_CLAIM_STATUSES, ACTIVE_SUPPLIER_RELOAD_STATUSES, isPublicIpAddress, planSideShiftAutoReload, planSideShiftAutoReloadForRequiredShortfall, requiresOperatorAcknowledgementAfterTurnkeySubmitRejection, validateSideShiftAutoReloadPolicy } from "../../server/supplier/sideshift-auto-reload-policy";

const policy = { enabled: true, minimumBalanceMinor: 10000, targetBalanceMinor: 30000, maxReloadMinor: 25000, maxDailyReloadMinor: 50000, cooldownMinutes: 60, maximumUsdtMyrRate: 4.2 };
const base = { policy, currentBalanceMinor: 5000, dailyCommittedMinor: 0, lastClaimAt: null, now: 1_000_000, hasActiveClaim: false };

test("auto-reload is disabled unless explicitly enabled", () => {
  assert.deepEqual(planSideShiftAutoReload({ ...base, policy: { ...policy, enabled: false } }), { eligible: false, reason: "DISABLED" });
});

test("plans only the capped gap to target and rounds USDT down", () => {
  assert.deepEqual(planSideShiftAutoReload(base), { eligible: true, requestedMyrMinor: 25000, requestedUsdt: "59.52" });
});

test("daily remaining budget further caps the plan", () => {
  assert.deepEqual(planSideShiftAutoReload({ ...base, dailyCommittedMinor: 45000 }), { eligible: true, requestedMyrMinor: 5000, requestedUsdt: "11.90" });
});

test("refuses active claims, cooldown, and balances above threshold", () => {
  assert.equal(planSideShiftAutoReload({ ...base, hasActiveClaim: true }).reason, "ACTIVE_CLAIM_EXISTS");
  assert.equal(planSideShiftAutoReload({ ...base, lastClaimAt: base.now - 30 * 60_000 }).reason, "COOLDOWN_ACTIVE");
  assert.equal(planSideShiftAutoReload({ ...base, currentBalanceMinor: 10000 }).reason, "BALANCE_ABOVE_THRESHOLD");
});

test("refuses exhausted daily budget and invalid FX ceiling", () => {
  assert.equal(planSideShiftAutoReload({ ...base, dailyCommittedMinor: 50000 }).reason, "DAILY_LIMIT_REACHED");
  assert.throws(() => validateSideShiftAutoReloadPolicy({ ...policy, maximumUsdtMyrRate: null }), /POLICY_INVALID/);
});


test("refuses an automatic top-up smaller than one USDT", () => {
  const tinyPolicy = { ...policy, minimumBalanceMinor: 1, targetBalanceMinor: 2, maxReloadMinor: 1, maxDailyReloadMinor: 1 };
  assert.equal(planSideShiftAutoReload({ ...base, policy: tinyPolicy, currentBalanceMinor: 0 }).reason, "USDT_AMOUNT_BELOW_MINIMUM");
});


test("requires a positive minimum balance threshold when enabled", () => {
  assert.throws(() => validateSideShiftAutoReloadPolicy({ ...policy, minimumBalanceMinor: 0 }), /POLICY_INVALID/);
});

test("refuses an automatic top-up smaller than one USDT", () => {
  const tinyPolicy = { ...policy, minimumBalanceMinor: 1, targetBalanceMinor: 2, maxReloadMinor: 1, maxDailyReloadMinor: 1 };
  assert.equal(planSideShiftAutoReload({ ...base, policy: tinyPolicy, currentBalanceMinor: 0 }).reason, "USDT_AMOUNT_BELOW_MINIMUM");
});

test("accepts only public IPv4 and global-unicast IPv6 addresses for scheduled SideShift user IP", () => {
  assert.equal(isPublicIpAddress("2600:1900:4040:11ff::"), true);
  assert.equal(isPublicIpAddress("8.8.8.8"), true);
  assert.equal(isPublicIpAddress("192.168.1.10"), false);
  assert.equal(isPublicIpAddress("127.0.0.1"), false);
  assert.equal(isPublicIpAddress("fe80::1"), false);
});

test("Turnkey quota rejection pauses automatic reloads until an administrator re-saves the policy after expiry", () => {
  const rejectedAt = new Date("2026-12-05T06:00:00.000Z");
  const policySavedBeforeRejection = new Date("2026-12-05T05:59:00.000Z");
  const policySavedAfterReview = new Date("2026-12-05T06:30:00.000Z");
  const input = {
    latestClaimStatus: "CANCELLED",
    latestClaimErrorCode: "TURNKEY_EVM_SUBMIT_REJECTED_TURNKEY_EVM_API_429_8_RESOURCE_EXHAUSTED",
    latestSigningAttemptAt: rejectedAt,
    policyUpdatedAt: policySavedBeforeRejection,
  };
  assert.equal(requiresOperatorAcknowledgementAfterTurnkeySubmitRejection(input), true);
  assert.equal(requiresOperatorAcknowledgementAfterTurnkeySubmitRejection({
    ...input,
    policyUpdatedAt: policySavedAfterReview,
  }), false);
  assert.equal(requiresOperatorAcknowledgementAfterTurnkeySubmitRejection({
    ...input,
    latestClaimStatus: "COMPLETED",
  }), false);
  assert.equal(requiresOperatorAcknowledgementAfterTurnkeySubmitRejection({
    ...input,
    latestClaimErrorCode: "SIDESHIFT_RPC_UNAVAILABLE",
  }), false);
});

test("an uncertain MooGold supplier submission remains an active reload lock", () => {
  assert.ok(ACTIVE_CLAIM_STATUSES.includes("SUPPLIER_SUBMISSION_UNKNOWN"));
  assert.ok(ACTIVE_CLAIM_STATUSES.includes("MANUAL_CREATING"));
  assert.ok(ACTIVE_CLAIM_STATUSES.includes("BROADCAST_UNKNOWN"));
});

test("plans a specific supplier-order shortfall even before the normal balance threshold is reached", () => {
  const current = { ...base, currentBalanceMinor: 15000 };
  assert.deepEqual(planSideShiftAutoReload(current), { eligible: false, reason: "BALANCE_ABOVE_THRESHOLD" });
  const plan = planSideShiftAutoReloadForRequiredShortfall(current, 5000);
  assert.equal(plan.eligible, true);
  if (plan.eligible) assert.ok(plan.requestedMyrMinor >= 5000);
});

test("required-shortfall reload still obeys claims, cooldown, single and daily caps", () => {
  const current = { ...base, currentBalanceMinor: 15000 };
  assert.equal(planSideShiftAutoReloadForRequiredShortfall({ ...current, hasActiveClaim: true }, 5000).reason, "ACTIVE_CLAIM_EXISTS");
  assert.equal(planSideShiftAutoReloadForRequiredShortfall({ ...current, lastClaimAt: base.now - 30 * 60_000 }, 5000).reason, "COOLDOWN_ACTIVE");
  assert.equal(planSideShiftAutoReloadForRequiredShortfall({
    ...current,
    policy: { ...policy, maxReloadMinor: 4000, maxDailyReloadMinor: 50000 },
  }, 5000).reason, "ORDER_SHORTFALL_EXCEEDS_RELOAD_CAP");
  assert.equal(planSideShiftAutoReloadForRequiredShortfall({
    ...current,
    dailyCommittedMinor: 46000,
  }, 5000).reason, "ORDER_SHORTFALL_EXCEEDS_RELOAD_CAP");
  assert.equal(planSideShiftAutoReloadForRequiredShortfall(current, 0).reason, "ORDER_SHORTFALL_INVALID");
});

test("order-triggered reload pads tiny shortfalls to the one-USDT minimum", () => {
  const tinyGap = planSideShiftAutoReloadForRequiredShortfall(
    { ...base, currentBalanceMinor: 15000 },
    100,
  );
  assert.equal(tinyGap.eligible, true);
  if (tinyGap.eligible) assert.ok(tinyGap.requestedMyrMinor >= 420);
  assert.equal(planSideShiftAutoReloadForRequiredShortfall({
    ...base,
    currentBalanceMinor: 15000,
    policy: { ...policy, maxReloadMinor: 400 },
  }, 100).reason, "ORDER_SHORTFALL_EXCEEDS_RELOAD_CAP");
});

test("order-triggered reload tops up beyond the exact order shortfall to preserve a next-order buffer", () => {
  const bufferedPolicy = {
    ...policy,
    minimumBalanceMinor: 10000,
    targetBalanceMinor: 20000,
  };
  const plan = planSideShiftAutoReloadForRequiredShortfall({
    ...base,
    policy: bufferedPolicy,
    currentBalanceMinor: 15000,
  }, 5000);
  assert.deepEqual(plan, {
    eligible: true,
    requestedMyrMinor: 15000,
    requestedUsdt: "35.71",
  });
});

test("order-triggered refill may reduce the buffer to fit caps but must still cover the paid order", () => {
  const capped = planSideShiftAutoReloadForRequiredShortfall({
    ...base,
    policy: {
      ...policy,
      minimumBalanceMinor: 10000,
      targetBalanceMinor: 20000,
      maxReloadMinor: 8000,
      maxDailyReloadMinor: 50000,
    },
    currentBalanceMinor: 15000,
  }, 5000);
  assert.deepEqual(capped, {
    eligible: true,
    requestedMyrMinor: 8000,
    requestedUsdt: "19.04",
  });
});

test("supplier orders remain blocked until MooGold reload credit is reconciled", () => {
  assert.ok(ACTIVE_SUPPLIER_RELOAD_STATUSES.includes("SETTLED_PENDING_CONFIRMATION"));
  assert.ok(ACTIVE_SUPPLIER_RELOAD_STATUSES.includes("RECONCILING"));
  const pendingStatuses: readonly string[] = ACTIVE_SUPPLIER_RELOAD_STATUSES;
  assert.equal(pendingStatuses.includes("COMPLETED"), false);
  assert.equal(pendingStatuses.includes("FAILED"), false);
});
