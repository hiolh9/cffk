import assert from "node:assert/strict";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { test } from "bun:test";
import { resolveCheckoutContextFromRequest } from "../../server/currency/resolve";

test("checkout defaults Malaysia to MYR from the Cloudflare country header", () => {
  const request = new Request("https://store.example/_telefunc", {
    headers: {
      "CF-IPCountry": "MY",
    },
  });

  const checkout = resolveCheckoutContextFromRequest({ request });

  assert.equal(checkout.region.code, "MY");
  assert.equal(checkout.currency, "MYR");
  assert.equal(checkout.region.priceFallback, "MYR");
});

test("checkout honours an explicit allowed USD selection in Malaysia", () => {
  const request = new Request("https://store.example/_telefunc", {
    headers: {
      "CF-IPCountry": "MY",
      Cookie: "store_currency=USD",
    },
  });

  const checkout = resolveCheckoutContextFromRequest({ request });

  assert.equal(checkout.region.code, "MY");
  assert.equal(checkout.currency, "USD");
  assert.equal(checkout.region.priceFallback, "MYR");
});

test("checkout payment context honours an allowed Singapore currency cookie", () => {
  const request = new Request("https://store.example/_telefunc", {
    headers: {
      "CF-IPCountry": "SG",
      Cookie: "store_currency=USD",
    },
  });

  const checkout = resolveCheckoutContextFromRequest({ request });

  assert.equal(checkout.region.code, "SG");
  assert.equal(checkout.currency, "USD");
});

test("checkout payment context falls back to an explicitly supplied trusted country", () => {
  const request = new Request("https://store.example/_telefunc");
  const checkout = resolveCheckoutContextFromRequest({ request, country: "MY" });

  assert.equal(checkout.region.code, "MY");
  assert.equal(checkout.currency, "MYR");
});
