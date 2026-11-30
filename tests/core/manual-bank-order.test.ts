import assert from "node:assert/strict";

// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { test } from "bun:test";
import { isManualBankOrderQuantityAllowed } from "../../server/order/manual-bank-order.ts";

test("manual bank orders may exceed the SKU maxBuy without changing AUTO rules", () => {
  assert.equal(isManualBankOrderQuantityAllowed({
    quantity: 2,
    minBuy: 1,
    maxBuy: 1,
    fulfillmentMode: "MANUAL",
  }), true);

  assert.equal(isManualBankOrderQuantityAllowed({
    quantity: 2,
    minBuy: 1,
    maxBuy: 1,
    fulfillmentMode: "AUTO",
  }), false);
});

test("manual bank order quantity remains a positive integer with a hard admin ceiling", () => {
  for (const quantity of [0, -1, 1.5, 1001, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(isManualBankOrderQuantityAllowed({
      quantity,
      minBuy: 1,
      maxBuy: 1,
      fulfillmentMode: "MANUAL",
    }), false);
  }
});
