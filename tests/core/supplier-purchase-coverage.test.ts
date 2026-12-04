// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";
import {
  getMooGoldAutoFundingShortfall,
  getSupplierPurchaseCoverageFailure,
  resolveSupplierPurchaseCost,
} from "../../server/supplier/purchase-coverage";

describe("supplier balance coverage before payment", () => {
  test("uses freshly fetched SKU cost when the provider has no live quote endpoint", () => {
    expect(resolveSupplierPurchaseCost({
      fallbackUnitCostMinor: "6412",
      quantity: 3,
    })).toEqual({ unitCostMinor: "6412", totalCostMinor: "19236" });
  });

  test("uses supplier valuation when a live quote is available", () => {
    expect(resolveSupplierPurchaseCost({
      quote: { unitCostMinor: "6400", totalCostMinor: "19000" },
      fallbackUnitCostMinor: "6412",
      quantity: 3,
    })).toEqual({ unitCostMinor: "6400", totalCostMinor: "19000" });
  });

  test("rejects malformed costs instead of allowing checkout", () => {
    expect(resolveSupplierPurchaseCost({ fallbackUnitCostMinor: "unknown", quantity: 1 })).toBeNull();
    expect(resolveSupplierPurchaseCost({ fallbackUnitCostMinor: "100", quantity: 0 })).toBeNull();
  });

  const coverageInput = {
    accountCurrency: "MYR",
    balanceCurrency: "MYR",
    balanceMinor: "100000",
    reserveBalanceMinor: "10000",
    unitCostMinor: "6412",
    totalCostMinor: "19236",
    bindingMaxCostMinor: "20000",
    accountMaxOrderCostMinor: null,
  };

  test("allows purchase when the live MYR wallet covers total cost plus reserve", () => {
    expect(getSupplierPurchaseCoverageFailure(coverageInput)).toBeNull();
  });

  test("blocks purchase when available wallet balance after reserve cannot cover total cost", () => {
    expect(getSupplierPurchaseCoverageFailure({
      ...coverageInput,
      balanceMinor: "29000",
    })).toBe("SUPPLIER_BALANCE_INSUFFICIENT");
  });

  test("blocks a supplier wallet currency mismatch instead of comparing unlike amounts", () => {
    expect(getSupplierPurchaseCoverageFailure({
      ...coverageInput,
      balanceCurrency: "USD",
    })).toBe("SUPPLIER_BALANCE_CURRENCY_MISMATCH");
  });

  test("honours the binding unit-cost cap and supplier account total-cost cap", () => {
    expect(getSupplierPurchaseCoverageFailure({
      ...coverageInput,
      bindingMaxCostMinor: "6400",
    })).toBe("SUPPLIER_COST_LIMIT_EXCEEDED");
    expect(getSupplierPurchaseCoverageFailure({
      ...coverageInput,
      accountMaxOrderCostMinor: "19000",
    })).toBe("SUPPLIER_ACCOUNT_COST_LIMIT");
  });
});

test("allows a MooGold zero-balance checkout only when the saved auto-funding policy covers the exact shortfall", () => {
  const policy = {
    enabled: true,
    updatedBy: "admin-user",
    minimumBalanceMinor: 10000,
    targetBalanceMinor: 50000,
    maxReloadMinor: 40000,
    maxDailyReloadMinor: 80000,
    maximumUsdtMyrRate: 4.2,
  };
  const common = {
    provider: "moogold",
    paymentProvider: "PAYMEGATE",
    coverageFailure: "SUPPLIER_BALANCE_INSUFFICIENT" as const,
    balanceMinor: "0",
    reserveBalanceMinor: "1000",
    totalCostMinor: "2000",
    accountCurrency: "MYR",
    balanceCurrency: "MYR",
    policy,
  };
  expect(getMooGoldAutoFundingShortfall(common)).toBe("3000");
  expect(getMooGoldAutoFundingShortfall({ ...common, paymentProvider: "HITPAY" })).toBeNull();
  expect(getMooGoldAutoFundingShortfall({ ...common, paymentProvider: "ALIPAY" })).toBeNull();
  expect(getMooGoldAutoFundingShortfall({ ...common, provider: "acg" })).toBeNull();
  expect(getMooGoldAutoFundingShortfall({ ...common, accountCurrency: "USD" })).toBeNull();
  expect(getMooGoldAutoFundingShortfall({ ...common, balanceCurrency: "USD" })).toBeNull();
  expect(getMooGoldAutoFundingShortfall({ ...common, coverageFailure: "SUPPLIER_COST_LIMIT_EXCEEDED" })).toBeNull();
  expect(getMooGoldAutoFundingShortfall({ ...common, policy: { ...policy, enabled: false } })).toBeNull();
  expect(getMooGoldAutoFundingShortfall({ ...common, policy: { ...policy, updatedBy: null } })).toBeNull();
  expect(getMooGoldAutoFundingShortfall({ ...common, policy: { ...policy, targetBalanceMinor: 2999 } })).toBeNull();
  expect(getMooGoldAutoFundingShortfall({ ...common, policy: { ...policy, maxReloadMinor: 2999 } })).toBeNull();
  expect(getMooGoldAutoFundingShortfall({ ...common, policy: { ...policy, maxDailyReloadMinor: 2999 } })).toBeNull();
  expect(getMooGoldAutoFundingShortfall({
    ...common,
    totalCostMinor: "100",
    reserveBalanceMinor: "0",
    policy: { ...policy, targetBalanceMinor: 30000, maxReloadMinor: 400, maxDailyReloadMinor: 400 },
  })).toBeNull();
});

