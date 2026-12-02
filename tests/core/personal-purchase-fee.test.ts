import assert from "node:assert/strict";

// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { test } from "bun:test";
import { derivePersonalPurchaseAmounts } from "../../server/accounting/accounts.ts";

test("CNY purchase separates the MYR payment fee from goods cost and derives goods FX", () => {
  const result = derivePersonalPurchaseAmounts({
    currency: "CNY",
    originalAmount: 500,
    amountMyr: 330,
    paymentFeeMyr: 5,
  });
  assert.deepEqual(result, {
    currency: "CNY",
    originalAmount: 500,
    exchangeRateToMyr: 0.65,
    productAmountMyr: 325,
    paymentFeeMyr: 5,
    amountMyr: 330,
  });
});

test("MYR purchase keeps local goods value separate from a MYR payment fee", () => {
  const result = derivePersonalPurchaseAmounts({
    currency: "MYR",
    originalAmount: 100,
    amountMyr: 105,
    paymentFeeMyr: 5,
  });
  assert.equal(result.productAmountMyr, 100);
  assert.equal(result.exchangeRateToMyr, 1);
  assert.equal(result.amountMyr, 105);
});

test("rejects a fee that consumes the entire payment and mismatched MYR goods value", () => {
  assert.throws(() => derivePersonalPurchaseAmounts({
    currency: "CNY",
    originalAmount: 500,
    amountMyr: 5,
    paymentFeeMyr: 5,
  }), /PERSONAL_PURCHASE_AMOUNT_INVALID/);

  assert.throws(() => derivePersonalPurchaseAmounts({
    currency: "MYR",
    originalAmount: 100,
    amountMyr: 105,
    paymentFeeMyr: 4,
  }), /PERSONAL_PURCHASE_MYR_AMOUNT_MISMATCH/);
});
