// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";
import { computePaidRevenueMyr, computeSettlementTotals } from "@/server/accounting/settlement";

describe("accounting revenue and gateway settlement", () => {
  test("recognizes the amount actually charged after discounts", () => {
    // RM100 list price less RM10 discount = RM90 captured (9000 cents).
    expect(computePaidRevenueMyr(9000, "MYR", 1)).toBe(90);
  });

  test("converts paid amounts using the supplied transaction FX rate", () => {
    expect(computePaidRevenueMyr(10000, "USD", 4.7)).toBe(470);
    expect(computePaidRevenueMyr(1000, "JPY", 0.031)).toBe(31);
  });

  test("reconciles the captured amount against bank receipt plus gateway fee", () => {
    const result = computeSettlementTotals({
      revenuesMyr: [90],
      bankReceivedMyr: 88.65,
      gatewayFeeMyr: 1.35,
    });
    expect(result.grossOrdersMyrTotal).toBe(90);
    expect(result.realisedFxGainLoss).toBe(0);
  });

  test("rejects zero bank receipts and invalid FX values", () => {
    expect(() => computeSettlementTotals({
      revenuesMyr: [90],
      bankReceivedMyr: 0,
      gatewayFeeMyr: 1.35,
    })).toThrow("SETTLEMENT_AMOUNT_INVALID");
    expect(() => computePaidRevenueMyr(9000, "USD", 0)).toThrow("ACCOUNTING_FX_RATE_INVALID");
  });
});
