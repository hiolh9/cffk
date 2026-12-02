import assert from "node:assert/strict";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { test } from "bun:test";
import { MoogoldAdapter } from "../../server/supplier/providers/moogold";

test("MooGold reload creates a USDT TRC20 deposit request and returns the supplier address", async () => {
  let request: Request | null = null;
  const adapter = new MoogoldAdapter({
    baseUrl: "https://moogold.com",
    partnerId: "partner-test",
    secretKey: "secret-test",
    currency: "USD",
    currencyDecimals: 2,
    fetcher: async (input, init) => {
      request = new Request(input, init);
      return new Response(JSON.stringify({
        order_id: 3914381,
        payment_address: "T1111111111111111111111111111111111",
        amount: "10.00 USDT",
        wallet_currency: "USD",
      }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });

  const result = await adapter.reloadBalance("10.00");
  assert.deepEqual(result, {
    orderId: "3914381",
    paymentAddress: "T1111111111111111111111111111111111",
    amount: "10.00 USDT",
    requestedAmount: "10.00",
    paymentMethod: "usdt-trc20-payment-gateway",
    walletCurrency: "USD",
    network: "TRC20",
  });
  assert.ok(request);
  assert.equal(request!.url, "https://moogold.com/wp-json/v1/api/user/reload_balance");
  const body = await request!.json() as Record<string, unknown>;
  assert.deepEqual(body, {
    path: "user/reload_balance",
    payment_method: "usdt-trc20-payment-gateway",
    amount: "10.00",
  });
});

test("MooGold reload rejects invalid amounts and mismatched provider amounts", async () => {
  const adapter = new MoogoldAdapter({
    baseUrl: "https://moogold.com",
    partnerId: "partner-test",
    secretKey: "secret-test",
    currency: "USD",
    currencyDecimals: 2,
    fetcher: async () => new Response(JSON.stringify({
      order_id: 3914382,
      payment_address: "T1111111111111111111111111111111111",
      amount: "11.00 USDT",
      wallet_currency: "USD",
    }), { status: 200, headers: { "content-type": "application/json" } }),
  });

  await assert.rejects(
    () => adapter.reloadBalance("0"),
    (error: unknown) => error instanceof Error && "code" in error && error.code === "moogold_reload_amount_invalid",
  );
  await assert.rejects(
    () => adapter.reloadBalance("10.00"),
    (error: unknown) => error instanceof Error && "code" in error && error.code === "moogold_reload_amount_mismatch",
  );
});


test("MooGold user/balance is always reported as MYR even if legacy account settings say USD", async () => {
  const adapter = new MoogoldAdapter({
    baseUrl: "https://moogold.com",
    partnerId: "partner-test",
    secretKey: "secret-test",
    currency: "USD",
    currencyDecimals: 0,
    fetcher: async () => new Response(JSON.stringify({ balance: "123.45" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  });
  assert.deepEqual(await adapter.testConnection(), {
    siteName: "MooGold",
    balance: { amountMinor: "12345", currency: "MYR" },
    raw: { balance: "123.45" },
  });
});
