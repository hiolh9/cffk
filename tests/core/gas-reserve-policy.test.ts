import assert from "node:assert/strict";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { test } from "bun:test";
import { planGasReserveTopup } from "../../server/supplier/gas-reserve-policy";

const base = {
  enabled: true,
  minimumReserveQuantity: "0.01",
  targetReserveQuantity: "0.05",
  onChainBalance: "0.005",
  ledgerBalance: "0.005",
  nativeAssetMyrPrice: 15000,
  maxTopupMyr: 300,
  dailyRemainingMyr: 1000,
  cooldownActive: false,
  hasActiveTopup: false,
};

test("gas reserve planner tops up only to target and within the per-topup cap", () => {
  const plan = planGasReserveTopup(base);
  assert.equal(plan.eligible, true);
  if (plan.eligible) {
    assert.equal(plan.topupQuantity, "0.02");
    assert.equal(plan.estimatedTopupMyr, 300);
    assert.equal(plan.spendableQuantity, "0");
  }
});

test("gas reserve planner uses the lesser of chain and ledger balances", () => {
  const plan = planGasReserveTopup({ ...base, onChainBalance: "0.03", ledgerBalance: "0.005" });
  assert.equal(plan.eligible, true);
  if (plan.eligible) assert.equal(plan.topupQuantity, "0.02");
});

test("gas reserve planner refuses disabled, active and cooling-down policies", () => {
  assert.equal(planGasReserveTopup({ ...base, enabled: false }).reason, "GAS_RESERVE_POLICY_DISABLED");
  assert.equal(planGasReserveTopup({ ...base, hasActiveTopup: true }).reason, "GAS_TOPUP_ALREADY_ACTIVE");
  assert.equal(planGasReserveTopup({ ...base, cooldownActive: true }).reason, "GAS_TOPUP_COOLDOWN_ACTIVE");
});

test("gas reserve planner refuses a top-up when daily budget or price is unavailable", () => {
  assert.equal(planGasReserveTopup({ ...base, dailyRemainingMyr: 0 }).reason, "GAS_TOPUP_BUDGET_OR_PRICE_UNAVAILABLE");
  assert.equal(planGasReserveTopup({ ...base, nativeAssetMyrPrice: 0 }).reason, "GAS_TOPUP_BUDGET_OR_PRICE_UNAVAILABLE");
});

test("gas reserve planner never treats balances above reserve as top-up need", () => {
  assert.equal(planGasReserveTopup({ ...base, onChainBalance: "0.02", ledgerBalance: "0.02" }).reason, "GAS_RESERVE_ABOVE_MINIMUM");
});

test("gas reserve planner rejects malformed decimal balances", () => {
  assert.equal(planGasReserveTopup({ ...base, ledgerBalance: "-1" }).reason, "GAS_RESERVE_POLICY_INVALID");
});
