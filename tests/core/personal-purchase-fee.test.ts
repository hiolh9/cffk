import assert from "node:assert/strict";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { test } from "bun:test";
import { derivePersonalPurchaseAmounts } from "../../server/accounting/accounts.ts";

test("personal Taobao purchase splits goods COGS and MYR payment fee", () => {
  const amounts = derivePersonalPurchaseAmounts({
    currency: "CNY",
    originalAmount: 100,
    amountMyr: 64.5,
    paymentFeeMyr: 1.5,
  });
  assert.deepEqual(amounts, {
    currency: "CNY",
    originalAmount: 100,
    exchangeRateToMyr: 0.63,
    productAmountMyr: 63,
    paymentFeeMyr: 1.5,
    amountMyr: 64.5,
  });
});

test("personal Taobao purchase rejects a fee equal to or greater than total MYR debit", () => {
  assert.throws(() => derivePersonalPurchaseAmounts({
    currency: "CNY",
    originalAmount: 100,
    amountMyr: 10,
    paymentFeeMyr: 10,
  }), /PERSONAL_PURCHASE_AMOUNT_INVALID/);
});
