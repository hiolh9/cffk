import assert from "node:assert/strict";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { test } from "bun:test";
import {
  assertValidRegionsConfig,
  parseRegionsCheckoutConfig,
} from "../../lib/region/config.ts";

test("legacy region settings are backfilled with MYR HitPay methods without replacing existing choices", () => {
  const config = parseRegionsCheckoutConfig(JSON.stringify({
    schemaVersion: 1,
    enabledCurrencies: ["MYR", "SGD"],
    regions: [{
      code: "MY",
      label: "Malaysia",
      countryCodes: ["MY"],
      displayCurrency: "MYR",
      allowedCurrencies: ["MYR"],
      allowUserCurrencySwitch: false,
      paymentMethodKeys: ["manual_bank"],
      priceFallback: "MYR",
      sort: 10,
    }],
    paymentMethods: [{
      key: "manual_bank",
      label: "Bank transfer (MY)",
      chargeCurrency: "MYR",
      pricingMode: "PASS_THROUGH",
      feeBearer: "MERCHANT",
      enabled: true,
      regionCodes: ["MY"],
    }],
  }));

  const malaysia = config.regions.find((region) => region.code === "MY")!;
  assert.ok(malaysia.paymentMethodKeys.includes("manual_bank"));
  assert.ok(malaysia.paymentMethodKeys.includes("hitpay_fpx"));
  assert.ok(malaysia.paymentMethodKeys.includes("hitpay_duitnow"));
  assert.ok(malaysia.paymentMethodKeys.includes("hitpay_touch_n_go"));

  const fpx = config.paymentMethods.find((method) => method.key === "hitpay_fpx")!;
  assert.equal(fpx.enabled, true);
  assert.equal(fpx.chargeCurrency, "MYR");
  assert.equal(fpx.pricingMode, "PASS_THROUGH");
  assert.equal(fpx.feeBearer, "CUSTOMER");
  assert.deepEqual(config.enabledCurrencies, ["MYR", "SGD"]);
});

test("card fees cannot be configured as customer-borne in Malaysia", () => {
  const config = parseRegionsCheckoutConfig(null);
  config.paymentMethods.push({
    key: "hitpay_card",
    label: "Card (HitPay)",
    chargeCurrency: "MYR",
    pricingMode: "ADD_PERCENT",
    percentBps: 250,
    feeBearer: "CUSTOMER",
    enabled: true,
    regionCodes: ["MY"],
  });
  assert.throws(() => assertValidRegionsConfig(config), /REGION_CARD_SURCHARGE_NOT_ALLOWED/);
  config.paymentMethods.pop();
  config.paymentMethods.push({
    key: "stripe_card",
    label: "Card (Stripe)",
    chargeCurrency: "MYR",
    pricingMode: "ADD_PERCENT",
    percentBps: 250,
    feeBearer: "CUSTOMER",
    enabled: true,
    regionCodes: ["MY"],
  });
  assert.throws(() => assertValidRegionsConfig(config), /REGION_CARD_SURCHARGE_NOT_ALLOWED/);
});
