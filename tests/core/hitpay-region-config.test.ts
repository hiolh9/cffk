import assert from "node:assert/strict";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { test } from "bun:test";
import {
  assertValidRegionsConfig,
  listPaymentQuotesForRegion,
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
  // The fee guard only applies once the card method is actually offered in MY.
  assert.doesNotThrow(() => assertValidRegionsConfig(config));
  const malaysia = config.regions.find((region) => region.code === "MY")!;
  malaysia.paymentMethodKeys.push("hitpay_card");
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
  malaysia.paymentMethodKeys.push("stripe_card");
  assert.throws(() => assertValidRegionsConfig(config), /REGION_CARD_SURCHARGE_NOT_ALLOWED/);
});

test("percentage plus fixed payment fee is quoted and added to the customer total", () => {
  const config = parseRegionsCheckoutConfig(null);
  const method = config.paymentMethods.find((item) => item.key === "hitpay_fpx")!;
  method.pricingMode = "ADD_PERCENT_FIXED";
  method.percentBps = 180;
  method.fixedMinor = 40;
  method.feeBearer = "CUSTOMER";
  const region = config.regions.find((item) => item.code === "MY")!;
  const quote = listPaymentQuotesForRegion({
    config,
    region,
    listAmountMinor: 10_000,
    listCurrency: "MYR",
  }).find((item) => item.methodKey === "hitpay_fpx");
  assert.equal(quote?.feeMinor, 220);
  assert.equal(quote?.chargeAmountMinor, 10_220);
});


test("Malaysia keeps MYR as default but allows USD Paymegate checkout when a USD SKU price exists", () => {
  const config = parseRegionsCheckoutConfig(null);
  const malaysia = config.regions.find((region) => region.code === "MY")!;
  const paymegateUsd = config.paymentMethods.find((method) => method.key === "paymegate_usd")!;

  assert.equal(malaysia.displayCurrency, "MYR");
  assert.deepEqual(malaysia.allowedCurrencies, ["MYR", "USD"]);
  assert.equal(malaysia.allowUserCurrencySwitch, true);
  assert.ok(malaysia.paymentMethodKeys.includes("paymegate_usd"));
  assert.ok(paymegateUsd.regionCodes?.includes("MY"));
  assert.equal(paymegateUsd.chargeCurrency, "USD");

  const quotes = listPaymentQuotesForRegion({
    config,
    region: malaysia,
    listAmountMinor: 1_000,
    listCurrency: "USD",
  });
  assert.ok(quotes.some((quote) => quote.methodKey === "paymegate_usd"));
});

test("saved legacy Malaysia config is backfilled with optional USD Paymegate without replacing MYR default", () => {
  const config = parseRegionsCheckoutConfig(JSON.stringify({
    schemaVersion: 1,
    enabledCurrencies: ["MYR", "USD"],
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
  assert.deepEqual(malaysia.allowedCurrencies, ["MYR", "USD"]);
  assert.equal(malaysia.displayCurrency, "MYR");
  assert.equal(malaysia.allowUserCurrencySwitch, true);
  assert.ok(malaysia.paymentMethodKeys.includes("paymegate_usd"));
  assert.ok(config.paymentMethods.some((method) =>
    method.key === "paymegate_usd" && method.enabled && method.regionCodes?.includes("MY"),
  ));
});
