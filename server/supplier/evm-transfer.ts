import { and, eq } from "drizzle-orm";
import { createDigitalAssetEvent, listDigitalAssetLedger } from "@/server/accounting/digital-assets";
import { acctDigitalAssetEvent } from "@/database/drizzle/schema-digital-assets";
import { createDrizzleDb } from "@/database/drizzle";
import { acctAccount } from "@/database/drizzle/schema-settlement";
import { sideShiftGasReservePolicy, sideShiftGasTopup, sideShiftSupplierReload } from "@/database/drizzle/schema-sideshift";
import { BASE_USDC_CONTRACT, hasSufficientEvmConfirmations, historicalNativeUsdPrice, PAYMEGATE_EVM_CHAINS } from "@/server/payment/paymegate-settlement";
import { resolveTransactionFxRate } from "@/server/accounting/fx";
import { getSideShiftConfig, getSideShiftShift, matchesSideShiftReloadBinding } from "./sideshift";
import { transitionGasTopup } from "./gas-topup-lifecycle";
import { acquireSideShiftSourceAccountLocks, releaseSideShiftSourceAccountLocks } from "./sideshift-source-lock";
import { assertSignedEip155TransactionMatchesUnsigned, encodeErc20TransferCalldata, encodeUnsignedEip155Transaction, getTurnkeyEvmConfig, signEvmTransactionWithTurnkey } from "./turnkey-evm";

type RpcReceipt = {
  status?: unknown;
  blockNumber?: unknown;
  gasUsed?: unknown;
  effectiveGasPrice?: unknown;
};
type RpcTransaction = { hash?: unknown; gasPrice?: unknown; from?: unknown; to?: unknown; value?: unknown; input?: unknown };
type JsonRpcError = { code?: number; message?: string };

function isHex(value: unknown, bytes?: number): value is string {
  return typeof value === "string" && (bytes === undefined
    ? /^0x(?:[0-9a-f]{2})+$/i.test(value)
    : new RegExp(`^0x[0-9a-f]{${bytes * 2}}$`, "i").test(value));
}

function isEvmAddress(value: unknown): value is string {
  return typeof value === "string" && /^0x[0-9a-f]{40}$/i.test(value);
}

function normalizeEvmNetworkName(value: unknown) {
  const network = String(value ?? "").trim().toUpperCase();
  // SideShift calls Avalanche C-Chain "avax"; the internal Paymegate registry calls it "AVALANCHE".
  return network === "AVAX" ? "AVALANCHE" : network;
}

function decimalUnits(value: string, decimals: number): bigint | null {
  const match = /^(\d{1,24})(?:\.(\d+))?$/.exec(String(value ?? "").trim());
  if (!match) return null;
  const fraction = match[2] ?? "";
  if (fraction.length > decimals && /[1-9]/.test(fraction.slice(decimals))) return null;
  return BigInt(match[1]!) * (10n ** BigInt(decimals))
    + BigInt(fraction.slice(0, decimals).padEnd(decimals, "0") || "0");
}

/** Required per-network minimum native-gas reserve, expressed in native-asset units. */
export function getConfiguredEvmGasReserveUnits(runtime: Record<string, unknown>, network: string): bigint {
  const raw = String(runtime.SIDESHIFT_EVM_GAS_RESERVES ?? "").trim();
  if (!raw) throw new Error("SIDESHIFT_EVM_GAS_RESERVES_REQUIRED");
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error("SIDESHIFT_EVM_GAS_RESERVES_INVALID_JSON"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("SIDESHIFT_EVM_GAS_RESERVES_INVALID");
  }
  const normalizedNetwork = normalizeEvmNetworkName(network);
  const chain = PAYMEGATE_EVM_CHAINS.find((item) => item.network === normalizedNetwork);
  if (!chain?.nativeAsset) throw new Error("SIDESHIFT_EVM_NETWORK_UNSUPPORTED");
  const value = (parsed as Record<string, unknown>)[normalizedNetwork];
  if (typeof value !== "string" || !/^(?:0|[1-9]\d*)(?:\.\d{1,18})?$/.test(value)) {
    throw new Error("SIDESHIFT_EVM_GAS_RESERVE_MISSING_OR_INVALID");
  }
  const reserve = decimalUnits(value, 18);
  if (reserve === null || reserve <= 0n) throw new Error("SIDESHIFT_EVM_GAS_RESERVE_MISSING_OR_INVALID");
  return reserve;
}

function formatUnits(value: bigint, decimals: number) {
  const scale = 10n ** BigInt(decimals);
  const whole = value / scale;
  const fraction = (value % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

function hexQuantity(value: bigint) {
  if (value < 0n) throw new Error("SIDESHIFT_EVM_NEGATIVE_QUANTITY");
  return `0x${value.toString(16)}`;
}

function parseHexQuantity(value: unknown) {
  if (typeof value !== "string" || !/^0x[0-9a-f]+$/i.test(value)) throw new Error("SIDESHIFT_EVM_RPC_QUANTITY_INVALID");
  return BigInt(value);
}

function parseRpcOverrides(runtime: Record<string, unknown>) {
  const raw = String(runtime.PAYMEGATE_EVM_RPC_URLS ?? "").trim();
  if (!raw) return {} as Record<string, string>;
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error("PAYMEGATE_EVM_RPC_URLS_INVALID_JSON"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("PAYMEGATE_EVM_RPC_URLS_INVALID");
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    const network = key.trim().toUpperCase();
    if (typeof value !== "string") throw new Error("PAYMEGATE_EVM_RPC_URLS_INVALID");
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) throw new Error("PAYMEGATE_EVM_RPC_URLS_INVALID");
    result[network] = url.toString();
  }
  return result;
}

async function rpc<T>(
  url: string,
  method: string,
  params: unknown[],
  fallbackUrls: string[] = [],
): Promise<T> {
  const candidates = [...new Set([url, ...fallbackUrls].filter(Boolean))];
  let lastError: unknown;
  for (const candidate of candidates) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await fetch(candidate, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        redirect: "follow",
        signal: controller.signal,
      });
      if (!response.ok) {
        const error = new Error(`SIDESHIFT_EVM_RPC_HTTP_${response.status}`);
        // Public RPCs frequently rate-limit individual methods or burst traffic.
        // Retry only transient HTTP failures on another endpoint; never replay a
        // JSON-RPC application error (which may represent a real transaction issue).
        if (response.status !== 429 && response.status < 500) throw error;
        lastError = error;
        continue;
      }
      const payload = await response.json() as { result?: T; error?: JsonRpcError };
      if (payload.error) throw new Error(`SIDESHIFT_EVM_RPC_${payload.error.code ?? "ERROR"}`);
      if (!Object.prototype.hasOwnProperty.call(payload, "result")) throw new Error("SIDESHIFT_EVM_RPC_RESULT_MISSING");
      return payload.result as T;
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (message.startsWith("SIDESHIFT_EVM_RPC_HTTP_")) throw error;
      // Network/TLS/timeout failures are also eligible for endpoint failover.
      lastError = error;
    } finally {
      clearTimeout(timeout);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("SIDESHIFT_EVM_RPC_ALL_PROVIDERS_FAILED");
}

function getRpcFallbackUrls(runtime: Record<string, unknown>, network: string, preferredUrl: string) {
  const normalizedNetwork = normalizeEvmNetworkName(network);
  const chain = PAYMEGATE_EVM_CHAINS.find((item) => item.network === normalizedNetwork);
  if (!chain) return [];
  const overrides = parseRpcOverrides(runtime);
  const baseRpc = String(runtime.BASE_RPC_URL ?? "").trim();
  if (normalizedNetwork === "BASE" && baseRpc) overrides.BASE = baseRpc;
  return [
    ...(overrides[normalizedNetwork] ? [overrides[normalizedNetwork]!] : []),
    ...chain.rpcUrls,
  ].filter((url) => url !== preferredUrl);
}

export async function resolveRpc(runtime: Record<string, unknown>, network: string) {
  const normalizedNetwork = normalizeEvmNetworkName(network);
  const chain = PAYMEGATE_EVM_CHAINS.find((item) => item.network === normalizedNetwork);
  if (!chain) throw new Error("SIDESHIFT_EVM_NETWORK_UNSUPPORTED");
  const overrides = parseRpcOverrides(runtime);
  const baseRpc = String(runtime.BASE_RPC_URL ?? "").trim();
  if (normalizedNetwork === "BASE" && baseRpc) overrides.BASE = baseRpc;
  const configuredRpc = overrides[normalizedNetwork];
  const urls = [
    ...(configuredRpc ? [configuredRpc] : []),
    ...chain.rpcUrls.filter((value) => value !== configuredRpc),
  ];
  const attempts: Array<{ host: string; stage: string; error: string }> = [];
  for (const url of urls) {
    let host = "invalid-url";
    let stage = "URL_PARSE";
    try {
      const parsed = new URL(url);
      host = parsed.hostname;
      if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
        attempts.push({ host, stage, error: "RPC_URL_REJECTED" });
        continue;
      }
      stage = "CHAIN_ID";
      const chainId = await rpc<string>(url, "eth_chainId", []);
      if (chainId.toLowerCase() !== chain.chainId.toLowerCase()) {
        attempts.push({ host, stage, error: "CHAIN_ID_MISMATCH" });
        continue;
      }
      // Chain ID alone is insufficient: a misconfigured or partially responding
      // endpoint must also prove it can serve a current canonical block.
      stage = "BLOCK_NUMBER";
      const latestBlock = await rpc<string>(url, "eth_blockNumber", []);
      if (!/^0x[0-9a-f]+$/i.test(latestBlock)) {
        attempts.push({ host, stage, error: "BLOCK_NUMBER_INVALID" });
        continue;
      }
      return { chain, rpcUrl: url };
    } catch (cause) {
      const error = cause instanceof Error ? cause : new Error("UNKNOWN_ERROR");
      const rawMessage = error.message || "UNKNOWN_ERROR";
      const safeError = /^[A-Z0-9_:-]{1,80}$/i.test(rawMessage)
        ? rawMessage
        : (error.name === "AbortError" ? "TIMEOUT" : "FETCH_OR_RESPONSE_ERROR");
      // Keep enough runtime detail to distinguish DNS/TLS/connectivity failures,
      // rejected redirects, malformed JSON and platform fetch errors. Strip URLs,
      // credentials, IP addresses and long opaque tokens before logging.
      const sanitize = (value: unknown) => String(value ?? "")
        .replace(/https?:\/\/[^\s"'<>]+/gi, "[url]")
        .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[ip]")
        .replace(/0x[0-9a-f]{40,}/gi, "[hex]")
        .replace(/[\r\n\t]+/g, " ")
        .replace(/[^a-zA-Z0-9 _.:/()\-]/g, "")
        .slice(0, 140);
      const nested = error.cause && typeof error.cause === "object"
        ? error.cause as { name?: unknown; message?: unknown; code?: unknown }
        : null;
      attempts.push({
        host,
        stage,
        error: safeError,
        errorName: sanitize(error.name || "Error"),
        errorDetail: sanitize(rawMessage),
        causeName: sanitize(nested?.name),
        causeCode: sanitize(nested?.code),
        causeDetail: sanitize(nested?.message),
      } as typeof attempts[number] & Record<string, string>);
      // Try the next chain-specific public endpoint.
    }
  }
  // Hostnames and normalized error codes only: never log credentials, request
  // bodies, signatures, wallet secrets, or complete RPC URLs.
  console.warn("[evm-rpc] all providers failed", { network: normalizedNetwork, attempts });
  throw new Error(`SIDESHIFT_EVM_RPC_UNAVAILABLE_${normalizedNetwork}`);
}

async function binanceNativeUsdPrice(pair: string) {
  const url = new URL("https://data-api.binance.vision/api/v3/ticker/price");
  url.searchParams.set("symbol", pair);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetch(url, { headers: { accept: "application/json" }, redirect: "follow", signal: controller.signal });
    if (!response.ok) throw new Error("SIDESHIFT_GAS_PRICE_UNAVAILABLE");
    const result = await response.json() as { price?: unknown };
    const price = Number(result.price);
    if (!Number.isFinite(price) || price <= 0) throw new Error("SIDESHIFT_GAS_PRICE_UNAVAILABLE");
    return price;
  } finally {
    clearTimeout(timeout);
  }
}


export type TurnkeyEvmAutomationAsset = {
  network: string;
  assetSymbol: "USDC" | "USDT" | "PYUSD";
  tokenContractAddress: string;
};

const DEFAULT_TURNKEY_EVM_AUTOMATION_ASSETS: TurnkeyEvmAutomationAsset[] = [{
  network: "BASE",
  assetSymbol: "USDC",
  tokenContractAddress: BASE_USDC_CONTRACT.toLowerCase(),
}];

/**
 * Worker-side allowlist must mirror the active Turnkey API user's network,
 * token-contract and ERC-20 transfer policies. It defaults to the existing
 * Base USDC policy; additional assets require explicit operator configuration.
 */
export function getTurnkeyEvmAutomationAssets(runtime: Record<string, unknown>): TurnkeyEvmAutomationAsset[] {
  const raw = String(runtime.SIDESHIFT_TURNKEY_EVM_ASSETS ?? "").trim();
  if (!raw) return DEFAULT_TURNKEY_EVM_AUTOMATION_ASSETS.map((item) => ({ ...item }));
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error("SIDESHIFT_TURNKEY_EVM_ASSETS_INVALID_JSON"); }
  if (!Array.isArray(parsed) || parsed.length > 17) {
    throw new Error("SIDESHIFT_TURNKEY_EVM_ASSETS_INVALID");
  }
  const seen = new Set<string>();
  return parsed.map((entry): TurnkeyEvmAutomationAsset => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error("SIDESHIFT_TURNKEY_EVM_ASSETS_INVALID");
    }
    const value = entry as Record<string, unknown>;
    const network = normalizeEvmNetworkName(value.network);
    const assetSymbol = String(value.assetSymbol ?? "").trim().toUpperCase();
    const tokenContractAddress = String(value.tokenContractAddress ?? "").trim().toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(tokenContractAddress) || !["USDC", "USDT", "PYUSD"].includes(assetSymbol)) {
      throw new Error("SIDESHIFT_TURNKEY_EVM_ASSETS_INVALID");
    }
    const chain = PAYMEGATE_EVM_CHAINS.find((item) => item.network === network);
    const token = chain?.stablecoins.find((item) =>
      item.symbol === assetSymbol && item.contract.toLowerCase() === tokenContractAddress,
    );
    if (!chain || !token) throw new Error("SIDESHIFT_TURNKEY_EVM_ASSET_NOT_ALLOWLISTED");
    const key = `${network}:${assetSymbol}:${tokenContractAddress}`;
    if (seen.has(key)) throw new Error("SIDESHIFT_TURNKEY_EVM_ASSETS_DUPLICATE");
    seen.add(key);
    return { network, assetSymbol: assetSymbol as "USDC" | "USDT" | "PYUSD", tokenContractAddress };
  });
}

export function isTurnkeyEvmAssetAllowed(
  runtime: Record<string, unknown>,
  network: string,
  assetSymbol: string,
  tokenContractAddress: string,
) {
  const normalizedNetwork = normalizeEvmNetworkName(network);
  const normalizedAsset = String(assetSymbol ?? "").trim().toUpperCase();
  const normalizedContract = String(tokenContractAddress ?? "").trim().toLowerCase();
  return getTurnkeyEvmAutomationAssets(runtime).some((item) =>
    item.network === normalizedNetwork
    && item.assetSymbol === normalizedAsset
    && item.tokenContractAddress === normalizedContract,
  );
}


/** Complete stablecoin signing universe currently known to the Paymegate EVM registry (including PYUSD on Ethereum, Arbitrum and Polygon).
 * This is configuration guidance only; these assets are NOT enabled by default.
 */
export function getSupportedTurnkeyEvmAutomationAssets(): TurnkeyEvmAutomationAsset[] {
  return PAYMEGATE_EVM_CHAINS.flatMap((chain) => chain.stablecoins.map((token) => ({
    network: chain.network,
    assetSymbol: token.symbol,
    tokenContractAddress: token.contract.toLowerCase(),
  })));
}

export type TurnkeyEvmNativeAutomationAsset = {
  network: string;
  assetSymbol: string;
};

/** Complete native-coin signing universe currently known to the Paymegate EVM registry.
 * This is configuration guidance only; native-coin signing remains disabled by default.
 */
export function getSupportedTurnkeyEvmNativeAutomationAssets(): TurnkeyEvmNativeAutomationAsset[] {
  return PAYMEGATE_EVM_CHAINS.flatMap((chain) =>
    chain.nativeAsset ? [{ network: chain.network, assetSymbol: chain.nativeAsset.symbol }] : [],
  );
}

/** Native-coin signing is separately allow-listed and disabled by default. */
export function getTurnkeyEvmNativeAutomationAssets(runtime: Record<string, unknown>): TurnkeyEvmNativeAutomationAsset[] {
  const raw = String(runtime.SIDESHIFT_TURNKEY_EVM_NATIVE_ASSETS ?? "").trim();
  if (!raw) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error("SIDESHIFT_TURNKEY_EVM_NATIVE_ASSETS_INVALID_JSON"); }
  if (!Array.isArray(parsed) || parsed.length > 7) {
    throw new Error("SIDESHIFT_TURNKEY_EVM_NATIVE_ASSETS_INVALID");
  }
  const seen = new Set<string>();
  return parsed.map((entry): TurnkeyEvmNativeAutomationAsset => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error("SIDESHIFT_TURNKEY_EVM_NATIVE_ASSETS_INVALID");
    }
    const value = entry as Record<string, unknown>;
    const network = normalizeEvmNetworkName(value.network);
    const assetSymbol = String(value.assetSymbol ?? "").trim().toUpperCase();
    const chain = PAYMEGATE_EVM_CHAINS.find((item) => item.network === network);
    if (!chain?.nativeAsset || chain.nativeAsset.symbol !== assetSymbol) {
      throw new Error("SIDESHIFT_TURNKEY_EVM_NATIVE_ASSET_NOT_ALLOWLISTED");
    }
    const key = `${network}:${assetSymbol}`;
    if (seen.has(key)) throw new Error("SIDESHIFT_TURNKEY_EVM_NATIVE_ASSETS_DUPLICATE");
    seen.add(key);
    return { network, assetSymbol };
  });
}

export function isTurnkeyEvmNativeAssetAllowed(runtime: Record<string, unknown>, network: string, assetSymbol: string) {
  const normalizedNetwork = normalizeEvmNetworkName(network);
  const normalizedAsset = String(assetSymbol ?? "").trim().toUpperCase();
  return getTurnkeyEvmNativeAutomationAssets(runtime).some((item) =>
    item.network === normalizedNetwork && item.assetSymbol === normalizedAsset,
  );
}

/**
 * Quote-safe native transfer capacity after reserving a conservative same-chain
 * gas amount. Uses both the ledger quantity and the live on-chain native balance.
 */
export async function getNativeEvmFundingCapacity(
  runtime: Record<string, unknown>,
  network: string,
  walletAddress: string,
  ledgerQuantity: string,
) {
  if (!isEvmAddress(walletAddress)) throw new Error("PAYMEGATE_EVM_PAYOUT_ADDRESS_INVALID");
  const normalizedNetwork = normalizeEvmNetworkName(network);
  const chain = PAYMEGATE_EVM_CHAINS.find((item) => item.network === normalizedNetwork);
  if (!chain?.nativeAsset) throw new Error("SIDESHIFT_EVM_NETWORK_UNSUPPORTED");
  const { rpcUrl } = await resolveRpc(runtime, normalizedNetwork);
  const [nativeHex, gasPriceHex] = await Promise.all([
    rpc<string>(rpcUrl, "eth_getBalance", [walletAddress, "pending"]),
    rpc<string>(rpcUrl, "eth_gasPrice", []),
  ]);
  const nativeBalance = parseHexQuantity(nativeHex);
  const gasPrice = parseHexQuantity(gasPriceHex);
  const estimate = parseHexQuantity(await rpc<string>(rpcUrl, "eth_estimateGas", [{
    from: walletAddress, to: walletAddress, value: "0x0", data: "0x",
  }]));
  if (estimate <= 0n || estimate > 100_000n || gasPrice <= 0n) {
    throw new Error("SIDESHIFT_NATIVE_GAS_ESTIMATE_INVALID");
  }
  const gasLimit = (estimate * 150n + 99n) / 100n;
  const gasReserve = gasLimit * gasPrice;
  const ledgerUnits = decimalUnits(ledgerQuantity, 18);
  if (ledgerUnits === null) return "0";
  const configuredReserve = getConfiguredEvmGasReserveUnits(runtime, normalizedNetwork);
  const spendable = (ledgerUnits < nativeBalance ? ledgerUnits : nativeBalance) - gasReserve - configuredReserve;
  return spendable > 0n ? formatUnits(spendable, 18) : "0";
}

function isAcknowledged(runtime: Record<string, unknown>) {
  // SideShift recipients are dynamic per-order addresses. The Worker validates the live quote, exact recipient and amount; Turnkey policies must constrain the wallet, chain, token contract and ERC-20 method.
  return String(runtime.SIDESHIFT_AUTO_TRANSFER_ENABLED ?? "").toLowerCase() === "true"
    && String(runtime.SIDESHIFT_AUTO_TRANSFER_POLICY_ACK ?? "") === "SIDESHIFT_DYNAMIC_RECIPIENT_RISK_ACK";
}

export async function canAutoFundSideShift(runtime: Record<string, unknown>, payoutWallet: string) {
  if (!isAcknowledged(runtime)) return { enabled: false, reason: "SIDESHIFT_AUTO_TRANSFER_NOT_ENABLED" };
  const config = getTurnkeyEvmConfig(runtime, payoutWallet);
  if (!config) return { enabled: false, reason: "TURNKEY_EVM_SIGNER_NOT_CONFIGURED" };
  try {
    const stableAssets = getTurnkeyEvmAutomationAssets(runtime);
    const nativeAssets = getTurnkeyEvmNativeAutomationAssets(runtime);
    if (!stableAssets.length && !nativeAssets.length) return { enabled: false, reason: "TURNKEY_EVM_ASSET_ALLOWLIST_EMPTY" };
    const networks = new Set([...stableAssets, ...nativeAssets].map((asset) => asset.network));
    for (const network of networks) getConfiguredEvmGasReserveUnits(runtime, network);
  } catch {
    return { enabled: false, reason: "SIDESHIFT_EVM_ASSET_OR_GAS_RESERVE_CONFIG_INVALID" };
  }
  const maximumGasMyr = Number(runtime.SIDESHIFT_AUTO_MAX_GAS_FEE_MYR ?? 0);
  if (!Number.isFinite(maximumGasMyr) || maximumGasMyr <= 0) return { enabled: false, reason: "SIDESHIFT_AUTO_MAX_GAS_FEE_MYR_REQUIRED" };
  return { enabled: true, reason: null };
}
/** Requests and discards a zero-amount signing preflight for one allow-listed EVM stablecoin or native coin. */
export async function testTurnkeyEvmAssetSigner(
  runtime: Record<string, unknown>,
  network: string,
  assetSymbol: string,
) {
  const payoutWallet = String(runtime.PAYMEGATE_EVM_PAYOUT_ADDRESS ?? runtime.SIDESHIFT_REFUND_ADDRESS ?? "").trim();
  if (!isEvmAddress(payoutWallet)) throw new Error("PAYMEGATE_EVM_PAYOUT_ADDRESS_INVALID");
  const turnkey = getTurnkeyEvmConfig(runtime, payoutWallet);
  if (!turnkey) throw new Error("TURNKEY_EVM_SIGNER_NOT_CONFIGURED");
  const normalizedNetwork = normalizeEvmNetworkName(network);
  const normalizedAsset = String(assetSymbol ?? "").trim().toUpperCase();
  const chain = PAYMEGATE_EVM_CHAINS.find((item) => item.network === normalizedNetwork);
  const token = chain?.stablecoins.find((item) => item.symbol === normalizedAsset);
  const nativeSource = Boolean(chain?.nativeAsset && chain.nativeAsset.symbol === normalizedAsset);
  if (!chain || (!token && !nativeSource)) throw new Error("TURNKEY_PREFLIGHT_ASSET_UNSUPPORTED");
  if (token) {
    if (!isTurnkeyEvmAssetAllowed(runtime, chain.network, token.symbol, token.contract)) {
      throw new Error("TURNKEY_PREFLIGHT_ASSET_NOT_ENABLED");
    }
  } else if (!isTurnkeyEvmNativeAssetAllowed(runtime, chain.network, normalizedAsset)) {
    throw new Error("TURNKEY_PREFLIGHT_NATIVE_ASSET_NOT_ENABLED");
  }
  const { rpcUrl } = await resolveRpc(runtime, chain.network);
  const fallbackUrls = getRpcFallbackUrls(runtime, chain.network, rpcUrl);
  // Keep preflight RPC traffic sequential: parallel calls can trigger burst
  // limits on shared/public endpoints even when each method is individually cheap.
  const nonceHex = await rpc<string>(rpcUrl, "eth_getTransactionCount", [payoutWallet, "pending"], fallbackUrls);
  const gasPriceHex = await rpc<string>(rpcUrl, "eth_gasPrice", [], fallbackUrls);
  const nonce = parseHexQuantity(nonceHex);
  const gasPrice = parseHexQuantity(gasPriceHex);
  // A zero-value self-transfer has no economic effect; the signed bytes are discarded.
  const transferData = token
    ? "0xa9059cbb" + payoutWallet.slice(2).toLowerCase().padStart(64, "0") + "0".repeat(64)
    : "0x";
  const transactionTo = token ? token.contract : payoutWallet;
  const estimate = parseHexQuantity(await rpc<string>(rpcUrl, "eth_estimateGas", [{
    from: payoutWallet, to: transactionTo, value: "0x0", data: transferData,
  }], fallbackUrls));
  if (estimate <= 0n || estimate > 200_000n || gasPrice <= 0n) throw new Error("TURNKEY_PREFLIGHT_GAS_ESTIMATE_INVALID");
  const gasLimit = (estimate * 125n + 99n) / 100n;
  const unsignedTransaction = encodeUnsignedEip155Transaction({
    nonce, gasPrice, gasLimit, to: transactionTo, value: 0n, data: transferData, chainId: BigInt(chain.chainId),
  });
  const signedTransaction = await signEvmTransactionWithTurnkey(turnkey, unsignedTransaction);
  if (!isHex(signedTransaction)) throw new Error("TURNKEY_PREFLIGHT_SIGNED_TRANSACTION_INVALID");
  // Never return, persist or broadcast signedTransaction.
  return {
    status: "SIGNED_NOT_BROADCAST" as const,
    walletAddress: payoutWallet,
    network: chain.network,
    chainId: Number(BigInt(chain.chainId)),
    asset: normalizedAsset,
    tokenContractAddress: token?.contract ?? null,
    transferAmountBaseUnits: "0",
    broadcast: false as const,
  };
}

/** Backwards-compatible Base USDC signer test. */
export async function testTurnkeyBaseUsdcSigner(runtime: Record<string, unknown>) {
  return testTurnkeyEvmAssetSigner(runtime, "BASE", "USDC");
}

export type SideShiftWalletTransferFailureStatus = "REJECTED" | "FAILED" | "BROADCAST_UNKNOWN";

/** A 4xx from the initial submit request proves rejection; all later/ambiguous phases fail closed. */
export function classifySideShiftWalletTransferFailure(message: string, broadcastStarted: boolean): SideShiftWalletTransferFailureStatus {
  if (
    broadcastStarted
    || message === "TURNKEY_EVM_SIGNING_OUTCOME_UNKNOWN"
    || message === "TURNKEY_EVM_SUBMIT_OUTCOME_UNKNOWN"
    || message.startsWith("TURNKEY_EVM_API_")
  ) return "BROADCAST_UNKNOWN";
  if (message.startsWith("TURNKEY_EVM_SUBMIT_REJECTED_")) return "REJECTED";
  return "FAILED";
}


/** Prevents supplier reloads and gas conversions from spending the same stablecoin lot concurrently. */
export async function assertNoConflictingSideShiftSourceTransfers(
  database: D1Database,
  sourceAccountId: string,
  currentGasTopupId?: string,
  currentReloadId?: string,
) {
  const db = createDrizzleDb(database);
  const reloads = await db.select({
    reloadId: sideShiftSupplierReload.reloadId,
    status: sideShiftSupplierReload.status,
  }).from(sideShiftSupplierReload)
    .where(eq(sideShiftSupplierReload.depositAssetAccountId, sourceAccountId));
  const terminalReloadStatuses = new Set(["COMPLETED", "FAILED", "REFUNDED", "EXPIRED", "CANCELLED", "REJECTED"]);
  if (reloads.some((row) => row.reloadId !== currentReloadId
    && !terminalReloadStatuses.has(String(row.status).toUpperCase()))) {
    throw new Error("SIDESHIFT_SOURCE_ACCOUNT_HAS_ACTIVE_SUPPLIER_RELOAD");
  }
  const gasTopups = await db.select({
    topupId: sideShiftGasTopup.topupId,
    status: sideShiftGasTopup.status,
  }).from(sideShiftGasTopup)
    .where(eq(sideShiftGasTopup.sourceAccountId, sourceAccountId));
  const terminalGasStatuses = new Set(["COMPLETED", "FAILED", "EXPIRED"]);
  if (gasTopups.some((row) => row.topupId !== currentGasTopupId
    && !terminalGasStatuses.has(String(row.status).toUpperCase()))) {
    throw new Error("SIDESHIFT_SOURCE_ACCOUNT_HAS_ACTIVE_GAS_TOPUP");
  }
}

/**
 * Send an allow-listed EVM stablecoin or native-coin transfer from the Paymegate
 * wallet to the exact unique SideShift fixed-shift deposit address.
 */
export async function submitSideShiftEvmDeposit(
  database: D1Database,
  runtime: Record<string, unknown>,
  reloadId: string,
  now = new Date(),
) {
  const db = createDrizzleDb(database);
  const [reload] = await db.select().from(sideShiftSupplierReload)
    .where(eq(sideShiftSupplierReload.reloadId, reloadId)).limit(1);
  if (!reload || !reload.shiftId || !reload.depositAssetAccountId) throw new Error("SIDESHIFT_RELOAD_NOT_FOUND");
  await assertNoConflictingSideShiftSourceTransfers(database, reload.depositAssetAccountId, undefined, reloadId);
  if (reload.walletTransferHash || ["BROADCAST", "CONFIRMED", "BROADCAST_UNKNOWN", "SIGNING", "REJECTED"].includes(reload.walletTransferStatus)) {
    throw new Error("SIDESHIFT_WALLET_TRANSFER_ALREADY_ATTEMPTED");
  }
  const walletAddress = String(runtime.PAYMEGATE_EVM_PAYOUT_ADDRESS ?? runtime.SIDESHIFT_REFUND_ADDRESS ?? "").trim();
  if (!isEvmAddress(walletAddress)) throw new Error("PAYMEGATE_EVM_PAYOUT_ADDRESS_INVALID");
  const turnkey = getTurnkeyEvmConfig(runtime, walletAddress);
  if (!isAcknowledged(runtime) || !turnkey) throw new Error("SIDESHIFT_AUTO_TRANSFER_NOT_CONFIGURED");
  if (!reload.depositAddress || !isEvmAddress(reload.depositAddress)) throw new Error("SIDESHIFT_EVM_DEPOSIT_ADDRESS_INVALID");
  if (!reload.depositAssetDecimals || reload.depositAssetDecimals < 0 || reload.depositAssetDecimals > 36) {
    throw new Error("SIDESHIFT_DEPOSIT_DECIMALS_INVALID");
  }

  const chain = PAYMEGATE_EVM_CHAINS.find((item) => item.network === normalizeEvmNetworkName(reload.depositNetwork));
  if (!chain?.nativeAsset) throw new Error("SIDESHIFT_SOURCE_NETWORK_NOT_ALLOWLISTED");
  const assetSymbol = String(reload.depositCoin ?? "").toUpperCase();
  const supportedToken = chain.stablecoins.find((item) =>
    item.symbol === assetSymbol
    && item.contract.toLowerCase() === String(reload.depositTokenContractAddress ?? "").toLowerCase(),
  );
  const nativeSource = !reload.depositTokenContractAddress
    && chain.nativeAsset.symbol === assetSymbol
    && reload.depositAssetDecimals === 18;
  if (supportedToken) {
    if (supportedToken.decimals !== reload.depositAssetDecimals) throw new Error("SIDESHIFT_SOURCE_TOKEN_DECIMALS_MISMATCH");
    if (!isTurnkeyEvmAssetAllowed(runtime, chain.network, supportedToken.symbol, supportedToken.contract)) {
      throw new Error("TURNKEY_POLICY_RESTRICTS_AUTOMATION_TO_ALLOWLISTED_EVM_ASSETS");
    }
  } else if (nativeSource) {
    if (!isTurnkeyEvmNativeAssetAllowed(runtime, chain.network, assetSymbol)) {
      throw new Error("TURNKEY_POLICY_RESTRICTS_AUTOMATION_TO_ALLOWLISTED_NATIVE_EVM_ASSETS");
    }
  } else {
    throw new Error("SIDESHIFT_SOURCE_ASSET_NOT_ALLOWLISTED");
  }

  const [assetAccount] = await db.select().from(acctAccount).where(and(
    eq(acctAccount.accountId, reload.depositAssetAccountId),
    eq(acctAccount.accountType, "DIGITAL_ASSET"),
    eq(acctAccount.providerKey, "PAYMEGATE"),
    eq(acctAccount.custodianKey, "TURNKEY"),
    eq(acctAccount.isActive, true),
  )).limit(1);
  if (!assetAccount || assetAccount.walletAddress?.toLowerCase() !== walletAddress.toLowerCase()) {
    throw new Error("SIDESHIFT_SOURCE_ASSET_ACCOUNT_MISMATCH");
  }
  const accountContract = assetAccount.tokenContractAddress?.toLowerCase() ?? null;
  const expectedContract = supportedToken?.contract.toLowerCase() ?? null;
  if (
    assetAccount.assetSymbol?.toUpperCase() !== assetSymbol
    || assetAccount.network.toUpperCase() !== chain.network
    || accountContract !== expectedContract
  ) throw new Error("SIDESHIFT_SOURCE_ASSET_ACCOUNT_MISMATCH");

  if (!reload.quoteId) throw new Error("SIDESHIFT_RELOAD_QUOTE_ID_MISSING");
  const configuredRefundAddress = getSideShiftConfig(runtime).refundAddress;
  if (!reload.refundAddress || reload.refundAddress.toLowerCase() !== configuredRefundAddress.toLowerCase()) {
    throw new Error("SIDESHIFT_RELOAD_REFUND_ADDRESS_MISMATCH");
  }
  const liveShift = await getSideShiftShift(runtime, reload.shiftId);
  if (!matchesSideShiftReloadBinding(liveShift, {
    reloadId: reload.reloadId,
    shiftId: reload.shiftId,
    quoteId: reload.quoteId,
    depositAddress: reload.depositAddress,
    depositAmount: String(reload.depositAmount),
    depositCoin: assetSymbol,
    depositNetwork: String(reload.depositNetwork),
    depositAssetDecimals: reload.depositAssetDecimals,
    settleAddress: reload.moogoldPaymentAddress,
    refundAddress: configuredRefundAddress,
    settleAmount: String(reload.settleAmount),
    expiresAt: reload.expiresAt,
  }, now)) {
    throw new Error("SIDESHIFT_LIVE_SHIFT_DETAILS_MISMATCH");
  }

  const decimals = supportedToken?.decimals ?? 18;
  const quantity = decimalUnits(String(reload.depositAmount), decimals);
  if (quantity === null || quantity <= 0n) throw new Error("SIDESHIFT_DEPOSIT_AMOUNT_INVALID");
  const ledger = await listDigitalAssetLedger(database);
  const sourceLedger = ledger.accounts.find((item) => item.accountId === assetAccount.accountId);
  const availableUnits = decimalUnits(sourceLedger?.balanceQuantity ?? "0", decimals);
  if (availableUnits === null || availableUnits < quantity) throw new Error("SIDESHIFT_SOURCE_ASSET_BALANCE_INSUFFICIENT");

  const { rpcUrl } = await resolveRpc(runtime, chain.network);
  const nonce = parseHexQuantity(await rpc<string>(rpcUrl, "eth_getTransactionCount", [walletAddress, "pending"]));
  const gasPrice = parseHexQuantity(await rpc<string>(rpcUrl, "eth_gasPrice", []));
  const tokenAddress = supportedToken?.contract ?? null;
  const transferData = supportedToken ? encodeErc20TransferCalldata(reload.depositAddress, quantity) : "0x";
  const transactionTo = tokenAddress ?? reload.depositAddress;
  const transactionValue = nativeSource ? quantity : 0n;

  if (supportedToken) {
    const tokenBalanceData = `0x70a08231${walletAddress.slice(2).toLowerCase().padStart(64, "0")}`;
    const tokenBalance = parseHexQuantity(await rpc<string>(rpcUrl, "eth_call", [{ to: tokenAddress, data: tokenBalanceData }, "latest"]));
    if (tokenBalance < quantity) throw new Error("SIDESHIFT_ONCHAIN_TOKEN_BALANCE_INSUFFICIENT");
  }

  const estimate = parseHexQuantity(await rpc<string>(rpcUrl, "eth_estimateGas", [{
    from: walletAddress,
    to: transactionTo,
    value: hexQuantity(transactionValue),
    data: transferData,
  }]));
  if (estimate <= 0n || estimate > 200_000n || gasPrice <= 0n) {
    throw new Error("SIDESHIFT_GAS_ESTIMATE_INVALID");
  }
  const gasLimit = (estimate * 125n + 99n) / 100n;
  const maximumGasWei = gasLimit * gasPrice;
  const nativeBalance = parseHexQuantity(await rpc<string>(rpcUrl, "eth_getBalance", [walletAddress, "pending"]));
  const native = chain.nativeAsset;
  let gasFeeAccountId = assetAccount.accountId;

  if (nativeSource) {
    // The source native-coin account also pays its own gas; reserve both in the same balance.
    if (availableUnits < quantity + maximumGasWei || nativeBalance < quantity + maximumGasWei) {
      throw new Error("SIDESHIFT_NATIVE_ASSET_BALANCE_OR_GAS_INSUFFICIENT");
    }
  } else {
    const gasAccounts = await db.select().from(acctAccount).where(and(
      eq(acctAccount.accountType, "DIGITAL_ASSET"),
      eq(acctAccount.providerKey, "PAYMEGATE"),
      eq(acctAccount.custodianKey, "TURNKEY"),
      eq(acctAccount.assetSymbol, native.symbol),
      eq(acctAccount.network, chain.network),
      eq(acctAccount.isActive, true),
    ));
    const gasAccount = gasAccounts.find((item) =>
      item.walletAddress?.toLowerCase() === walletAddress.toLowerCase(),
    );
    if (!gasAccount) throw new Error("SIDESHIFT_GAS_ASSET_LEDGER_ACCOUNT_MISSING");
    gasFeeAccountId = gasAccount.accountId;
    const gasLedger = ledger.accounts.find((item) => item.accountId === gasAccount.accountId);
    const gasLedgerUnits = decimalUnits(gasLedger?.balanceQuantity ?? "0", 18);
    const configuredReserve = getConfiguredEvmGasReserveUnits(runtime, chain.network);
    if (gasLedgerUnits === null
      || gasLedgerUnits < maximumGasWei + configuredReserve
      || nativeBalance < maximumGasWei + configuredReserve) {
      throw new Error("SIDESHIFT_GAS_BALANCE_OR_LEDGER_INSUFFICIENT");
    }
  }

  const globalGasFeeCap = Number(runtime.SIDESHIFT_AUTO_MAX_GAS_FEE_MYR ?? 0);
  const networkGasFeeCap = Number(gasPolicy.maximumGasFeeMyr ?? 0);
  const maxGasMyr = Math.min(globalGasFeeCap, networkGasFeeCap);
  if (!Number.isFinite(maxGasMyr) || maxGasMyr <= 0) throw new Error("GAS_TOPUP_GAS_FEE_POLICY_CAP_REQUIRED");
  const nativeUsd = await binanceNativeUsdPrice(native.marketPair);
  const fx = await resolveTransactionFxRate(database, "USD", now.getTime());
  const maximumGasMyrEstimate = Number(maximumGasWei) / 1e18 * nativeUsd * fx.rate;
  if (!Number.isFinite(maximumGasMyrEstimate) || maximumGasMyrEstimate > maxGasMyr) {
    throw new Error("SIDESHIFT_GAS_FEE_LIMIT_EXCEEDED");
  }

  const unsignedTransaction = encodeUnsignedEip155Transaction({
    nonce, gasPrice, gasLimit, to: transactionTo, value: transactionValue, data: transferData, chainId: BigInt(chain.chainId),
  });

  // Claim before calling the remote signer. A timeout must never trigger an automatic second signature.
  const claim = await database.prepare(
    "UPDATE sideShiftSupplierReload SET walletTransferStatus = 'SIGNING', walletTransferAttemptedAt = ?, walletTransferErrorCode = NULL, updatedAt = ? WHERE reloadId = ? AND walletTransferStatus IN ('NOT_SENT', 'MANUAL_REQUIRED') AND walletTransferHash IS NULL AND walletTransferAttemptedAt IS NULL",
  ).bind(now.getTime(), now.getTime(), reloadId).run();
  if ((claim.meta?.changes ?? 0) !== 1) throw new Error("SIDESHIFT_WALLET_TRANSFER_ALREADY_ATTEMPTED");
  // The row is now durably claimed. Acquire the cross-workflow account lock
  // before invoking Turnkey; if the lock is busy, no signing request is made.
  try {
    await acquireSideShiftSourceAccountLocks(database, [reload.depositAssetAccountId, gasFeeAccountId], "SUPPLIER_RELOAD", reloadId, now);
  } catch (cause) {
    await db.update(sideShiftSupplierReload).set({
      walletTransferStatus: "FAILED",
      walletTransferErrorCode: "SIDESHIFT_SOURCE_ACCOUNT_LOCKED",
      updatedAt: now,
    }).where(eq(sideShiftSupplierReload.reloadId, reloadId));
    throw cause;
  }

  let broadcastStarted = false;
  try {
    const signed = await signEvmTransactionWithTurnkey(turnkey, unsignedTransaction);
    assertSignedEip155TransactionMatchesUnsigned(unsignedTransaction, signed, BigInt(chain.chainId));
    // Signing may take time. Re-check the dynamic SideShift order immediately before
    // broadcasting; if its quote expired or any provider field changed, discard the
    // signed bytes and fail closed rather than funding a stale or substituted shift.
    const latestShift = await getSideShiftShift(runtime, reload.shiftId);
    if (!matchesSideShiftReloadBinding(latestShift, {
      reloadId: reload.reloadId,
      shiftId: reload.shiftId,
      quoteId: reload.quoteId,
      depositAddress: reload.depositAddress,
      depositAmount: String(reload.depositAmount),
      depositCoin: assetSymbol,
      depositNetwork: String(reload.depositNetwork),
      depositAssetDecimals: reload.depositAssetDecimals,
      settleAddress: reload.moogoldPaymentAddress,
      refundAddress: configuredRefundAddress,
      settleAmount: String(reload.settleAmount),
      expiresAt: reload.expiresAt,
    }, new Date())) {
      throw new Error("SIDESHIFT_LIVE_SHIFT_CHANGED_BEFORE_BROADCAST");
    }
    let txHash: string;
    try {
      broadcastStarted = true;
      txHash = await rpc<string>(rpcUrl, "eth_sendRawTransaction", [signed]);
    } catch (cause) {
      await db.update(sideShiftSupplierReload).set({
        walletTransferStatus: "BROADCAST_UNKNOWN",
        walletTransferErrorCode: cause instanceof Error ? cause.message.slice(0, 240) : "SIDESHIFT_BROADCAST_UNKNOWN",
        updatedAt: new Date(),
      }).where(eq(sideShiftSupplierReload.reloadId, reloadId));
      throw new Error("SIDESHIFT_BROADCAST_OUTCOME_UNKNOWN");
    }
    if (!isHex(txHash, 32)) throw new Error("SIDESHIFT_BROADCAST_HASH_INVALID");
    await db.update(sideShiftSupplierReload).set({
      walletTransferHash: txHash,
      walletTransferStatus: "BROADCAST",
      walletTransferErrorCode: null,
      updatedAt: new Date(),
      notes: `Signed and broadcast allow-listed ${reload.depositCoin}/${reload.depositNetwork} ${nativeSource ? "native transfer" : "ERC-20 transfer"} to the exact SideShift fixed-shift deposit address.`,
    }).where(eq(sideShiftSupplierReload.reloadId, reloadId));
    return { status: "BROADCAST", txHash, network: reload.depositNetwork, asset: reload.depositCoin, quantity: reload.depositAmount };
  } catch (cause) {
    if (cause instanceof Error && cause.message === "SIDESHIFT_BROADCAST_OUTCOME_UNKNOWN") throw cause;
    const message = cause instanceof Error ? cause.message : String(cause);
    const failureStatus = classifySideShiftWalletTransferFailure(message, broadcastStarted);
    await db.update(sideShiftSupplierReload).set({
      walletTransferStatus: failureStatus,
      walletTransferErrorCode: message.slice(0, 240),
      updatedAt: new Date(),
    }).where(eq(sideShiftSupplierReload.reloadId, reloadId));
    // A deterministic failure before any ambiguous signer/broadcast outcome
    // proves the source asset was not spent. Unknown outcomes retain the lock.
    if (failureStatus === "FAILED" || failureStatus === "REJECTED") {
      await releaseSideShiftSourceAccountLocks(database, "SUPPLIER_RELOAD", reloadId);
    }
    throw cause;
  }
}

/** Exact native-coin transaction match; native sends have no ERC-20 Transfer log. */
export function matchesNativeEvmTransfer(
  transaction: RpcTransaction | null,
  transactionHash: string,
  walletAddress: string,
  depositAddress: string,
  expectedAmount: bigint,
) {
  let actualValue: bigint | null = null;
  try { actualValue = parseHexQuantity(transaction?.value); } catch { actualValue = null; }
  return Boolean(
    transaction
    && typeof transaction.hash === "string"
    && transaction.hash.toLowerCase() === transactionHash.toLowerCase()
    && typeof transaction.from === "string"
    && transaction.from.toLowerCase() === walletAddress.toLowerCase()
    && typeof transaction.to === "string"
    && transaction.to.toLowerCase() === depositAddress.toLowerCase()
    && actualValue === expectedAmount
    && transaction.input === "0x",
  );
}

function parseReceiptTransfer(
  receipt: RpcReceipt & { logs?: unknown },
  walletAddress: string,
  depositAddress: string,
  tokenAddress: string,
  decimals: number,
  expectedAmount: bigint,
) {
  if (receipt.status !== "0x1") return false;
  const logs = Array.isArray(receipt.logs) ? receipt.logs as Array<{ address?: unknown; topics?: unknown; data?: unknown }> : [];
  const transferTopic = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
  const topic = (address: string) => `0x${"0".repeat(24)}${address.slice(2).toLowerCase()}`;
  const matches = logs.filter((log) =>
    typeof log.address === "string"
    && log.address.toLowerCase() === tokenAddress.toLowerCase()
    && Array.isArray(log.topics)
    && String(log.topics[0]).toLowerCase() === transferTopic
    && String(log.topics[1]).toLowerCase() === topic(walletAddress)
    && String(log.topics[2]).toLowerCase() === topic(depositAddress)
    && isHex(log.data, 32)
    && BigInt(String(log.data)) === expectedAmount,
  );
  return matches.length === 1;
}

/** Confirms the exact ERC-20 transfer and posts actual native gas consumption to the FIFO ledger. */
export async function reconcileSideShiftEvmWalletTransfer(
  database: D1Database,
  runtime: Record<string, unknown>,
  reloadId: string,
  now = new Date(),
) {
  const db = createDrizzleDb(database);
  const [reload] = await db.select().from(sideShiftSupplierReload)
    .where(eq(sideShiftSupplierReload.reloadId, reloadId)).limit(1);
  if (!reload || !reload.walletTransferHash || !reload.depositNetwork || !reload.depositAssetAccountId) {
    return { status: "NOT_READY" as const };
  }
  if (reload.walletTransferStatus === "CONFIRMED") return { status: "CONFIRMED" as const };
  if (reload.walletTransferStatus !== "BROADCAST") return { status: reload.walletTransferStatus as string };
  const resolved = await resolveRpc(runtime, reload.depositNetwork);
  const txHash = reload.walletTransferHash;
  const receipt = await rpc<RpcReceipt & { logs?: unknown } | null>(resolved.rpcUrl, "eth_getTransactionReceipt", [txHash]);
  if (!receipt) return { status: "PENDING" as const };
  // Wait for the configured depth before treating either success or failure as final.
  // This prevents a shallow failed receipt from permanently blocking a re-included tx.
  const latestBlock = await rpc<string>(resolved.rpcUrl, "eth_blockNumber", []);
  if (!hasSufficientEvmConfirmations(String(receipt.blockNumber ?? ""), latestBlock, resolved.chain.minimumConfirmations)) {
    return { status: "PENDING" as const };
  }
  if (receipt.status !== "0x1") {
    await db.update(sideShiftSupplierReload).set({
      walletTransferStatus: "REVERTED",
      walletTransferErrorCode: "SIDESHIFT_EVM_TRANSFER_REVERTED",
      updatedAt: now,
    }).where(eq(sideShiftSupplierReload.reloadId, reloadId));
    return { status: "REVERTED" as const };
  }
  if (reload.depositAssetDecimals === null || !reload.depositAddress) {
    throw new Error("SIDESHIFT_TRANSFER_RECEIPT_METADATA_MISSING");
  }
  const [transaction] = await Promise.all([
    rpc<RpcTransaction | null>(resolved.rpcUrl, "eth_getTransactionByHash", [txHash]),
  ]);
  const expected = decimalUnits(String(reload.depositAmount), reload.depositAssetDecimals);
  const walletAddress = String(runtime.PAYMEGATE_EVM_PAYOUT_ADDRESS ?? runtime.SIDESHIFT_REFUND_ADDRESS ?? "").trim();
  const normalizedAsset = String(reload.depositCoin ?? "").toUpperCase();
  let transferMatches = false;
  if (expected !== null && reload.depositTokenContractAddress) {
    const supportedToken = resolved.chain.stablecoins.find((item) =>
      item.symbol === normalizedAsset
      && item.contract.toLowerCase() === reload.depositTokenContractAddress!.toLowerCase()
      && item.decimals === reload.depositAssetDecimals,
    );
    transferMatches = Boolean(supportedToken && parseReceiptTransfer(
      receipt,
      walletAddress,
      reload.depositAddress,
      reload.depositTokenContractAddress,
      reload.depositAssetDecimals,
      expected,
    ));
  } else if (expected !== null && !reload.depositTokenContractAddress) {
    // Native-coin sends have no ERC-20 Transfer log. Verify chain asset, exact
    // sender, recipient, value and an explicitly empty calldata field.
    transferMatches = Boolean(
      resolved.chain.nativeAsset?.symbol === normalizedAsset
      && reload.depositAssetDecimals === 18
      && matchesNativeEvmTransfer(transaction, txHash, walletAddress, reload.depositAddress, expected),
    );
  }
  if (!transferMatches) {
    await db.update(sideShiftSupplierReload).set({
      walletTransferStatus: "BROADCAST_UNKNOWN",
      walletTransferErrorCode: "SIDESHIFT_EVM_TRANSFER_RECEIPT_MISMATCH",
      updatedAt: now,
    }).where(eq(sideShiftSupplierReload.reloadId, reloadId));
    return { status: "BROADCAST_UNKNOWN" as const };
  }
  const gasUsed = parseHexQuantity(receipt.gasUsed);
  const effectiveGasPrice = receipt.effectiveGasPrice
    ? parseHexQuantity(receipt.effectiveGasPrice)
    : parseHexQuantity(transaction?.gasPrice);
  const feeWei = gasUsed * effectiveGasPrice;
  const native = resolved.chain.nativeAsset;
  if (!native || feeWei <= 0n) throw new Error("SIDESHIFT_ACTUAL_GAS_FEE_INVALID");

  const payoutWallet = String(runtime.PAYMEGATE_EVM_PAYOUT_ADDRESS ?? runtime.SIDESHIFT_REFUND_ADDRESS ?? "").trim();
  let gasAccount: typeof acctAccount.$inferSelect | null = null;
  if (!reload.depositTokenContractAddress) {
    // A native-coin source pays both the SideShift amount and network gas from
    // the same ledger account selected for this reload.
    const [nativeSourceAccount] = await db.select().from(acctAccount).where(and(
      eq(acctAccount.accountId, reload.depositAssetAccountId),
      eq(acctAccount.accountType, "DIGITAL_ASSET"),
      eq(acctAccount.providerKey, "PAYMEGATE"),
      eq(acctAccount.custodianKey, "TURNKEY"),
      eq(acctAccount.isActive, true),
    )).limit(1);
    if (
      nativeSourceAccount
      && nativeSourceAccount.walletAddress?.toLowerCase() === payoutWallet.toLowerCase()
      && nativeSourceAccount.assetSymbol?.toUpperCase() === native.symbol
      && nativeSourceAccount.network?.toUpperCase() === resolved.chain.network
      && !nativeSourceAccount.tokenContractAddress
    ) gasAccount = nativeSourceAccount;
  } else {
    const gasAccounts = await db.select().from(acctAccount).where(and(
      eq(acctAccount.accountType, "DIGITAL_ASSET"),
      eq(acctAccount.providerKey, "PAYMEGATE"),
      eq(acctAccount.custodianKey, "TURNKEY"),
      eq(acctAccount.assetSymbol, native.symbol),
      eq(acctAccount.network, resolved.chain.network),
      eq(acctAccount.isActive, true),
    ));
    gasAccount = gasAccounts.find((item) => item.walletAddress?.toLowerCase() === payoutWallet.toLowerCase()) ?? null;
  }
  if (!gasAccount) throw new Error("SIDESHIFT_GAS_ASSET_LEDGER_ACCOUNT_MISSING");

  let eventDate = now;
  if (typeof receipt.blockNumber === "string") {
    try {
      const block = await rpc<{ timestamp?: unknown } | null>(resolved.rpcUrl, "eth_getBlockByNumber", [receipt.blockNumber, false]);
      if (typeof block?.timestamp === "string" && /^0x[0-9a-f]+$/i.test(block.timestamp)) {
        eventDate = new Date(Number(BigInt(block.timestamp)) * 1000);
      }
    } catch {
      // Use confirmation time if block lookup is temporarily unavailable.
    }
  }
  const externalRef = `SIDESHIFT-GAS:${reloadId}`;
  const [existingFee] = await db.select({ eventId: acctDigitalAssetEvent.eventId, outputValueMyr: acctDigitalAssetEvent.outputValueMyr })
    .from(acctDigitalAssetEvent).where(eq(acctDigitalAssetEvent.externalRef, externalRef)).limit(1);
  const feeQuantity = formatUnits(feeWei, 18);
  let feeMyr = Number(existingFee?.outputValueMyr ?? 0);
  if (!existingFee) {
    const nativeUsd = await historicalNativeUsdPrice(native.marketPair, eventDate);
    if (!nativeUsd) throw new Error("SIDESHIFT_GAS_HISTORICAL_PRICE_UNAVAILABLE");
    const fx = await resolveTransactionFxRate(database, "USD", eventDate.getTime());
    feeMyr = Math.round(Number(feeQuantity) * nativeUsd * fx.rate * 100) / 100;
    if (!Number.isFinite(feeMyr) || feeMyr <= 0) throw new Error("SIDESHIFT_GAS_FEE_VALUE_INVALID");
    await createDigitalAssetEvent(database, {
      eventDate,
      eventType: "FEE",
      sourceAccountId: gasAccount.accountId,
      quantity: feeQuantity,
      outputValueMyr: feeMyr,
      externalRef,
      txHash,
      counterpartyAddress: reload.depositAddress,
      exchangeRateSource: `${native.symbol}/USDT Binance 1-minute close ${nativeUsd} × BNM monthly USD/MYR ${fx.rate} (${fx.yearMonth}, ${fx.source})`,
      evidenceRef: reload.shiftId ?? reloadId,
      notes: `Actual network gas for SideShift ${reload.depositCoin}/${reload.depositNetwork} funding transaction; receipt gasUsed × effectiveGasPrice.`,
      createdBy: "SIDESHIFT_AUTO_TRANSFER_GAS",
    });
  }

  await db.update(sideShiftSupplierReload).set({
    walletTransferStatus: "CONFIRMED",
    walletTransferFeeQuantity: feeQuantity,
    walletTransferFeeAsset: native.symbol,
    walletTransferFeeMyr: feeMyr,
    walletTransferErrorCode: null,
    updatedAt: now,
  }).where(eq(sideShiftSupplierReload.reloadId, reloadId));
  return { status: "CONFIRMED" as const, feeQuantity, feeAsset: native.symbol };
}


/**
 * Signs and broadcasts the ERC-20 source deposit for a previously persisted
 * native-gas SideShift. Unknown signer or broadcast outcomes are paused and
 * must be reconciled manually; this function never retries them.
 */
export async function submitSideShiftGasTopupDeposit(
  database: D1Database,
  runtime: Record<string, unknown>,
  topupId: string,
  now = new Date(),
) {
  const db = createDrizzleDb(database);
  const [topup] = await db.select().from(sideShiftGasTopup)
    .where(eq(sideShiftGasTopup.topupId, topupId)).limit(1);
  if (!topup || topup.status !== "QUOTED" || !topup.shiftId || !topup.quoteId
    || !topup.depositAddress || !topup.depositAmount || !topup.quoteExpiresAt) {
    throw new Error("GAS_TOPUP_NOT_READY_FOR_SIGNING");
  }
  await assertNoConflictingSideShiftSourceTransfers(database, topup.sourceAccountId, topupId);
  if (topup.quoteExpiresAt.getTime() <= now.getTime() + 30_000) {
    await transitionGasTopup(database, topupId, "EXPIRED", { failureCode: "GAS_TOPUP_QUOTE_EXPIRED" }, now);
    throw new Error("GAS_TOPUP_QUOTE_EXPIRED");
  }
  const walletAddress = String(runtime.PAYMEGATE_EVM_PAYOUT_ADDRESS ?? runtime.SIDESHIFT_REFUND_ADDRESS ?? "").trim();
  if (!isEvmAddress(walletAddress) || walletAddress.toLowerCase() !== topup.walletAddress.toLowerCase()) {
    throw new Error("GAS_TOPUP_WALLET_MISMATCH");
  }
  const turnkey = getTurnkeyEvmConfig(runtime, walletAddress);
  if (!isAcknowledged(runtime) || !turnkey) throw new Error("SIDESHIFT_AUTO_TRANSFER_NOT_CONFIGURED");
  if (String(runtime.SIDESHIFT_GAS_SIGNER_PREFLIGHT_ACK ?? "") !== "TURNKEY_ALL_NETWORK_SIGNER_PREFLIGHT_PASSED") {
    throw new Error("GAS_TOPUP_SIGNER_PREFLIGHT_ACK_REQUIRED");
  }

  const network = normalizeEvmNetworkName(topup.network);
  const chain = PAYMEGATE_EVM_CHAINS.find((item) => item.network === network);
  const token = chain?.stablecoins.find((item) =>
    item.symbol === topup.sourceAssetSymbol
    && item.contract.toLowerCase() === topup.sourceTokenContractAddress.toLowerCase(),
  );
  if (!chain?.nativeAsset || !token || !isTurnkeyEvmAssetAllowed(runtime, network, token.symbol, token.contract)) {
    throw new Error("GAS_TOPUP_SOURCE_ASSET_NOT_ALLOWLISTED");
  }
  if (topup.gasAssetSymbol !== chain.nativeAsset.symbol || topup.sourceDecimals !== token.decimals) {
    throw new Error("GAS_TOPUP_ASSET_METADATA_MISMATCH");
  }

  const [gasPolicy] = await db.select().from(sideShiftGasReservePolicy)
    .where(eq(sideShiftGasReservePolicy.network, network)).limit(1);
  if (!gasPolicy?.enabled || gasPolicy.gasAssetSymbol !== chain.nativeAsset.symbol) {
    throw new Error("GAS_TOPUP_POLICY_DISABLED_OR_MISMATCHED");
  }
  const configuredRefundAddress = getSideShiftConfig(runtime).refundAddress;
  const assertLiveShift = async () => {
    const shift = await getSideShiftShift(runtime, topup.shiftId!);
    const depositAmount = decimalUnits(String(topup.depositAmount), token.decimals);
    const settleAmount = decimalUnits(String(topup.expectedGasAmount), 18);
    const shiftDepositAmount = decimalUnits(String(shift.depositAmount), token.decimals);
    const shiftSettleAmount = decimalUnits(String(shift.settleAmount ?? ""), 18);
    if (shift.id !== topup.shiftId || shift.type !== "fixed" || shift.status !== "waiting"
      || shift.quoteId !== topup.quoteId
      || shift.depositCoin?.toUpperCase() !== token.symbol
      || normalizeEvmNetworkName(shift.depositNetwork) !== network
      || shift.depositAddress?.toLowerCase() !== topup.depositAddress!.toLowerCase()
      || shiftDepositAmount === null || shiftDepositAmount !== depositAmount
      || shift.settleCoin?.toUpperCase() !== chain.nativeAsset!.symbol
      || normalizeEvmNetworkName(shift.settleNetwork) !== network
      || shift.settleAddress?.toLowerCase() !== walletAddress.toLowerCase()
      || shift.refundAddress?.toLowerCase() !== configuredRefundAddress.toLowerCase()
      || shiftSettleAmount === null || shiftSettleAmount !== settleAmount
      || !Number.isFinite(new Date(shift.expiresAt).getTime())
      || new Date(shift.expiresAt).getTime() <= Date.now() + 30_000
      || new Date(shift.expiresAt).getTime() > topup.quoteExpiresAt!.getTime() + 30_000) {
      throw new Error("GAS_TOPUP_LIVE_SHIFT_BINDING_MISMATCH");
    }
    return shift;
  };
  await assertLiveShift();

  const [sourceAccount] = await db.select().from(acctAccount).where(and(
    eq(acctAccount.accountId, topup.sourceAccountId),
    eq(acctAccount.accountType, "DIGITAL_ASSET"),
    eq(acctAccount.providerKey, "PAYMEGATE"),
    eq(acctAccount.custodianKey, "TURNKEY"),
    eq(acctAccount.isActive, true),
  )).limit(1);
  if (!sourceAccount || sourceAccount.walletAddress?.toLowerCase() !== walletAddress.toLowerCase()
    || sourceAccount.assetSymbol?.toUpperCase() !== token.symbol
    || sourceAccount.network.toUpperCase() !== network
    || sourceAccount.tokenContractAddress?.toLowerCase() !== token.contract.toLowerCase()) {
    throw new Error("GAS_TOPUP_SOURCE_ACCOUNT_MISMATCH");
  }
  const [gasAccount] = await db.select().from(acctAccount).where(and(
    eq(acctAccount.accountId, topup.gasAccountId),
    eq(acctAccount.accountType, "DIGITAL_ASSET"),
    eq(acctAccount.providerKey, "PAYMEGATE"),
    eq(acctAccount.custodianKey, "TURNKEY"),
    eq(acctAccount.isActive, true),
  )).limit(1);
  if (!gasAccount || gasAccount.walletAddress?.toLowerCase() !== walletAddress.toLowerCase()
    || gasAccount.assetSymbol?.toUpperCase() !== chain.nativeAsset.symbol
    || gasAccount.network.toUpperCase() !== network
    || gasAccount.tokenContractAddress) {
    throw new Error("GAS_TOPUP_GAS_ACCOUNT_MISMATCH");
  }

  const ledger = await listDigitalAssetLedger(database);
  const sourceLedger = ledger.accounts.find((item) => item.accountId === sourceAccount.accountId);
  const gasLedger = ledger.accounts.find((item) => item.accountId === gasAccount.accountId);
  const amount = decimalUnits(String(topup.depositAmount), token.decimals);
  const sourceAvailable = decimalUnits(sourceLedger?.balanceQuantity ?? "0", token.decimals);
  if (amount === null || amount <= 0n || sourceAvailable === null || sourceAvailable < amount) {
    throw new Error("GAS_TOPUP_SOURCE_LEDGER_BALANCE_INSUFFICIENT");
  }

  const { rpcUrl } = await resolveRpc(runtime, network);
  const nonce = parseHexQuantity(await rpc<string>(rpcUrl, "eth_getTransactionCount", [walletAddress, "pending"]));
  const gasPrice = parseHexQuantity(await rpc<string>(rpcUrl, "eth_gasPrice", []));
  const tokenBalanceData = `0x70a08231${walletAddress.slice(2).toLowerCase().padStart(64, "0")}`;
  const tokenBalance = parseHexQuantity(await rpc<string>(rpcUrl, "eth_call", [{ to: token.contract, data: tokenBalanceData }, "latest"]));
  if (tokenBalance < amount) throw new Error("GAS_TOPUP_ONCHAIN_SOURCE_BALANCE_INSUFFICIENT");
  const calldata = encodeErc20TransferCalldata(topup.depositAddress, amount);
  const estimate = parseHexQuantity(await rpc<string>(rpcUrl, "eth_estimateGas", [{
    from: walletAddress, to: token.contract, value: "0x0", data: calldata,
  }]));
  if (estimate <= 0n || estimate > 200_000n || gasPrice <= 0n) {
    throw new Error("GAS_TOPUP_GAS_ESTIMATE_INVALID");
  }
  const gasLimit = (estimate * 125n + 99n) / 100n;
  const maximumGasWei = gasLimit * gasPrice;
  const nativeBalance = parseHexQuantity(await rpc<string>(rpcUrl, "eth_getBalance", [walletAddress, "pending"]));
  const gasLedgerUnits = decimalUnits(gasLedger?.balanceQuantity ?? "0", 18);
  const reserve = getConfiguredEvmGasReserveUnits(runtime, network);
  if (gasLedgerUnits === null || gasLedgerUnits < maximumGasWei + reserve
    || nativeBalance < maximumGasWei + reserve) {
    throw new Error("SIDESHIFT_GAS_BALANCE_OR_LEDGER_INSUFFICIENT");
  }
  const globalMaxGasMyr = Number(runtime.SIDESHIFT_AUTO_MAX_GAS_FEE_MYR ?? 0);
  const networkMaxGasMyr = Number(gasPolicy.maximumGasFeeMyr ?? 0);
  const maxGasMyr = Math.min(globalMaxGasMyr, networkMaxGasMyr);
  if (!Number.isFinite(globalMaxGasMyr) || globalMaxGasMyr <= 0
    || !Number.isFinite(networkMaxGasMyr) || networkMaxGasMyr <= 0
    || !Number.isFinite(maxGasMyr) || maxGasMyr <= 0) {
    throw new Error("SIDESHIFT_GAS_NETWORK_AND_GLOBAL_FEE_LIMITS_REQUIRED");
  }
  const nativeUsd = await binanceNativeUsdPrice(chain.nativeAsset.marketPair);
  const fx = await resolveTransactionFxRate(database, "USD", now.getTime());
  const estimatedGasMyr = Number(maximumGasWei) / 1e18 * nativeUsd * fx.rate;
  if (!Number.isFinite(estimatedGasMyr) || estimatedGasMyr > maxGasMyr) {
    throw new Error("SIDESHIFT_GAS_FEE_LIMIT_EXCEEDED");
  }

  const unsigned = encodeUnsignedEip155Transaction({
    nonce, gasPrice, gasLimit, to: token.contract, value: 0n, data: calldata,
    chainId: BigInt(chain.chainId),
  });
  await transitionGasTopup(database, topupId, "SIGNING", {}, now);
  try {
    await acquireSideShiftSourceAccountLocks(database, [topup.sourceAccountId, topup.gasAccountId], "GAS_TOPUP", topupId, now);
  } catch (cause) {
    await transitionGasTopup(database, topupId, "FAILED", {
      failureCode: "SIDESHIFT_SOURCE_ACCOUNT_LOCKED",
      operatorNote: "No signing request was made because another workflow holds the source account lock.",
    }, now);
    throw cause;
  }
  let broadcastStarted = false;
  try {
    const signed = await signEvmTransactionWithTurnkey(turnkey, unsigned);
    assertSignedEip155TransactionMatchesUnsigned(unsigned, signed, BigInt(chain.chainId));
    await assertLiveShift();
    broadcastStarted = true;
    const txHash = await rpc<string>(rpcUrl, "eth_sendRawTransaction", [signed]);
    if (!isHex(txHash, 32)) throw new Error("GAS_TOPUP_BROADCAST_HASH_INVALID");
    await transitionGasTopup(database, topupId, "BROADCAST", {
      sourceTxHash: txHash,
      sourceTxNonce: nonce.toString(),
    }, new Date());
    return { status: "BROADCAST" as const, topupId, txHash, network, sourceAsset: token.symbol, amount: topup.depositAmount };
  } catch (error) {
    const message = error instanceof Error ? error.message : "GAS_TOPUP_SIGN_OR_BROADCAST_UNKNOWN";
    try {
      await transitionGasTopup(database, topupId, "PAUSED_MANUAL_REVIEW", {
        failureCode: message.slice(0, 200),
        operatorNote: broadcastStarted
          ? "Broadcast response may be ambiguous. Check chain transaction and Turnkey activity before any retry."
          : "Signing or pre-broadcast outcome is uncertain. Check Turnkey activity before any retry.",
      }, new Date());
    } catch {
      // Preserve original error; a non-terminal SIGNING row still blocks future refills.
    }
    throw error;
  }
}


/** Confirms the exact ERC-20 deposit and books the actual native network fee once. */
export async function reconcileSideShiftGasTopupSource(
  database: D1Database,
  runtime: Record<string, unknown>,
  topupId: string,
  now = new Date(),
) {
  const db = createDrizzleDb(database);
  const [topup] = await db.select().from(sideShiftGasTopup)
    .where(eq(sideShiftGasTopup.topupId, topupId)).limit(1);
  if (!topup || !topup.sourceTxHash || !topup.depositAddress) return { status: "NOT_READY" as const };
  if (topup.status === "SOURCE_CONFIRMED" || ["SETTLING", "RECONCILING", "COMPLETED"].includes(topup.status)) {
    return { status: topup.status as string };
  }
  if (topup.status !== "BROADCAST") return { status: topup.status as string };

  const network = normalizeEvmNetworkName(topup.network);
  const chain = PAYMEGATE_EVM_CHAINS.find((item) => item.network === network);
  const token = chain?.stablecoins.find((item) =>
    item.symbol === topup.sourceAssetSymbol
    && item.contract.toLowerCase() === topup.sourceTokenContractAddress.toLowerCase(),
  );
  if (!chain?.nativeAsset || !token || token.decimals !== topup.sourceDecimals) {
    throw new Error("GAS_TOPUP_SOURCE_RECEIPT_METADATA_INVALID");
  }
  const resolved = await resolveRpc(runtime, network);
  const txHash = topup.sourceTxHash;
  const receipt = await rpc<RpcReceipt & { logs?: unknown } | null>(
    resolved.rpcUrl, "eth_getTransactionReceipt", [txHash],
  );
  if (!receipt) return { status: "PENDING" as const };
  const latestBlock = await rpc<string>(resolved.rpcUrl, "eth_blockNumber", []);
  if (!hasSufficientEvmConfirmations(
    String(receipt.blockNumber ?? ""), latestBlock, resolved.chain.minimumConfirmations,
  )) return { status: "PENDING" as const };

  const [transaction] = await Promise.all([
    rpc<RpcTransaction | null>(resolved.rpcUrl, "eth_getTransactionByHash", [txHash]),
  ]);
  const amount = decimalUnits(String(topup.depositAmount), token.decimals);
  const walletAddress = topup.walletAddress;
  const expectedCalldata = amount === null ? "" : encodeErc20TransferCalldata(topup.depositAddress, amount);
  const transferMatches = Boolean(
    receipt.status === "0x1"
    && amount !== null && amount > 0n
    && typeof transaction?.hash === "string" && transaction.hash.toLowerCase() === txHash.toLowerCase()
    && typeof transaction.from === "string" && transaction.from.toLowerCase() === walletAddress.toLowerCase()
    && typeof transaction.to === "string" && transaction.to.toLowerCase() === token.contract.toLowerCase()
    && typeof transaction.value === "string" && BigInt(transaction.value) === 0n
    && typeof transaction.input === "string" && transaction.input.toLowerCase() === expectedCalldata.toLowerCase()
    && parseReceiptTransfer(
      receipt,
      walletAddress,
      topup.depositAddress,
      token.contract,
      token.decimals,
      amount,
    ),
  );

  const gasUsed = parseHexQuantity(receipt.gasUsed);
  const effectiveGasPrice = receipt.effectiveGasPrice
    ? parseHexQuantity(receipt.effectiveGasPrice)
    : parseHexQuantity(transaction?.gasPrice);
  const feeWei = gasUsed * effectiveGasPrice;
  if (feeWei <= 0n) throw new Error("GAS_TOPUP_ACTUAL_NETWORK_FEE_INVALID");

  const [gasAccount] = await db.select().from(acctAccount).where(and(
    eq(acctAccount.accountId, topup.gasAccountId),
    eq(acctAccount.accountType, "DIGITAL_ASSET"),
    eq(acctAccount.providerKey, "PAYMEGATE"),
    eq(acctAccount.custodianKey, "TURNKEY"),
    eq(acctAccount.isActive, true),
  )).limit(1);
  if (!gasAccount || gasAccount.walletAddress?.toLowerCase() !== walletAddress.toLowerCase()
    || gasAccount.assetSymbol?.toUpperCase() !== chain.nativeAsset.symbol
    || gasAccount.network.toUpperCase() !== network) {
    throw new Error("GAS_TOPUP_GAS_ACCOUNT_MISMATCH");
  }

  let eventDate = now;
  if (typeof receipt.blockNumber === "string") {
    try {
      const block = await rpc<{ timestamp?: unknown } | null>(
        resolved.rpcUrl, "eth_getBlockByNumber", [receipt.blockNumber, false],
      );
      if (typeof block?.timestamp === "string" && /^0x[0-9a-f]+$/i.test(block.timestamp)) {
        eventDate = new Date(Number(BigInt(block.timestamp)) * 1000);
      }
    } catch {
      // Confirmation time is the fallback when a public RPC cannot serve the block.
    }
  }
  const feeQuantity = formatUnits(feeWei, 18);
  const feeExternalRef = `SIDESHIFT-GAS-TOPUP-FEE:${topup.topupId}`;
  const [existingFee] = await db.select({
    eventId: acctDigitalAssetEvent.eventId,
    outputValueMyr: acctDigitalAssetEvent.outputValueMyr,
  }).from(acctDigitalAssetEvent)
    .where(eq(acctDigitalAssetEvent.externalRef, feeExternalRef)).limit(1);
  if (!existingFee) {
    const nativeUsd = await historicalNativeUsdPrice(chain.nativeAsset.marketPair, eventDate);
    if (!nativeUsd) throw new Error("GAS_TOPUP_HISTORICAL_GAS_PRICE_UNAVAILABLE");
    const fx = await resolveTransactionFxRate(database, "USD", eventDate.getTime());
    const feeMyr = Math.round(Number(feeQuantity) * nativeUsd * fx.rate * 100) / 100;
    if (!Number.isFinite(feeMyr) || feeMyr <= 0) throw new Error("GAS_TOPUP_GAS_FEE_VALUE_INVALID");
    await createDigitalAssetEvent(database, {
      eventDate,
      eventType: "FEE",
      sourceAccountId: gasAccount.accountId,
      quantity: feeQuantity,
      outputValueMyr: feeMyr,
      externalRef: feeExternalRef,
      txHash,
      counterpartyAddress: topup.depositAddress,
      exchangeRateSource: `${chain.nativeAsset.symbol}/USDT Binance historical price ${nativeUsd} × BNM monthly USD/MYR ${fx.rate} (${fx.yearMonth}, ${fx.source})`,
      evidenceRef: topup.shiftId ?? topupId,
      notes: `Actual network fee for SideShift gas top-up source deposit; receipt gasUsed × effectiveGasPrice.`,
      createdBy: "SIDESHIFT_GAS_TOPUP",
    });
  }

  if (!transferMatches) {
    await transitionGasTopup(database, topupId, "PAUSED_MANUAL_REVIEW", {
      sourceTxBlockNumber: Number(BigInt(String(receipt.blockNumber))),
      failureCode: "GAS_TOPUP_SOURCE_RECEIPT_MISMATCH",
      operatorNote: "The confirmed source transaction did not match the exact SideShift ERC-20 deposit. Verify the chain and SideShift order manually.",
    }, now);
    return { status: "PAUSED_MANUAL_REVIEW" as const, feeQuantity, feeAsset: chain.nativeAsset.symbol };
  }

  await transitionGasTopup(database, topupId, "SOURCE_CONFIRMED", {
    sourceTxBlockNumber: Number(BigInt(String(receipt.blockNumber))),
    operatorNote: "Exact ERC-20 source deposit confirmed at the network's configured confirmation depth; actual network fee booked.",
  }, now);
  return { status: "SOURCE_CONFIRMED" as const, feeQuantity, feeAsset: chain.nativeAsset.symbol };
}


/**
 * Reads an allow-listed ERC-20 balanceOf(wallet) from the configured EVM RPC.
 * Contract identity and decimals are checked against the Paymegate chain registry.
 */
export async function getEvmErc20Balance(
  runtime: Record<string, unknown>,
  network: string,
  assetSymbol: string,
  tokenContractAddress: string,
  walletAddress: string,
) {
  if (!isEvmAddress(walletAddress) || !isEvmAddress(tokenContractAddress)) {
    throw new Error("SIDESHIFT_EVM_TOKEN_BALANCE_INPUT_INVALID");
  }
  const normalizedNetwork = normalizeEvmNetworkName(network);
  const chain = PAYMEGATE_EVM_CHAINS.find((item) => item.network === normalizedNetwork);
  const token = chain?.stablecoins.find((item) =>
    item.symbol === String(assetSymbol).trim().toUpperCase()
    && item.contract.toLowerCase() === tokenContractAddress.toLowerCase(),
  );
  if (!chain || !token) throw new Error("SIDESHIFT_EVM_TOKEN_BALANCE_ASSET_NOT_ALLOWLISTED");
  const resolved = await resolveRpc(runtime, normalizedNetwork);
  const data = `0x70a08231${walletAddress.slice(2).toLowerCase().padStart(64, "0")}`;
  const raw = parseHexQuantity(await rpc<string>(resolved.rpcUrl, "eth_call", [
    { to: token.contract, data }, "latest",
  ]));
  return formatUnits(raw, token.decimals);
}

export async function getEvmNativeBalance(
  runtime: Record<string, unknown>,
  network: string,
  walletAddress: string,
) {
  if (!isEvmAddress(walletAddress)) throw new Error("PAYMEGATE_EVM_PAYOUT_ADDRESS_INVALID");
  const resolved = await resolveRpc(runtime, network);
  const balance = parseHexQuantity(await rpc<string>(resolved.rpcUrl, "eth_getBalance", [walletAddress, "latest"]));
  return formatUnits(balance, 18);
}


/** Reconciles SideShift settlement, destination native balance and the EXCHANGE ledger event. */
export async function reconcileSideShiftGasTopupSettlement(
  database: D1Database,
  runtime: Record<string, unknown>,
  topupId: string,
  now = new Date(),
) {
  const db = createDrizzleDb(database);
  const [topup] = await db.select().from(sideShiftGasTopup)
    .where(eq(sideShiftGasTopup.topupId, topupId)).limit(1);
  if (!topup || !topup.shiftId || !topup.sourceTxHash) return { status: "NOT_READY" as const };
  if (topup.status === "COMPLETED") return { status: "COMPLETED" as const, ledgerEventId: topup.ledgerEventId };
  const initialStatus = topup.status;
  if (initialStatus === "SOURCE_CONFIRMED") {
    await transitionGasTopup(database, topupId, "SETTLING", {}, now);
  } else if (initialStatus !== "SETTLING" && initialStatus !== "RECONCILING") {
    return { status: topup.status as string };
  }

  const network = normalizeEvmNetworkName(topup.network);
  const chain = PAYMEGATE_EVM_CHAINS.find((item) => item.network === network);
  if (!chain?.nativeAsset || chain.nativeAsset.symbol !== topup.gasAssetSymbol) {
    throw new Error("GAS_TOPUP_SETTLEMENT_NETWORK_MISMATCH");
  }
  const shift = await getSideShiftShift(runtime, topup.shiftId);
  const shiftStatus = String(shift.status ?? "").toLowerCase();
  if (["refund", "refunding", "refunded", "failed", "expired"].includes(shiftStatus)) {
    await transitionGasTopup(database, topupId, "PAUSED_MANUAL_REVIEW", {
      failureCode: `SIDESHIFT_${shiftStatus.toUpperCase()}`,
      operatorNote: "SideShift did not settle the expected native gas asset. Inspect the order and refund transaction manually.",
    }, now);
    return { status: "PAUSED_MANUAL_REVIEW" as const };
  }
  if (shiftStatus !== "settled") return { status: "PENDING" as const };
  const expectedSourceAmount = decimalUnits(String(topup.depositAmount ?? ""), topup.sourceDecimals);
  const actualSourceAmount = decimalUnits(String(shift.depositAmount ?? ""), topup.sourceDecimals);
  const expectedGasAmount = decimalUnits(topup.expectedGasAmount, 18);
  const actualGasAmount = decimalUnits(String(shift.settleAmount ?? ""), 18);
  const configuredRefundAddress = getSideShiftConfig(runtime).refundAddress;
  if (shift.id !== topup.shiftId || shift.type !== "fixed" || shift.quoteId !== topup.quoteId
    || shift.depositCoin?.toUpperCase() !== topup.sourceAssetSymbol
    || normalizeEvmNetworkName(shift.depositNetwork) !== network
    || shift.depositAddress?.toLowerCase() !== topup.depositAddress?.toLowerCase()
    || expectedSourceAmount === null || actualSourceAmount !== expectedSourceAmount
    || shift.settleCoin?.toUpperCase() !== topup.gasAssetSymbol
    || normalizeEvmNetworkName(shift.settleNetwork) !== network
    || shift.settleAddress?.toLowerCase() !== topup.walletAddress.toLowerCase()
    || expectedGasAmount === null || actualGasAmount !== expectedGasAmount
    || shift.refundAddress?.toLowerCase() !== configuredRefundAddress.toLowerCase()
    || (shift.depositHash && shift.depositHash.toLowerCase() !== topup.sourceTxHash.toLowerCase())) {
    await transitionGasTopup(database, topupId, "PAUSED_MANUAL_REVIEW", {
      failureCode: "SIDESHIFT_SETTLEMENT_SHIFT_BINDING_MISMATCH",
      operatorNote: "Settled SideShift order no longer matches the persisted quote, source deposit, destination wallet or exact native gas amount.",
    }, now);
    return { status: "PAUSED_MANUAL_REVIEW" as const };
  }
  if (!shift.settleHash || !/^0x[0-9a-f]{64}$/i.test(shift.settleHash)) {
    await transitionGasTopup(database, topupId, "PAUSED_MANUAL_REVIEW", {
      failureCode: "SIDESHIFT_SETTLEMENT_HASH_MISSING",
      operatorNote: "SideShift reports settlement but did not provide a valid EVM settlement hash.",
    }, now);
    return { status: "PAUSED_MANUAL_REVIEW" as const };
  }

  const resolved = await resolveRpc(runtime, network);
  const settlementHash = shift.settleHash;
  const receipt = await rpc<RpcReceipt | null>(
    resolved.rpcUrl, "eth_getTransactionReceipt", [settlementHash],
  );
  if (!receipt) return { status: "PENDING" as const };
  const latestBlock = await rpc<string>(resolved.rpcUrl, "eth_blockNumber", []);
  if (!hasSufficientEvmConfirmations(
    String(receipt.blockNumber ?? ""), latestBlock, resolved.chain.minimumConfirmations,
  )) return { status: "PENDING" as const };
  const transaction = await rpc<RpcTransaction | null>(
    resolved.rpcUrl, "eth_getTransactionByHash", [settlementHash],
  );
  const expected = decimalUnits(topup.expectedGasAmount, 18);
  let observed: bigint | null = null;
  try { observed = parseHexQuantity(transaction?.value); } catch { observed = null; }
  const transactionMatches = Boolean(
    receipt.status === "0x1"
    && typeof transaction?.hash === "string" && transaction.hash.toLowerCase() === settlementHash.toLowerCase()
    && typeof transaction.to === "string" && transaction.to.toLowerCase() === topup.walletAddress.toLowerCase()
    && transaction.input === "0x"
    && expected !== null && observed !== null && observed === expected,
  );
  if (!transactionMatches) {
    await transitionGasTopup(database, topupId, "PAUSED_MANUAL_REVIEW", {
      settlementTxHash: settlementHash,
      failureCode: "GAS_TOPUP_SETTLEMENT_RECEIPT_MISMATCH",
      operatorNote: "SideShift settlement transaction does not match the expected native asset, exact amount and destination wallet.",
    }, now);
    return { status: "PAUSED_MANUAL_REVIEW" as const };
  }

  const before = decimalUnits(String(topup.destinationBalanceBefore ?? ""), 18);
  if (before === null || observed === null) throw new Error("GAS_TOPUP_DESTINATION_BALANCE_BEFORE_MISSING");
  const balanceAfterText = await getEvmNativeBalance(runtime, network, topup.walletAddress);
  const after = decimalUnits(balanceAfterText, 18);
  // Allow a tiny RPC rounding tolerance only. Other gas spending during the
  // conversion makes the balance delta ambiguous and requires operator review.
  const tolerance = 100_000n;
  if (after === null || after - before < observed - tolerance) {
    await transitionGasTopup(database, topupId, "PAUSED_MANUAL_REVIEW", {
      settlementTxHash: settlementHash,
      destinationBalanceAfter: balanceAfterText,
      observedGasAmount: formatUnits(observed, 18),
      failureCode: "GAS_TOPUP_DESTINATION_BALANCE_DELTA_MISMATCH",
      operatorNote: "Settlement transaction was found, but the destination wallet balance delta does not reconcile. Check concurrent gas spending and other deposits.",
    }, now);
    return { status: "PAUSED_MANUAL_REVIEW" as const };
  }

  const block = typeof receipt.blockNumber === "string"
    ? await rpc<{ timestamp?: unknown } | null>(
      resolved.rpcUrl, "eth_getBlockByNumber", [receipt.blockNumber, false],
    )
    : null;
  const eventDate = typeof block?.timestamp === "string" && /^0x[0-9a-f]+$/i.test(block.timestamp)
    ? new Date(Number(BigInt(block.timestamp)) * 1000)
    : now;
  if (initialStatus !== "RECONCILING") {
    await transitionGasTopup(database, topupId, "RECONCILING", {
      settlementTxHash: settlementHash,
      destinationBalanceAfter: balanceAfterText,
      observedGasAmount: formatUnits(observed, 18),
      operatorNote: "SideShift settlement receipt and destination native balance delta verified; posting the digital-asset exchange event.",
    }, now);
  }

  const externalRef = `SIDESHIFT-GAS-TOPUP-EXCHANGE:${topup.topupId}`;
  let [existingEvent] = await db.select({ eventId: acctDigitalAssetEvent.eventId })
    .from(acctDigitalAssetEvent)
    .where(eq(acctDigitalAssetEvent.externalRef, externalRef)).limit(1);
  if (!existingEvent) {
    const nativeUsd = await historicalNativeUsdPrice(chain.nativeAsset.marketPair, eventDate);
    if (!nativeUsd) throw new Error("GAS_TOPUP_SETTLEMENT_HISTORICAL_PRICE_UNAVAILABLE");
    const fx = await resolveTransactionFxRate(database, "USD", eventDate.getTime());
    const outputValueMyr = Math.round(Number(formatUnits(observed, 18)) * nativeUsd * fx.rate * 100) / 100;
    if (!Number.isFinite(outputValueMyr) || outputValueMyr <= 0) {
      throw new Error("GAS_TOPUP_SETTLEMENT_VALUE_INVALID");
    }
    await createDigitalAssetEvent(database, {
      eventDate,
      eventType: "EXCHANGE",
      sourceAccountId: topup.sourceAccountId,
      destinationAccountId: topup.gasAccountId,
      quantity: String(topup.sourceAmount),
      outputQuantity: formatUnits(observed, 18),
      outputValueMyr,
      externalRef,
      txHash: settlementHash,
      counterpartyAddress: shift.depositAddress,
      exchangeRateSource: `${chain.nativeAsset.symbol}/USDT Binance historical price ${nativeUsd} × BNM monthly USD/MYR ${fx.rate} (${fx.yearMonth}, ${fx.source})`,
      evidenceRef: topup.shiftId,
      notes: `SideShift fixed conversion of ${topup.sourceAmount} ${topup.sourceAssetSymbol} on ${network} into ${formatUnits(observed, 18)} ${chain.nativeAsset.symbol}; source and settlement chain receipts reconciled.`,
      createdBy: "SIDESHIFT_GAS_TOPUP",
    });
    [existingEvent] = await db.select({ eventId: acctDigitalAssetEvent.eventId })
      .from(acctDigitalAssetEvent)
      .where(eq(acctDigitalAssetEvent.externalRef, externalRef)).limit(1);
  }
  if (!existingEvent?.eventId) throw new Error("GAS_TOPUP_EXCHANGE_LEDGER_EVENT_MISSING");

  await transitionGasTopup(database, topupId, "COMPLETED", {
    settlementTxHash: settlementHash,
    destinationBalanceAfter: balanceAfterText,
    observedGasAmount: formatUnits(observed, 18),
    ledgerEventId: existingEvent.eventId,
    operatorNote: "Source receipt, SideShift settlement receipt, destination balance delta, actual gas fee and digital-asset exchange ledger event reconciled.",
  }, now);
  await releaseSideShiftSourceAccountLocks(database, "GAS_TOPUP", topupId);
  return {
    status: "COMPLETED" as const,
    topupId,
    settlementTxHash: settlementHash,
    observedGasAmount: formatUnits(observed, 18),
    ledgerEventId: existingEvent.eventId,
  };
}
