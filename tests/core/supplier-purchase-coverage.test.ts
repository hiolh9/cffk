// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";
import {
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
