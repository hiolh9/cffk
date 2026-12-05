import assert from "node:assert/strict";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { test } from "bun:test";
import {
  assertSignedEip155TransactionMatchesUnsigned,
  encodeErc20TransferCalldata,
  encodeUnsignedEip155Transaction,
  getTurnkeyEvmConfig,
  signEvmTransactionWithTurnkey,
} from "../../server/supplier/turnkey-evm";
import { classifySideShiftWalletTransferFailure, getNativeEvmFundingCapacity, getSupportedTurnkeyEvmAutomationAssets, getSupportedTurnkeyEvmNativeAutomationAssets, getTurnkeyEvmAutomationAssets, getTurnkeyEvmNativeAutomationAssets, isTurnkeyEvmAssetAllowed, isTurnkeyEvmNativeAssetAllowed, matchesNativeEvmTransfer, resolveRpc, testTurnkeyBaseUsdcSigner, testTurnkeyEvmAssetSigner } from "../../server/supplier/evm-transfer";

const wallet = "0x1111111111111111111111111111111111111111";
const recipient = "0x2222222222222222222222222222222222222222";

const EVM_CHAIN_IDS: Record<string, string> = {
  ETHEREUM: "0x1", BASE: "0x2105", ARBITRUM: "0xa4b1", OPTIMISM: "0xa",
  POLYGON: "0x89", BSC: "0x38", AVALANCHE: "0xa86a",
};

test("SideShift transfer errors distinguish rejected signer submissions from unknown on-chain outcomes", () => {
  assert.equal(
    classifySideShiftWalletTransferFailure("TURNKEY_EVM_SUBMIT_REJECTED_TURNKEY_EVM_API_429_8_RESOURCE_EXHAUSTED", false),
    "REJECTED",
  );
  assert.equal(classifySideShiftWalletTransferFailure("TURNKEY_EVM_SUBMIT_OUTCOME_UNKNOWN", false), "BROADCAST_UNKNOWN");
  assert.equal(classifySideShiftWalletTransferFailure("TURNKEY_EVM_API_429_ACTIVITY_QUERY", false), "BROADCAST_UNKNOWN");
  assert.equal(classifySideShiftWalletTransferFailure("D1_WRITE_FAILED_AFTER_RPC_ACCEPTED", true), "BROADCAST_UNKNOWN");
  assert.equal(classifySideShiftWalletTransferFailure("SIDESHIFT_LIVE_SHIFT_CHANGED_BEFORE_BROADCAST", false), "FAILED");
});

test("all seven EVM networks have multi-provider RPC pools and fail over after a bad configured endpoint", async () => {
  const originalFetch = globalThis.fetch;
  const seen = new Set<string>();
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url === "https://bad-rpc.test/") throw new Error("unavailable");
    const network = Object.keys(EVM_CHAIN_IDS).find((key) => {
      const host = new URL(url).hostname;
      return ({
        ETHEREUM: ["ethereum-rpc.publicnode.com", "eth.drpc.org", "1rpc.io", "eth-mainnet.public.blastapi.io"],
        BASE: ["mainnet.base.org", "base-rpc.publicnode.com", "base.drpc.org", "1rpc.io"],
        ARBITRUM: ["arb1.arbitrum.io", "arbitrum-one-rpc.publicnode.com", "arbitrum.drpc.org", "1rpc.io"],
        OPTIMISM: ["mainnet.optimism.io", "optimism-rpc.publicnode.com", "optimism.drpc.org", "1rpc.io"],
        POLYGON: ["polygon-bor-rpc.publicnode.com", "polygon.drpc.org", "1rpc.io", "polygon.llamarpc.com"],
        BSC: ["bsc-dataseed.bnbchain.org", "bsc-rpc.publicnode.com", "bsc.drpc.org", "1rpc.io"],
        AVALANCHE: ["api.avax.network", "avalanche-c-chain-rpc.publicnode.com", "public.1rpc.io", "avalanche.drpc.org", "avalanche.api.onfinality.io"],
      } as Record<string, string[]>)[key]!.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
    });
    assert.ok(network, `unexpected RPC URL: ${url}`);
    const payload = JSON.parse(String(init?.body)) as { method: string };
    seen.add(network);
    const result = payload.method === "eth_chainId" ? EVM_CHAIN_IDS[network]! : "0x1234";
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    for (const [network, chainId] of Object.entries(EVM_CHAIN_IDS)) {
      const resolved = await resolveRpc({ PAYMEGATE_EVM_RPC_URLS: JSON.stringify({ [network]: "https://bad-rpc.test" }) }, network);
      assert.equal(resolved.chain.chainId, chainId);
      assert.notEqual(resolved.rpcUrl, "https://bad-rpc.test");
    }
    assert.equal(seen.size, 7);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Turnkey EVM automation defaults to Base USDC and only expands to exact configured allow-listed stablecoins", () => {
  assert.deepEqual(getTurnkeyEvmAutomationAssets({ SIDESHIFT_TURNKEY_EVM_ASSETS: "[]" }), []);
  assert.deepEqual(getTurnkeyEvmNativeAutomationAssets({ SIDESHIFT_TURNKEY_EVM_NATIVE_ASSETS: "[]" }), []);
  const defaults = getTurnkeyEvmAutomationAssets({});
  assert.equal(defaults.length, 1);
  assert.equal(defaults[0]?.network, "BASE");
  assert.equal(defaults[0]?.assetSymbol, "USDC");
  assert.equal(isTurnkeyEvmAssetAllowed({}, "BASE", "USDC", "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"), true);
  assert.equal(isTurnkeyEvmAssetAllowed({}, "BASE", "USDT", "0xfde4c96c8593536e31f229ea8f37b2ada2699bb2"), false);

  const configured = {
    SIDESHIFT_TURNKEY_EVM_ASSETS: JSON.stringify([
      { network: "ETHEREUM", assetSymbol: "USDT", tokenContractAddress: "0xdac17f958d2ee523a2206206994597c13d831ec7" },
      { network: "ARBITRUM", assetSymbol: "USDC", tokenContractAddress: "0xaf88d065e77c8cc2239327c5edb3a432268e5831" },
      { network: "BSC", assetSymbol: "USDT", tokenContractAddress: "0x55d398326f99059ff775485246999027b3197955" },
    ]),
  };
  const assets = getTurnkeyEvmAutomationAssets(configured);
  assert.equal(assets.length, 3);
  assert.equal(isTurnkeyEvmAssetAllowed(configured, "ethereum", "usdt", "0xdac17f958d2ee523a2206206994597c13d831ec7"), true);
  assert.equal(isTurnkeyEvmAssetAllowed(configured, "BSC", "USDT", "0x55d398326f99059ff775485246999027b3197955"), true);
  assert.equal(isTurnkeyEvmAssetAllowed(configured, "BASE", "USDC", "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"), false);
  assert.throws(() => getTurnkeyEvmAutomationAssets({
    SIDESHIFT_TURNKEY_EVM_ASSETS: JSON.stringify([
      { network: "ETHEREUM", assetSymbol: "USDT", tokenContractAddress: "0x1111111111111111111111111111111111111111" },
    ]),
  }), /SIDESHIFT_TURNKEY_EVM_ASSET_NOT_ALLOWLISTED/);
  assert.throws(() => getTurnkeyEvmAutomationAssets({
    SIDESHIFT_TURNKEY_EVM_ASSETS: "{not-json",
  }), /SIDESHIFT_TURNKEY_EVM_ASSETS_INVALID_JSON/);
});

test("full supported EVM universe can be allow-listed exactly without changing the safe default", () => {
  const stablecoins = getSupportedTurnkeyEvmAutomationAssets();
  const nativeAssets = getSupportedTurnkeyEvmNativeAutomationAssets();

  assert.equal(stablecoins.length, 17);
  assert.equal(nativeAssets.length, 7);
  assert.equal(new Set(stablecoins.map((asset) => `${asset.network}:${asset.assetSymbol}:${asset.tokenContractAddress}`)).size, 17);
  assert.equal(new Set(nativeAssets.map((asset) => `${asset.network}:${asset.assetSymbol}`)).size, 7);

  // A new deployment remains safe by default: only the original Base USDC source
  // is enabled, and no native-coin transfer is enabled.
  assert.deepEqual(getTurnkeyEvmAutomationAssets({}), [stablecoins.find((asset) => asset.network === "BASE" && asset.assetSymbol === "USDC")]);
  assert.deepEqual(getTurnkeyEvmNativeAutomationAssets({}), []);

  const configuredStablecoins = { SIDESHIFT_TURNKEY_EVM_ASSETS: JSON.stringify(stablecoins) };
  const configuredNative = { SIDESHIFT_TURNKEY_EVM_NATIVE_ASSETS: JSON.stringify(nativeAssets) };
  assert.deepEqual(getTurnkeyEvmAutomationAssets(configuredStablecoins), stablecoins);
  assert.deepEqual(getTurnkeyEvmNativeAutomationAssets(configuredNative), nativeAssets);

  const pyusdContracts = [
    ["ETHEREUM", "0x6c3ea9036406852006290770bedfcaba0e23a0e8"],
    ["ARBITRUM", "0x46850ad61c2b7d64d08c9c754f45254596696984"],
    ["POLYGON", "0x99af3eea856556646c98c8b9b2548fe815240750"],
  ] as const;
  for (const [network, tokenContractAddress] of pyusdContracts) {
    assert.deepEqual(
      stablecoins.find((asset) => asset.network === network && asset.assetSymbol === "PYUSD"),
      { network, assetSymbol: "PYUSD", tokenContractAddress },
    );
  }

  for (const asset of stablecoins) {
    assert.equal(
      isTurnkeyEvmAssetAllowed(configuredStablecoins, asset.network, asset.assetSymbol, asset.tokenContractAddress),
      true,
      `stablecoin allowlist should include ${asset.network} ${asset.assetSymbol}`,
    );
  }
  for (const asset of nativeAssets) {
    assert.equal(
      isTurnkeyEvmNativeAssetAllowed(configuredNative, asset.network, asset.assetSymbol),
      true,
      `native allowlist should include ${asset.network} ${asset.assetSymbol}`,
    );
  }
});

test("native EVM automation is separately allow-listed and BNB preflight reserves gas without broadcasting", async () => {
  const originalFetch = globalThis.fetch;
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const prefix = (publicKey[64]! & 1) === 1 ? "03" : "02";
  const compressed = prefix + [...publicKey.slice(1, 33)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const privateHex = base64UrlToHex(privateJwk.d!);
  const rpcMethods: string[] = [];
  let signRequest: Record<string, unknown> | null = null;

  const nativeRuntime = {
    PAYMEGATE_EVM_PAYOUT_ADDRESS: wallet,
    TURNKEY_API_PUBLIC_KEY: compressed,
    TURNKEY_API_PRIVATE_KEY: privateHex,
    TURNKEY_ORGANIZATION_ID: "org-bnb-preflight",
    TURNKEY_SIGN_WITH: wallet,
    PAYMEGATE_EVM_RPC_URLS: JSON.stringify({ BSC: "https://bsc-native.test" }),
    SIDESHIFT_EVM_GAS_RESERVES: JSON.stringify({ BSC: "0.0001" }),
    SIDESHIFT_TURNKEY_EVM_NATIVE_ASSETS: JSON.stringify([
      { network: "BSC", assetSymbol: "BNB" },
    ]),
  };
  assert.deepEqual(getTurnkeyEvmNativeAutomationAssets({}), []);
  assert.equal(isTurnkeyEvmNativeAssetAllowed({}, "BSC", "BNB"), false);
  assert.equal(isTurnkeyEvmNativeAssetAllowed(nativeRuntime, "bsc", "bnb"), true);
  assert.throws(() => getTurnkeyEvmNativeAutomationAssets({
    SIDESHIFT_TURNKEY_EVM_NATIVE_ASSETS: JSON.stringify([
      { network: "BSC", assetSymbol: "ETH" },
    ]),
  }), /SIDESHIFT_TURNKEY_EVM_NATIVE_ASSET_NOT_ALLOWLISTED/);

  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (new URL(url).origin === "https://bsc-native.test") {
      const payload = JSON.parse(String(init?.body)) as { method: string };
      rpcMethods.push(payload.method);
      const results: Record<string, string> = {
        eth_chainId: "0x38",
        eth_blockNumber: "0x1234",
        eth_getTransactionCount: "0x7",
        eth_gasPrice: "0x3b9aca00",
        eth_estimateGas: "0x5208",
        eth_getBalance: "0xde0b6b3a7640000",
      };
      assert.ok(Object.prototype.hasOwnProperty.call(results, payload.method), `unexpected BNB RPC method: ${payload.method}`);
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: results[payload.method] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    assert.equal(url, "https://api.turnkey.com/public/v1/submit/sign_transaction");
    assert.equal(init?.redirect, "manual", "Turnkey credentials must never follow redirects");
    signRequest = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({
      activity: {
        id: "bnb-preflight-activity",
        status: "ACTIVITY_STATUS_COMPLETED",
        result: { signTransactionResult: { signedTransaction: "f86c018504a817c800825208943333333333333333333333333333333333333333808025a0" + "1".repeat(64) + "a0" + "2".repeat(64) } },
      },
    }), { status: 200, headers: { "content-type": "application/json" } });
  };

  try {
    const result = await testTurnkeyEvmAssetSigner(nativeRuntime, "bsc", "bnb");
    assert.deepEqual(result, {
      status: "SIGNED_NOT_BROADCAST",
      walletAddress: wallet,
      network: "BSC",
      chainId: 56,
      asset: "BNB",
      tokenContractAddress: null,
      transferAmountBaseUnits: "0",
      broadcast: false,
    });
    const capacity = await getNativeEvmFundingCapacity(nativeRuntime, "BSC", wallet, "1");
    assert.equal(capacity, "0.9998685", "native source capacity must preserve the configured BNB reserve");
    assert.ok(rpcMethods.includes("eth_chainId"));
    assert.ok(rpcMethods.includes("eth_getTransactionCount"));
    assert.ok(rpcMethods.includes("eth_estimateGas"));
    assert.ok(rpcMethods.includes("eth_getBalance"));
    assert.equal(rpcMethods.includes("eth_sendRawTransaction"), false);
    const parameters = signRequest?.parameters as Record<string, unknown>;
    assert.equal(parameters.signWith, wallet);
    assert.equal(parameters.type, "TRANSACTION_TYPE_ETHEREUM");
    const unsigned = String(parameters.unsignedTransaction);
    assert.match(unsigned, /^[0-9a-f]+$/i);
    assert.ok(unsigned.toLowerCase().includes(wallet.slice(2).toLowerCase()));
    assert.ok(!unsigned.toLowerCase().includes("a9059cbb"), "native transfer must not use ERC-20 calldata");
    assert.ok(unsigned.endsWith("388080"), "native BNB preflight must be encoded for BSC chain ID 56");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("generic Turnkey preflight normalizes a SideShift lowercase BSC network and uses its configured RPC", async () => {
  const originalFetch = globalThis.fetch;
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const prefix = (publicKey[64]! & 1) === 1 ? "03" : "02";
  const compressed = prefix + [...publicKey.slice(1, 33)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const privateHex = base64UrlToHex(privateJwk.d!);
  const rpcMethods: string[] = [];
  let signRequest: Record<string, unknown> | null = null;
  const bscUsdt = "0x55d398326f99059ff775485246999027b3197955";

  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (new URL(url).origin === "https://bsc.test") {
      const payload = JSON.parse(String(init?.body)) as { method: string };
      rpcMethods.push(payload.method);
      const results: Record<string, string> = {
        eth_chainId: "0x38",
        eth_blockNumber: "0x1234",
        eth_getTransactionCount: "0x7",
        eth_gasPrice: "0x3b9aca00",
        eth_estimateGas: "0xc350",
      };
      assert.ok(Object.prototype.hasOwnProperty.call(results, payload.method), `unexpected BSC RPC method: ${payload.method}`);
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: results[payload.method] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    assert.equal(url, "https://api.turnkey.com/public/v1/submit/sign_transaction");
    signRequest = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({
      activity: {
        id: "bsc-preflight-activity",
        status: "ACTIVITY_STATUS_COMPLETED",
        result: { signTransactionResult: { signedTransaction: "f86c018504a817c800825208943333333333333333333333333333333333333333808025a0" + "1".repeat(64) + "a0" + "2".repeat(64) } },
      },
    }), { status: 200, headers: { "content-type": "application/json" } });
  };

  try {
    const result = await testTurnkeyEvmAssetSigner({
      PAYMEGATE_EVM_PAYOUT_ADDRESS: wallet,
      TURNKEY_API_PUBLIC_KEY: compressed,
      TURNKEY_API_PRIVATE_KEY: privateHex,
      TURNKEY_ORGANIZATION_ID: "org-bsc-preflight",
      TURNKEY_SIGN_WITH: wallet,
      PAYMEGATE_EVM_RPC_URLS: JSON.stringify({ BSC: "https://bsc.test" }),
      SIDESHIFT_TURNKEY_EVM_ASSETS: JSON.stringify([
        { network: "BSC", assetSymbol: "USDT", tokenContractAddress: bscUsdt },
      ]),
    }, "bsc", "usdt");
    assert.equal(result.network, "BSC");
    assert.equal(result.chainId, 56);
    assert.equal(result.asset, "USDT");
    assert.equal(result.tokenContractAddress, bscUsdt);
    assert.equal(result.broadcast, false);
    assert.ok(rpcMethods.includes("eth_chainId"));
    assert.ok(rpcMethods.includes("eth_getTransactionCount"));
    assert.ok(rpcMethods.includes("eth_estimateGas"));
    const parameters = signRequest?.parameters as Record<string, unknown>;
    assert.equal(parameters.signWith, wallet);
    assert.equal(parameters.type, "TRANSACTION_TYPE_ETHEREUM");
    const unsigned = String(parameters.unsignedTransaction);
    assert.match(unsigned, /^[0-9a-f]+$/i);
    assert.ok(unsigned.toLowerCase().includes(bscUsdt.slice(2)));
    assert.ok(unsigned.toLowerCase().includes("a9059cbb"));
    assert.ok(unsigned.endsWith("388080"), "BSC preflight must be encoded for chain ID 56");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("SideShift AVAX preflight falls back to additional public C-Chain RPCs", async () => {
  const originalFetch = globalThis.fetch;
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const prefix = (publicKey[64]! & 1) === 1 ? "03" : "02";
  const compressed = prefix + [...publicKey.slice(1, 33)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const privateHex = base64UrlToHex(privateJwk.d!);
  const calls: string[] = [];
  const rpcHosts: string[] = [];
  let signRequest: Record<string, unknown> | null = null;
  const runtime = {
    PAYMEGATE_EVM_PAYOUT_ADDRESS: wallet,
    TURNKEY_API_PUBLIC_KEY: compressed,
    TURNKEY_API_PRIVATE_KEY: privateHex,
    TURNKEY_ORGANIZATION_ID: "org-avax-preflight",
    TURNKEY_SIGN_WITH: wallet,
    PAYMEGATE_EVM_RPC_URLS: JSON.stringify({ AVALANCHE: "https://avax-broken.test" }),
    SIDESHIFT_TURNKEY_EVM_NATIVE_ASSETS: JSON.stringify([
      { network: "AVAX", assetSymbol: "AVAX" },
    ]),
  };
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    const parsedUrl = new URL(url);
    if (parsedUrl.hostname.endsWith(".test") || parsedUrl.hostname === "api.avax.network" || parsedUrl.hostname === "avalanche-c-chain-rpc.publicnode.com") {
      rpcHosts.push(parsedUrl.hostname);
      return new Response("RPC unavailable", { status: 503 });
    }
    if (parsedUrl.hostname === "public.1rpc.io") {
      const payload = JSON.parse(String(init?.body)) as { method: string };
      calls.push(payload.method);
      const results: Record<string, string> = {
        eth_chainId: "0xa86a",
        eth_blockNumber: "0x1234",
        eth_getTransactionCount: "0x2",
        eth_gasPrice: "0x3b9aca00",
        eth_estimateGas: "0x5208",
      };
      assert.ok(Object.prototype.hasOwnProperty.call(results, payload.method), `unexpected Avalanche RPC method: ${payload.method}`);
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: results[payload.method] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    assert.equal(url, "https://api.turnkey.com/public/v1/submit/sign_transaction");
    signRequest = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({
      activity: {
        id: "avax-preflight-activity",
        status: "ACTIVITY_STATUS_COMPLETED",
        result: { signTransactionResult: { signedTransaction: "f86c018504a817c800825208943333333333333333333333333333333333333333808025a0" + "1".repeat(64) + "a0" + "2".repeat(64) } },
      },
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const result = await testTurnkeyEvmAssetSigner(runtime, "avax", "avax");
    assert.equal(result.network, "AVALANCHE");
    assert.equal(result.chainId, 43114);
    assert.equal(result.asset, "AVAX");
    assert.equal(result.tokenContractAddress, null);
    assert.equal(result.broadcast, false);
    assert.deepEqual(rpcHosts, ["avax-broken.test", "api.avax.network", "avalanche-c-chain-rpc.publicnode.com"]);
    assert.ok(calls.includes("eth_chainId"));
    const parameters = signRequest?.parameters as Record<string, unknown>;
    const unsigned = String(parameters.unsignedTransaction);
    assert.ok(unsigned.toLowerCase().includes(wallet.slice(2).toLowerCase()));
    assert.ok(unsigned.endsWith("82a86a8080"), "Avalanche preflight must use chain ID 43114");
    assert.equal(calls.includes("eth_sendRawTransaction"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
test("native EVM transfer matching requires exact tx hash, sender, recipient, value and empty calldata", () => {
  const hash = "0x" + "a".repeat(64);
  const amount = 1_000_000_000_000_000_000n;
  const valid = {
    hash,
    from: wallet,
    to: recipient,
    value: "0xde0b6b3a7640000",
    input: "0x",
  };
  assert.equal(matchesNativeEvmTransfer(valid, hash, wallet, recipient, amount), true);
  assert.equal(matchesNativeEvmTransfer({ ...valid, from: recipient }, hash, wallet, recipient, amount), false);
  assert.equal(matchesNativeEvmTransfer({ ...valid, to: wallet }, hash, wallet, recipient, amount), false);
  assert.equal(matchesNativeEvmTransfer({ ...valid, value: "0x1" }, hash, wallet, recipient, amount), false);
  assert.equal(matchesNativeEvmTransfer({ ...valid, input: "0x1234" }, hash, wallet, recipient, amount), false);
  assert.equal(matchesNativeEvmTransfer({ ...valid, hash: "0x" + "b".repeat(64) }, hash, wallet, recipient, amount), false);
});

test("EIP-155 native transfer builder encodes exact native value and no calldata", () => {
  const unsigned = encodeUnsignedEip155Transaction({
    nonce: 7n,
    gasPrice: 1_000_000_000n,
    gasLimit: 31_500n,
    to: recipient,
    value: 1_000_000_000_000_000_000n,
    data: "0x",
    chainId: 56n,
  });
  assert.match(unsigned, /^0x[0-9a-f]+$/);
  assert.ok(unsigned.toLowerCase().includes(recipient.slice(2).toLowerCase()));
  assert.ok(unsigned.toLowerCase().includes("0de0b6b3a7640000"));
  assert.ok(unsigned.endsWith("388080"), "native transaction must be encoded for BSC chain ID 56");
});

test("Turnkey transaction builder creates the ERC-20 transfer selector with the exact SideShift recipient and amount", () => {
  assert.equal(
    encodeErc20TransferCalldata(recipient, 1_234_567n),
    `0xa9059cbb${recipient.slice(2).toLowerCase().padStart(64, "0")}${"0".repeat(64 - "12d687".length)}12d687`,
  );
});

test("EIP-155 unsigned transaction builder keeps exact chain, nonce, gas, token contract and calldata", () => {
  const unsigned = encodeUnsignedEip155Transaction({
    nonce: 3n,
    gasPrice: 2_000_000_000n,
    gasLimit: 75_000n,
    to: "0x3333333333333333333333333333333333333333",
    value: 0n,
    data: encodeErc20TransferCalldata(recipient, 1_000_000n),
    chainId: 8453n,
  });
  assert.match(unsigned, /^0x[0-9a-f]+$/);
  assert.ok(unsigned.length > 200);
  assert.ok(unsigned.endsWith("8221058080"), "EIP-155 signing payload ends with RLP(chainId), empty r and empty s");
});

const SECP256K1_ORDER_FOR_TEST = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

function hexBytesForRlpTest(value: string) {
  const normalized = value.startsWith("0x") ? value.slice(2) : value;
  if (!/^(?:[0-9a-f]{2})*$/i.test(normalized)) throw new Error("invalid test hex");
  return new Uint8Array(normalized.match(/.{2}/g)?.map((byte) => Number.parseInt(byte, 16)) ?? []);
}

function concatForRlpTest(parts: Uint8Array[]) {
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

function rlpPrefixForTest(length: number, offset: number) {
  if (length < 56) return new Uint8Array([offset + length]);
  let hex = length.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  const lengthBytes = hexBytesForRlpTest(hex);
  return new Uint8Array([offset + 55 + lengthBytes.length, ...lengthBytes]);
}

function rlpListForTest(fields: Uint8Array[]) {
  const encodedFields = fields.map((field) => {
    if (field.length === 1 && field[0]! < 0x80) return field;
    return concatForRlpTest([rlpPrefixForTest(field.length, 0x80), field]);
  });
  const payload = concatForRlpTest(encodedFields);
  return concatForRlpTest([rlpPrefixForTest(payload.length, 0xc0), payload]);
}

function bigintBytesForRlpTest(value: bigint) {
  if (value === 0n) return new Uint8Array();
  let hex = value.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  return hexBytesForRlpTest(hex);
}

function signedEip155TransactionForTest(input: {
  nonce: bigint;
  gasPrice: bigint;
  gasLimit: bigint;
  to: string;
  value: bigint;
  data: string;
  chainId: bigint;
  v?: bigint;
  r?: bigint;
  s?: bigint;
}) {
  const fields = [
    bigintBytesForRlpTest(input.nonce),
    bigintBytesForRlpTest(input.gasPrice),
    bigintBytesForRlpTest(input.gasLimit),
    hexBytesForRlpTest(input.to),
    bigintBytesForRlpTest(input.value),
    hexBytesForRlpTest(input.data),
    bigintBytesForRlpTest(input.v ?? (input.chainId * 2n + 35n)),
    bigintBytesForRlpTest(input.r ?? 1n),
    bigintBytesForRlpTest(input.s ?? 1n),
  ];
  return "0x" + [...rlpListForTest(fields)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

test("Turnkey signed EIP-155 transaction must preserve the exact unsigned payload and chain", () => {
  const input = {
    nonce: 7n,
    gasPrice: 1_000_000_000n,
    gasLimit: 31_500n,
    to: recipient,
    value: 1_000_000_000_000_000_000n,
    data: "0x",
    chainId: 56n,
  };
  const unsigned = encodeUnsignedEip155Transaction(input);
  const signed = signedEip155TransactionForTest(input);
  assert.doesNotThrow(() => assertSignedEip155TransactionMatchesUnsigned(unsigned, signed, input.chainId));

  assert.throws(() => assertSignedEip155TransactionMatchesUnsigned(
    unsigned, signedEip155TransactionForTest({ ...input, to: wallet }), input.chainId,
  ), /TURNKEY_EVM_SIGNED_TRANSACTION_MISMATCH/);
  assert.throws(() => assertSignedEip155TransactionMatchesUnsigned(
    unsigned, signedEip155TransactionForTest({ ...input, value: input.value + 1n }), input.chainId,
  ), /TURNKEY_EVM_SIGNED_TRANSACTION_MISMATCH/);
  assert.throws(() => assertSignedEip155TransactionMatchesUnsigned(
    unsigned, signedEip155TransactionForTest({ ...input, data: "0x1234" }), input.chainId,
  ), /TURNKEY_EVM_SIGNED_TRANSACTION_MISMATCH/);
  assert.throws(() => assertSignedEip155TransactionMatchesUnsigned(
    unsigned, signedEip155TransactionForTest({ ...input, gasLimit: input.gasLimit + 1n }), input.chainId,
  ), /TURNKEY_EVM_SIGNED_TRANSACTION_MISMATCH/);
  assert.doesNotThrow(() => assertSignedEip155TransactionMatchesUnsigned(
    unsigned, signedEip155TransactionForTest({ ...input, v: input.chainId * 2n + 36n }), input.chainId,
  ));
  assert.throws(() => assertSignedEip155TransactionMatchesUnsigned(
    unsigned, signedEip155TransactionForTest({ ...input, v: (input.chainId + 1n) * 2n + 35n }), input.chainId,
  ), /TURNKEY_EVM_SIGNED_TRANSACTION_INVALID/);
  assert.throws(() => assertSignedEip155TransactionMatchesUnsigned(
    unsigned, signedEip155TransactionForTest({ ...input, r: 0n }), input.chainId,
  ), /TURNKEY_EVM_SIGNED_TRANSACTION_INVALID/);
  assert.throws(() => assertSignedEip155TransactionMatchesUnsigned(
    unsigned, signedEip155TransactionForTest({ ...input, s: SECP256K1_ORDER_FOR_TEST }), input.chainId,
  ), /TURNKEY_EVM_SIGNED_TRANSACTION_INVALID/);
  assert.throws(() => assertSignedEip155TransactionMatchesUnsigned(unsigned, "0x1234", input.chainId));
});

test("signed transaction verifier accepts Turnkey's standard EIP-155 legacy response shape", () => {
  const to = "0x3333333333333333333333333333333333333333";
  const chainId = 1n;
  const unsigned = encodeUnsignedEip155Transaction({
    nonce: 1n,
    gasPrice: 20_000_000_000n,
    gasLimit: 21_000n,
    to,
    value: 0n,
    data: "0x",
    chainId,
  });
  const signed = "0xf864018504a817c80082520894" + to.slice(2) + "808025a0"
    + "1".repeat(64) + "a0" + "2".repeat(64);
  assert.doesNotThrow(() => assertSignedEip155TransactionMatchesUnsigned(unsigned, signed, chainId));
});

test("Turnkey signer refuses incomplete or mismatched EVM wallet configuration", () => {
  assert.equal(getTurnkeyEvmConfig({}, wallet), null);
  assert.throws(() => getTurnkeyEvmConfig({
    TURNKEY_API_PUBLIC_KEY: "02".padEnd(66, "0"),
    TURNKEY_API_PRIVATE_KEY: "1".padStart(64, "0"),
    TURNKEY_ORGANIZATION_ID: "org-1",
    TURNKEY_SIGN_WITH: recipient,
  }, wallet), /TURNKEY_EVM_CONFIGURATION_INVALID/);
  assert.throws(() => getTurnkeyEvmConfig({
    TURNKEY_API_PUBLIC_KEY: "02".padEnd(66, "0"),
    TURNKEY_API_PRIVATE_KEY: "1".padStart(64, "0"),
    TURNKEY_ORGANIZATION_ID: "org-1",
    TURNKEY_SIGN_WITH: wallet,
    TURNKEY_API_URL: "http://localhost",
  }, wallet), /TURNKEY_EVM_API_URL_INVALID/);
});

function base64UrlToHex(value: string) {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4);
  return [...atob(padded)].map((char) => char.charCodeAt(0).toString(16).padStart(2, "0")).join("");
}

test("Turnkey API key stamps and signs using an isolated ECDSA API key, then returns the completed signed transaction", async () => {
  const originalFetch = globalThis.fetch;
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  assert.equal(publicKey.length, 65);
  const prefix = (publicKey[64]! & 1) === 1 ? "03" : "02";
  const compressed = prefix + [...publicKey.slice(1, 33)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const privateHex = base64UrlToHex(privateJwk.d!);
  const config = getTurnkeyEvmConfig({
    TURNKEY_API_PUBLIC_KEY: compressed,
    TURNKEY_API_PRIVATE_KEY: privateHex,
    TURNKEY_ORGANIZATION_ID: "org-test",
    TURNKEY_SIGN_WITH: wallet,
  }, wallet)!;

  let requestBody: Record<string, unknown> | null = null;
  let stampHeader = "";
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    assert.equal(url, "https://api.turnkey.com/public/v1/submit/sign_transaction");
    requestBody = JSON.parse(String(init?.body));
    stampHeader = new Headers(init?.headers).get("x-stamp") || "";
    return new Response(JSON.stringify({
      activity: {
        id: "activity-1",
        status: "ACTIVITY_STATUS_COMPLETED",
        result: { signTransactionResult: { signedTransaction: "f86c018504a817c800825208943333333333333333333333333333333333333333808025a0" + "1".repeat(64) + "a0" + "2".repeat(64) } },
      },
    }), { status: 200, headers: { "content-type": "application/json" } });
  };

  try {
    const signed = await signEvmTransactionWithTurnkey(config, "ec808080808080018080");
    assert.ok(signed.startsWith("0xf86c"));
    assert.equal(requestBody?.type, "ACTIVITY_TYPE_SIGN_TRANSACTION_V2");
    assert.equal(requestBody?.organizationId, "org-test");
    assert.equal((requestBody?.parameters as Record<string, unknown>).signWith, wallet);
    assert.equal((requestBody?.parameters as Record<string, unknown>).unsignedTransaction, "ec808080808080018080");
    assert.ok(stampHeader.length > 40);
    const stamp = JSON.parse(atob(stampHeader.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((stampHeader.length + 3) % 4))) as { publicKey: string; scheme: string; signature: string };
    assert.equal(stamp.publicKey, compressed);
    assert.equal(stamp.scheme, "SIGNATURE_SCHEME_TK_API_P256");
    assert.match(stamp.signature, /^[0-9a-f]+$/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});



test("Turnkey classifies an explicit HTTP 429 submit rejection separately from unknown signing outcome", async () => {
  const originalFetch = globalThis.fetch;
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const compressed = ((publicKey[64]! & 1) === 1 ? "03" : "02")
    + [...publicKey.slice(1, 33)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const config = getTurnkeyEvmConfig({
    TURNKEY_API_PUBLIC_KEY: compressed,
    TURNKEY_API_PRIVATE_KEY: base64UrlToHex(privateJwk.d!),
    TURNKEY_ORGANIZATION_ID: "org-quota-test",
    TURNKEY_SIGN_WITH: wallet,
  }, wallet)!;

  globalThis.fetch = async () => new Response(JSON.stringify({
    code: 8,
    message: "Resource exhausted: Signing is disabled because your organization is over its allotted quota.",
  }), { status: 429, headers: { "content-type": "application/json" } });
  try {
    await assert.rejects(
      signEvmTransactionWithTurnkey(config, "ec808080808080018080"),
      /TURNKEY_EVM_SUBMIT_REJECTED_TURNKEY_EVM_API_429/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Turnkey classifies a transport failure during initial submit as unknown signing outcome", async () => {
  const originalFetch = globalThis.fetch;
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const compressed = ((publicKey[64]! & 1) === 1 ? "03" : "02")
    + [...publicKey.slice(1, 33)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const config = getTurnkeyEvmConfig({
    TURNKEY_API_PUBLIC_KEY: compressed,
    TURNKEY_API_PRIVATE_KEY: base64UrlToHex(privateJwk.d!),
    TURNKEY_ORGANIZATION_ID: "org-transport-test",
    TURNKEY_SIGN_WITH: wallet,
  }, wallet)!;

  globalThis.fetch = async () => { throw new Error("connection reset"); };
  try {
    await assert.rejects(
      signEvmTransactionWithTurnkey(config, "ec808080808080018080"),
      /TURNKEY_EVM_SUBMIT_OUTCOME_UNKNOWN/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Turnkey Base USDC preflight requests a zero self-transfer signature and never broadcasts", async () => {
  const originalFetch = globalThis.fetch;
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const prefix = (publicKey[64]! & 1) === 1 ? "03" : "02";
  const compressed = prefix + [...publicKey.slice(1, 33)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const privateHex = base64UrlToHex(privateJwk.d!);
  const methods: string[] = [];
  let signRequest: Record<string, unknown> | null = null;

  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url === "https://base.test") {
      const payload = JSON.parse(String(init?.body)) as { method: string };
      methods.push(payload.method);
      const results: Record<string, string> = {
        eth_chainId: "0x2105",
        eth_blockNumber: "0x1234",
        eth_getTransactionCount: "0x3",
        eth_gasPrice: "0x77359400",
        eth_estimateGas: "0xc350",
      };
      assert.ok(Object.prototype.hasOwnProperty.call(results, payload.method), `unexpected RPC method: ${payload.method}`);
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: results[payload.method] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    assert.equal(url, "https://api.turnkey.com/public/v1/submit/sign_transaction");
    signRequest = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({
      activity: {
        id: "preflight-activity",
        status: "ACTIVITY_STATUS_COMPLETED",
        result: { signTransactionResult: { signedTransaction: "f86c018504a817c800825208943333333333333333333333333333333333333333808025a0" + "1".repeat(64) + "a0" + "2".repeat(64) } },
      },
    }), { status: 200, headers: { "content-type": "application/json" } });
  };

  try {
    const result = await testTurnkeyBaseUsdcSigner({
      PAYMEGATE_EVM_PAYOUT_ADDRESS: wallet,
      TURNKEY_API_PUBLIC_KEY: compressed,
      TURNKEY_API_PRIVATE_KEY: privateHex,
      TURNKEY_ORGANIZATION_ID: "org-preflight",
      TURNKEY_SIGN_WITH: wallet,
      BASE_RPC_URL: "https://base.test",
    });
    assert.deepEqual(result, {
      status: "SIGNED_NOT_BROADCAST",
      walletAddress: wallet,
      network: "BASE",
      chainId: 8453,
      asset: "USDC",
      tokenContractAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      transferAmountBaseUnits: "0",
      broadcast: false,
    });
    assert.ok(methods.includes("eth_chainId"));
    assert.ok(methods.includes("eth_getTransactionCount"));
    assert.ok(methods.includes("eth_estimateGas"));
    assert.equal(methods.includes("eth_sendRawTransaction"), false);
    assert.equal(signRequest?.type, "ACTIVITY_TYPE_SIGN_TRANSACTION_V2");
    assert.equal(signRequest?.organizationId, "org-preflight");
    const parameters = signRequest?.parameters as Record<string, unknown>;
    assert.equal(parameters.signWith, wallet);
    assert.equal(parameters.type, "TRANSACTION_TYPE_ETHEREUM");
    const unsigned = String(parameters.unsignedTransaction);
    assert.match(unsigned, /^[0-9a-f]+$/i, "Turnkey V2 expects the unsigned RLP payload without a 0x prefix");
    assert.ok(!unsigned.startsWith("0x"));
    assert.ok(unsigned.toLowerCase().includes("833589fcd6edb6e08f4c7c32d4f71b54bda02913"));
    assert.ok(unsigned.toLowerCase().includes("a9059cbb"));
    assert.ok(unsigned.endsWith("8221058080"), "preflight transaction is restricted to Base chain ID 8453");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
