import assert from "node:assert/strict";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun global types.
import { test } from "bun:test";
import { parseConfirmedTronUsdtTransfer, TRON_USDT_CONTRACT, verifyMooGoldTronUsdtSettlement } from "../../server/supplier/tron-settlement";

const tx = "a".repeat(64);
const address = "TJRabPrwbZy45sbavfcjinPJC18kjpRTv8";
const sender = "TQn9Y2khEsLJW1ChVWFMSMe6h6g8b8h8nA";
const row = {
  transaction_id: tx, type: "Transfer", from: sender, to: address,
  value: "12345678", block_timestamp: 1796300000000,
  token_info: { address: TRON_USDT_CONTRACT, symbol: "USDT", decimals: 6 },
};

test("accepts only the exact confirmed USDT transfer to the dynamic MooGold address", () => {
  const result = parseConfirmedTronUsdtTransfer([row], { transactionId: tx, destinationAddress: address, expectedAmount: "12.345678" });
  assert.equal(result?.quantity, "12.345678");
  assert.equal(result?.to, address);
  assert.equal(result?.transactionId, tx);
});

test("rejects a TRON transfer older than the reload creation window even if returned by the API", () => {
  const minTimestamp = new Date(row.block_timestamp + 10 * 60_000);
  assert.equal(parseConfirmedTronUsdtTransfer([row], {
    transactionId: tx,
    destinationAddress: address,
    expectedAmount: "12.345678",
    minTimestamp,
  }), null);
  const withinTolerance = new Date(row.block_timestamp + 5 * 60_000);
  assert.ok(parseConfirmedTronUsdtTransfer([row], {
    transactionId: tx,
    destinationAddress: address,
    expectedAmount: "12.345678",
    minTimestamp: withinTolerance,
  }));
});

test("rejects wrong amount, recipient, token contract, duplicate transfer and malformed hashes", () => {
  assert.equal(parseConfirmedTronUsdtTransfer([row], { transactionId: tx, destinationAddress: address, expectedAmount: "12.345679" }), null);
  assert.equal(parseConfirmedTronUsdtTransfer([{ ...row, to: sender }], { transactionId: tx, destinationAddress: address, expectedAmount: "12.345678" }), null);
  assert.equal(parseConfirmedTronUsdtTransfer([{ ...row, token_info: { ...row.token_info, address: sender } }], { transactionId: tx, destinationAddress: address, expectedAmount: "12.345678" }), null);
  assert.equal(parseConfirmedTronUsdtTransfer([row, row], { transactionId: tx, destinationAddress: address, expectedAmount: "12.345678" }), null);
  assert.throws(() => parseConfirmedTronUsdtTransfer([row], { transactionId: "bad", destinationAddress: address, expectedAmount: "12.345678" }), /TX_HASH_INVALID/);
});


test("TRON Grid API key is never forwarded to a redirect target", async () => {
  const originalFetch = globalThis.fetch;
  let redirectMode: RequestRedirect | undefined;
  let apiKey: string | null = null;
  globalThis.fetch = async (_input, init) => {
    redirectMode = init?.redirect;
    apiKey = new Headers(init?.headers).get("TRON-PRO-API-KEY");
    return new Response(null, { status: 302, headers: { location: "https://redirect-target.example/steal-api-key" } });
  };
  try {
    await assert.rejects(() => verifyMooGoldTronUsdtSettlement(
      { TRONGRID_API_KEY: "trongrid-test-secret" },
      { transactionId: tx, destinationAddress: address, expectedAmount: "12.345678" },
    ), /SIDESHIFT_TRONGRID_REDIRECT_REJECTED/);
    assert.equal(redirectMode, "manual");
    assert.equal(apiKey, "trongrid-test-secret");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
