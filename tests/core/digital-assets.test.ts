import assert from "node:assert/strict";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { test } from "bun:test";
import {
  consumeDigitalAssetFifoLots,
  formatDigitalAssetQuantity,
  parseDigitalAssetQuantity,
} from "../../server/accounting/digital-assets";

test("digital asset quantities retain up to 18 decimal places without floating-point conversion", () => {
  const quantity = parseDigitalAssetQuantity("1234.000001234567890123");
  assert.equal(formatDigitalAssetQuantity(quantity), "1234.000001234567890123");
  assert.equal(formatDigitalAssetQuantity(parseDigitalAssetQuantity("0.00000001")), "0.00000001");
  assert.equal(formatDigitalAssetQuantity(parseDigitalAssetQuantity("3")), "3");
});

test("digital asset quantity parser rejects zero, negative, scientific notation and excess precision", () => {
  for (const value of ["0", "-1", "1e-6", "1.1234567890123456789", "1,000", ""]) {
    assert.throws(() => parseDigitalAssetQuantity(value), /DIGITAL_ASSET_QUANTITY_INVALID/);
  }
});

test("digital asset FIFO consumes oldest lots first and preserves remaining cost", () => {
  const lots = [
    { remaining: parseDigitalAssetQuantity("2"), valueCents: 2000n },
    { remaining: parseDigitalAssetQuantity("1"), valueCents: 1200n },
  ];
  const disposedCostCents = consumeDigitalAssetFifoLots(lots, parseDigitalAssetQuantity("2.5"));
  assert.equal(disposedCostCents, 2600);
  assert.equal(formatDigitalAssetQuantity(lots[0]!.remaining), "0");
  assert.equal(lots[0]!.valueCents, 0n);
  assert.equal(formatDigitalAssetQuantity(lots[1]!.remaining), "0.5");
  assert.equal(lots[1]!.valueCents, 600n);
});

test("digital asset FIFO rejects disposals above the available wallet quantity", () => {
  const lots = [{ remaining: parseDigitalAssetQuantity("1"), valueCents: 1000n }];
  assert.throws(
    () => consumeDigitalAssetFifoLots(lots, parseDigitalAssetQuantity("1.000001")),
    /DIGITAL_ASSET_INSUFFICIENT_BALANCE/,
  );
});
