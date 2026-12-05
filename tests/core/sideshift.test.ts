import assert from "node:assert/strict";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { test } from "bun:test";
import { createSideShiftFixedReload, matchesSideShiftReloadBinding, resolveSideShiftDepositRoute } from "../../server/supplier/sideshift";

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
      { coin: "USDC", networks: ["base"], tokenDetails: { base: { contractAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", decimals: 6 } }, depositVariableOnly: false, depositOffline: false },
      { coin: "USDT", networks: ["tron"], settleVariableOnly: false, settleOffline: false },
    ]);
    if (url.pathname === "/api/v2/quotes") return jsonResponse({
      id: "quote-123",
      depositCoin: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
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
      externalId: "SSR-test-1",
      refundAddress: runtime.SIDESHIFT_REFUND_ADDRESS,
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
      source: { assetSymbol: "USDC", network: "BASE", tokenContractAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", maxDepositAmount: "120" },
    });
    assert.equal(result.quote.id, "quote-123");
    assert.equal(result.shift.id, "shift-12345678");
    assert.equal(result.shift.depositAddress, "0x2222222222222222222222222222222222222222");
    assert.equal(result.route.depositAssetSymbol, "USDC");
    assert.equal(result.route.depositTokenContractAddress, "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
    assert.deepEqual(calls.map((call) => call.url), [
      "/api/v2/permissions",
      "/api/v2/coins",
      "/api/v2/quotes",
      "/api/v2/shifts/fixed",
    ]);
    assert.equal(calls[0]!.request.headers.get("x-user-ip"), "203.0.113.10");
    assert.equal(calls[2]!.request.headers.get("x-sideshift-secret"), "legacy-test-secret");
    assert.equal(calls[2]!.request.redirect, "manual", "SideShift account credentials must never follow redirects");
    assert.equal(calls[3]!.request.redirect, "manual");
    assert.deepEqual(await calls[2]!.request.clone().json(), {
      depositCoin: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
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

test("SideShift ranks stablecoin and native coin routes by estimated USD value, not raw token quantity", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ path: string; body: { depositNetwork?: string } | null }> = [];
  const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname === "data-api.binance.vision") {
      assert.equal(url.searchParams.get("symbol"), "BNBUSDT");
      return jsonResponse({ symbol: "BNBUSDT", price: "600" });
    }
    const request = new Request(input, init);
    const body = request.method === "POST"
      ? await request.clone().json().catch(() => null) as { depositNetwork?: string } | null
      : null;
    requests.push({ path: url.pathname, body });
    if (url.pathname === "/api/v2/permissions") return jsonResponse({ createShift: true });
    if (url.pathname === "/api/v2/coins") return jsonResponse([
      { coin: "USDC", networks: ["base"], tokenDetails: { base: { contractAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", decimals: 6 } }, depositVariableOnly: false, depositOffline: false },
      { coin: "BNB", networks: ["bsc"], depositVariableOnly: false, depositOffline: false },
      { coin: "USDT", networks: ["tron"], settleVariableOnly: false, settleOffline: false },
    ]);
    if (url.pathname === "/api/v2/quotes") {
      const depositNetwork = body?.depositNetwork ?? "";
      const isBnb = depositNetwork === "bsc";
      return jsonResponse({
        id: isBnb ? "quote-bnb" : "quote-usdc",
        depositCoin: isBnb ? "BNB" : "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        depositNetwork,
        settleCoin: "USDT",
        settleNetwork: "tron",
        depositAmount: isBnb ? "0.2" : "110",
        settleAmount: "100",
        rate: isBnb ? "500" : "0.909",
        expiresAt,
      });
    }
    if (url.pathname === "/api/v2/shifts/fixed") return jsonResponse({
      id: "shift-12345679",
      status: "waiting",
      type: "fixed",
      quoteId: "quote-usdc",
      externalId: "SSR-cross-asset-rank",
      refundAddress: runtime.SIDESHIFT_REFUND_ADDRESS,
      depositCoin: "USDC",
      depositNetwork: "base",
      depositAddress: "0x2222222222222222222222222222222222222222",
      depositAmount: "110",
      settleCoin: "USDT",
      settleNetwork: "tron",
      settleAddress: "T1111111111111111111111111111111111",
      settleAmount: "100",
      expiresAt,
      rate: "0.909",
    }, 201);
    return jsonResponse({ error: { code: "NOT_FOUND", message: "Unexpected endpoint" } }, 404);
  }) as typeof fetch;

  try {
    const result = await createSideShiftFixedReload(runtime, {
      settleAmount: "100",
      settleAddress: "T1111111111111111111111111111111111",
      userIp: "203.0.113.10",
      externalId: "SSR-cross-asset-rank",
      sourceCandidates: [
        { accountId: "bnb-account", assetSymbol: "BNB", network: "BSC", tokenContractAddress: null, maxDepositAmount: "1" },
        { accountId: "usdc-account", assetSymbol: "USDC", network: "BASE", tokenContractAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", maxDepositAmount: "150" },
      ],
    });
    assert.equal(result.sourceAccountId, "usdc-account");
    assert.equal(result.route.depositAssetSymbol, "USDC");
    assert.equal(result.quote.id, "quote-usdc");
    assert.equal(requests.filter((item) => item.path === "/api/v2/quotes").length, 2);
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
      { coin: "USDC", networks: ["base"], tokenDetails: { base: { contractAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", decimals: 6 } }, depositVariableOnly: ["base"], depositOffline: false },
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
      /SIDESHIFT_FIXED_ROUTE_UNAVAILABLE/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("SideShift resolves BSC USDT only when the exact token contract and decimals match live tokenDetails", () => {
  const coins = [
    {
      coin: "USDT",
      networks: ["bsc", "tron"],
      tokenDetails: {
        bsc: { contractAddress: "0x55d398326f99059ff775485246999027b3197955", decimals: 18 },
        tron: { contractAddress: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t", decimals: 6 },
      },
      depositVariableOnly: false,
      settleVariableOnly: false,
    },
  ];
  const route = resolveSideShiftDepositRoute(coins, {
    assetSymbol: "USDT",
    network: "BSC",
    tokenContractAddress: "0x55d398326f99059ff775485246999027b3197955",
  });
  assert.deepEqual(route, {
    depositCoin: "0x55d398326f99059ff775485246999027b3197955",
    depositNetwork: "bsc",
    depositAssetSymbol: "USDT",
    depositTokenContractAddress: "0x55d398326f99059ff775485246999027b3197955",
    depositDecimals: 18,
    settleCoin: "USDT",
    settleNetwork: "tron",
  });
  assert.throws(() => resolveSideShiftDepositRoute(coins, {
    assetSymbol: "USDT",
    network: "BSC",
    tokenContractAddress: "0x1111111111111111111111111111111111111111",
  }), /SIDESHIFT_SOURCE_TOKEN_CONTRACT_UNSUPPORTED/);
});

test("SideShift resolves native BNB without a token contract", () => {
  const coins = [
    { coin: "BNB", networks: ["bsc"], depositVariableOnly: false, depositOffline: false },
    { coin: "USDT", networks: ["tron"], settleVariableOnly: false, settleOffline: false },
  ];
  const route = resolveSideShiftDepositRoute(coins, { assetSymbol: "BNB", network: "BSC" });
  assert.equal(route.depositCoin, "BNB");
  assert.equal(route.depositNetwork, "bsc");
  assert.equal(route.depositDecimals, 18);
  assert.equal(route.depositTokenContractAddress, null);
});

test("SideShift refuses token routes without a stored contract address", () => {
  const coins = [
    {
      coin: "USDC",
      networks: ["base"],
      tokenDetails: { base: { contractAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", decimals: 6 } },
    },
    { coin: "USDT", networks: ["tron"] },
  ];
  assert.throws(() => resolveSideShiftDepositRoute(coins, {
    assetSymbol: "USDC",
    network: "BASE",
  }), /SIDESHIFT_SOURCE_TOKEN_CONTRACT_REQUIRED/);
});


test("SideShift refuses to create a fixed shift when the exact quote exceeds the ledger balance", async () => {
  const originalFetch = globalThis.fetch;
  let fixedShiftCalled = false;
  const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname === "/api/v2/permissions") return jsonResponse({ createShift: true });
    if (url.pathname === "/api/v2/coins") return jsonResponse([
      { coin: "USDC", networks: ["base"], tokenDetails: { base: { contractAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", decimals: 6 } } },
      { coin: "USDT", networks: ["tron"] },
    ]);
    if (url.pathname === "/api/v2/quotes") return jsonResponse({
      id: "quote-insufficient",
      depositAmount: "100.000001",
      settleAmount: "97.76",
      rate: "0.9776",
      expiresAt,
    });
    if (url.pathname === "/api/v2/shifts/fixed") fixedShiftCalled = true;
    return jsonResponse({ error: { code: "UNEXPECTED" } }, 500);
  }) as typeof fetch;

  try {
    await assert.rejects(() => createSideShiftFixedReload(runtime, {
      settleAmount: "97.76",
      settleAddress: "T1111111111111111111111111111111111",
      userIp: "203.0.113.10",
      externalId: "SSR-insufficient",
      source: {
        assetSymbol: "USDC",
        network: "BASE",
        tokenContractAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        maxDepositAmount: "100",
      },
    }), /SIDESHIFT_SOURCE_ASSET_BALANCE_INSUFFICIENT/);
    assert.equal(fixedShiftCalled, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});



// Automatic source selection compares live fixed quotes, skips underfunded accounts,
// and keeps the exact selected source-account identity for the accounting entry.
test("SideShift automatically chooses the cheapest funded fixed EVM route", async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ path: string; body: Record<string, unknown> | null }> = [];
  const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    let body: Record<string, unknown> | null = null;
    if (request.method === "POST") body = await request.clone().json() as Record<string, unknown>;
    calls.push({ path: url.pathname, body });
    if (url.pathname === "/api/v2/permissions") return jsonResponse({ createShift: true });
    if (url.pathname === "/api/v2/coins") return jsonResponse([
      {
        coin: "USDC",
        networks: ["base"],
        tokenDetails: { base: { contractAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", decimals: 6 } },
        depositVariableOnly: false,
        depositOffline: false,
      },
      {
        coin: "USDT",
        networks: ["ethereum", "tron"],
        tokenDetails: {
          ethereum: { contractAddress: "0xdac17f958d2ee523a2206206994597c13d831ec7", decimals: 6 },
        },
        depositVariableOnly: false,
        settleVariableOnly: false,
        depositOffline: false,
        settleOffline: false,
      },
    ]);
    if (url.pathname === "/api/v2/quotes") {
      const network = String(body?.depositNetwork);
      return jsonResponse({
        id: network === "base" ? "quote-base-underfunded" : "quote-ethereum-best",
        depositCoin: network === "base" ? "USDC" : "USDT",
        depositNetwork: network,
        settleCoin: "USDT",
        settleNetwork: "tron",
        depositAmount: network === "base" ? "99.00" : "100.80",
        settleAmount: "100.00",
        rate: network === "base" ? "1.0101" : "0.9920",
        expiresAt,
      }, 201);
    }
    if (url.pathname === "/api/v2/shifts/fixed") return jsonResponse({
      id: "shift-ethereum-12345678",
      status: "waiting",
      type: "fixed",
      quoteId: "quote-ethereum-best",
      externalId: "SSR-auto-select-1",
      refundAddress: runtime.SIDESHIFT_REFUND_ADDRESS,
      depositCoin: "USDT",
      depositNetwork: "ethereum",
      depositAddress: "0x2222222222222222222222222222222222222222",
      depositAmount: "100.80",
      settleCoin: "USDT",
      settleNetwork: "tron",
      settleAddress: "T1111111111111111111111111111111111",
      settleAmount: "100.00",
      expiresAt,
      rate: "0.9920",
    }, 201);
    return jsonResponse({ error: { code: "NOT_FOUND", message: "Unexpected endpoint" } }, 404);
  }) as typeof fetch;

  try {
    const result = await createSideShiftFixedReload(runtime, {
      settleAmount: "100.00",
      settleAddress: "T1111111111111111111111111111111111",
      userIp: "203.0.113.10",
      externalId: "SSR-auto-select-1",
      sourceCandidates: [
        {
          accountId: "base-usdc-account",
          assetSymbol: "USDC",
          network: "BASE",
          tokenContractAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          maxDepositAmount: "90.00",
        },
        {
          accountId: "ethereum-usdt-account",
          assetSymbol: "USDT",
          network: "ETHEREUM",
          tokenContractAddress: "0xdac17f958d2ee523a2206206994597c13d831ec7",
          maxDepositAmount: "110.00",
        },
      ],
    });
    assert.equal(result.sourceAccountId, "ethereum-usdt-account");
    assert.equal(result.route.depositNetwork, "ethereum");
    assert.equal(result.route.depositAssetSymbol, "USDT");
    assert.equal(result.quote.id, "quote-ethereum-best");
    assert.equal(calls.filter((call) => call.path === "/api/v2/quotes").length, 2);
    assert.equal(calls.filter((call) => call.path === "/api/v2/shifts/fixed").length, 1);
    assert.equal(calls.find((call) => call.path === "/api/v2/shifts/fixed")?.body?.quoteId, "quote-ethereum-best");
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("SideShift live shift is bound to the exact reload, quote, dynamic recipient, amount and expiry", () => {
  const now = new Date("2026-12-05T06:00:00.000Z");
  const expiry = new Date(now.getTime() + 5 * 60_000);
  const expected = {
    reloadId: "SSR-binding-1",
    shiftId: "shift-binding-1234",
    quoteId: "quote-binding-1",
    depositAddress: "0x2222222222222222222222222222222222222222",
    depositAmount: "12.340000",
    depositCoin: "USDC",
    depositNetwork: "base",
    depositAssetDecimals: 6,
    settleAddress: "T1111111111111111111111111111111111",
    refundAddress: "0x1111111111111111111111111111111111111111",
    settleAmount: "10.00",
    expiresAt: expiry,
  };
  const live = {
    id: expected.shiftId,
    type: "fixed",
    externalId: expected.reloadId,
    status: "waiting",
    depositCoin: "USDC",
    depositNetwork: "base",
    depositAddress: expected.depositAddress,
    depositAmount: "12.34",
    settleCoin: "USDT",
    settleNetwork: "tron",
    settleAddress: expected.settleAddress,
    refundAddress: expected.refundAddress,
    settleAmount: "10.000000",
    quoteId: expected.quoteId,
    expiresAt: expiry.toISOString(),
    rate: "0.810372",
  };

  assert.equal(matchesSideShiftReloadBinding(live, expected, now), true);
  assert.equal(matchesSideShiftReloadBinding({ ...live, settleAmount: undefined }, expected, now), true);
  assert.equal(matchesSideShiftReloadBinding({ ...live, id: "shift-other-1234" }, expected, now), false);
  assert.equal(matchesSideShiftReloadBinding({ ...live, quoteId: "quote-other" }, expected, now), false);
  assert.equal(matchesSideShiftReloadBinding({ ...live, externalId: "SSR-other" }, expected, now), false);
  assert.equal(matchesSideShiftReloadBinding({ ...live, refundAddress: "0x3333333333333333333333333333333333333333" }, expected, now), false);
  assert.equal(matchesSideShiftReloadBinding({ ...live, depositAddress: "0x3333333333333333333333333333333333333333" }, expected, now), false);
  assert.equal(matchesSideShiftReloadBinding({ ...live, depositAmount: "12.340001" }, expected, now), false);
  assert.equal(matchesSideShiftReloadBinding({ ...live, settleAmount: "10.01" }, expected, now), false);
  assert.equal(matchesSideShiftReloadBinding({ ...live, expiresAt: new Date(expiry.getTime() + 1).toISOString() }, expected, now), false);
  assert.equal(matchesSideShiftReloadBinding({ ...live, expiresAt: new Date(now.getTime() + 20_000).toISOString() }, expected, now), false);
  assert.equal(matchesSideShiftReloadBinding({ ...live, status: "processing" }, expected, now), false);
  assert.equal(matchesSideShiftReloadBinding({ ...live, type: "variable" }, expected, now), false);
});


test("SideShift gas top-up creates a fixed same-network Base USDC to ETH shift", async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
  const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const body = request.method === "POST" ? await request.clone().json() as Record<string, unknown> : {};
    calls.push({ path: url.pathname, body });
    if (url.pathname === "/api/v2/permissions") return jsonResponse({ createShift: true });
    if (url.pathname === "/api/v2/coins") return jsonResponse([
      { coin: "USDC", networks: ["base"], tokenDetails: { base: { contractAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", decimals: 6 } }, depositVariableOnly: false, depositOffline: false },
      { coin: "ETH", networks: ["base"], settleVariableOnly: false, settleOffline: false },
    ]);
    if (url.pathname === "/api/v2/quotes") return jsonResponse({
      id: "gas-quote-123", depositCoin: "USDC", depositNetwork: "base",
      settleCoin: "ETH", settleNetwork: "base", depositAmount: "2.50",
      settleAmount: "0.001", rate: "0.0004", expiresAt, affiliateId: "affiliate-test",
    }, 201);
    if (url.pathname === "/api/v2/shifts/fixed") return jsonResponse({
      id: "gas-shift-12345678", status: "waiting", type: "fixed",
      quoteId: "gas-quote-123", externalId: "GAS-test-1",
      refundAddress: runtime.SIDESHIFT_REFUND_ADDRESS,
      depositCoin: "USDC", depositNetwork: "base",
      depositAddress: "0x2222222222222222222222222222222222222222",
      depositAmount: "2.50", settleCoin: "ETH", settleNetwork: "base",
      settleAddress: "0x708ace035dc55e2558aff6c99f49ba68ff235747",
      settleAmount: "0.001", expiresAt, rate: "0.0004",
    }, 201);
    return jsonResponse({ error: { code: "NOT_FOUND", message: "Unexpected endpoint" } }, 404);
  }) as typeof fetch;

  try {
    const { createSideShiftFixedGasTopup } = await import("../../server/supplier/sideshift");
    const result = await createSideShiftFixedGasTopup(runtime, {
      source: {
        accountId: "asset-base-usdc", assetSymbol: "USDC", network: "BASE",
        tokenContractAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        expectedDecimals: 6,
        maxDepositAmount: "10",
      },
      gasNetwork: "BASE", gasAssetSymbol: "ETH", gasAmount: "0.001",
      walletAddress: "0x708Ace035dC55e2558AfF6C99f49BA68FF235747",
      userIp: "203.0.113.10", externalId: "GAS-test-1",
    });
    assert.equal(result.shift.id, "gas-shift-12345678");
    assert.equal(result.route.gasAssetSymbol, "ETH");
    assert.equal(result.route.sourceDecimals, 6);
    const quoteBody = calls.find((call) => call.path === "/api/v2/quotes")?.body;
    assert.equal(quoteBody?.depositCoin, "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
    assert.equal(quoteBody?.settleCoin, "ETH");
    assert.equal(quoteBody?.settleNetwork, "base");
    const shiftBody = calls.find((call) => call.path === "/api/v2/shifts/fixed")?.body;
    assert.deepEqual(Object.keys(shiftBody ?? {}).sort(), ["affiliateId", "quoteId", "refundAddress", "settleAddress"].sort());
    assert.equal(shiftBody?.quoteId, "gas-quote-123");
    assert.equal(shiftBody?.settleAddress, "0x708Ace035dC55e2558AfF6C99f49BA68FF235747");
    await assert.rejects(() => createSideShiftFixedGasTopup(runtime, {
      source: {
        assetSymbol: "USDC", network: "BASE",
        tokenContractAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        expectedDecimals: 18,
      },
      gasNetwork: "BASE", gasAssetSymbol: "ETH", gasAmount: "0.001",
      walletAddress: "0x708Ace035dC55e2558AfF6C99F49BA68FF235747",
      userIp: "203.0.113.10", externalId: "GAS-test-decimals",
    }), /SIDESHIFT_GAS_SOURCE_TOKEN_CONTRACT_UNSUPPORTED/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("SideShift gas top-up rejects cross-network source funding before contacting SideShift", async () => {
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = (async () => { called = true; return jsonResponse({}); }) as typeof fetch;
  try {
    const { createSideShiftFixedGasTopup } = await import("../../server/supplier/sideshift");
    await assert.rejects(() => createSideShiftFixedGasTopup(runtime, {
      source: {
        assetSymbol: "USDC", network: "BASE",
        tokenContractAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      },
      gasNetwork: "ETHEREUM", gasAssetSymbol: "ETH", gasAmount: "0.001",
      walletAddress: "0x708Ace035dC55e2558AfF6C99F49BA68FF235747",
      userIp: "203.0.113.10", externalId: "GAS-test-2",
    }), /SIDESHIFT_GAS_SOURCE_MUST_USE_SAME_NETWORK/);
    assert.equal(called, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
