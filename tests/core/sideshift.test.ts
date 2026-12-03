import assert from "node:assert/strict";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { test } from "bun:test";
import { createSideShiftFixedReload } from "../../server/supplier/sideshift";

const runtime = {
  SIDESHIFT_ACCOUNT_SECRET: "legacy-test-secret",
  SIDESHIFT_AFFILIATE_ID: "affiliate-test",
  SIDESHIFT_REFUND_ADDRESS: "0x1111111111111111111111111111111111111111",
};

function jsonResponse(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("SideShift fixed reload validates live Base USDC / TRON USDT networks and uses the exact MooGold settle amount", async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; request: Request }> = [];
  const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    calls.push({ url: url.pathname, request });
    if (url.pathname === "/api/v2/permissions") return jsonResponse({ createShift: true });
    if (url.pathname === "/api/v2/coins") return jsonResponse([
      { coin: "USDC", networks: ["base"], depositVariableOnly: false, depositOffline: false },
      { coin: "USDT", networks: ["tron"], settleVariableOnly: false, settleOffline: false },
    ]);
    if (url.pathname === "/api/v2/quotes") return jsonResponse({
      id: "quote-123",
      depositCoin: "USDC",
      depositNetwork: "base",
      settleCoin: "USDT",
      settleNetwork: "tron",
      depositAmount: "100.25",
      settleAmount: "97.76",
      rate: "0.975159600998",
      expiresAt,
      affiliateId: "affiliate-test",
    }, 201);
    if (url.pathname === "/api/v2/shifts/fixed") return jsonResponse({
      id: "shift-12345678",
      status: "waiting",
      type: "fixed",
      quoteId: "quote-123",
      depositCoin: "USDC",
      depositNetwork: "base",
      depositAddress: "0x2222222222222222222222222222222222222222",
      depositAmount: "100.25",
      settleCoin: "USDT",
      settleNetwork: "tron",
      settleAddress: "T1111111111111111111111111111111111",
      settleAmount: "97.76",
      expiresAt,
      rate: "0.975159600998",
    }, 201);
    return jsonResponse({ error: { code: "NOT_FOUND", message: "Unexpected endpoint" } }, 404);
  }) as typeof fetch;

  try {
    const result = await createSideShiftFixedReload(runtime, {
      settleAmount: "97.76",
      settleAddress: "T1111111111111111111111111111111111",
      userIp: "203.0.113.10",
      externalId: "SSR-test-1",
    });
    assert.equal(result.quote.id, "quote-123");
    assert.equal(result.shift.id, "shift-12345678");
    assert.equal(result.shift.depositAddress, "0x2222222222222222222222222222222222222222");
    assert.deepEqual(calls.map((call) => call.url), [
      "/api/v2/permissions",
      "/api/v2/coins",
      "/api/v2/quotes",
      "/api/v2/shifts/fixed",
    ]);
    assert.equal(calls[0]!.request.headers.get("x-user-ip"), "203.0.113.10");
    assert.equal(calls[2]!.request.headers.get("x-sideshift-secret"), "legacy-test-secret");
    assert.deepEqual(await calls[2]!.request.clone().json(), {
      depositCoin: "USDC",
      depositNetwork: "base",
      settleCoin: "USDT",
      settleNetwork: "tron",
      settleAmount: "97.76",
      affiliateId: "affiliate-test",
    });
    assert.deepEqual(await calls[3]!.request.clone().json(), {
      settleAddress: "T1111111111111111111111111111111111",
      refundAddress: runtime.SIDESHIFT_REFUND_ADDRESS,
      affiliateId: "affiliate-test",
      quoteId: "quote-123",
      externalId: "SSR-test-1",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("SideShift refuses a fixed quote if Base deposit network is variable-only", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.pathname === "/api/v2/permissions") return jsonResponse({ createShift: true });
    if (url.pathname === "/api/v2/coins") return jsonResponse([
      { coin: "USDC", networks: ["base"], depositVariableOnly: ["base"], depositOffline: false },
      { coin: "USDT", networks: ["tron"], settleVariableOnly: false, settleOffline: false },
    ]);
    return jsonResponse({ error: { code: "UNEXPECTED", message: "Should not create quote" } }, 500);
  }) as typeof fetch;

  try {
    await assert.rejects(
      () => createSideShiftFixedReload(runtime, {
        settleAmount: "97.76",
        settleAddress: "T1111111111111111111111111111111111",
        userIp: "203.0.113.10",
        externalId: "SSR-test-2",
      }),
      /SIDESHIFT_BASE_USDC_TO_TRON_USDT_FIXED_UNAVAILABLE/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
