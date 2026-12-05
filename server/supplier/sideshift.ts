type SideShiftRuntime = Record<string, unknown>;
import { PAYMEGATE_EVM_CHAINS } from "@/server/payment/paymegate-settlement";

export type SideShiftQuote = {
  id: string;
  depositCoin?: string;
  depositNetwork?: string;
  depositAmount: string;
  settleCoin?: string;
  settleNetwork?: string;
  settleAmount: string;
  rate: string;
  expiresAt: string;
  affiliateId?: string;
};

export type SideShiftShift = {
  id: string;
  type?: string;
  externalId?: string;
  status: string;
  depositCoin: string;
  depositNetwork: string;
  depositAddress: string;
  depositAmount: string;
  settleCoin: string;
  settleNetwork: string;
  settleAddress: string;
  refundAddress?: string;
  settleAmount?: string;
  quoteId: string;
  expiresAt: string;
  rate: string;
  depositHash?: string;
  settleHash?: string;
  updatedAt?: string;
  issue?: string;
};

type SideShiftTokenDetails = { contractAddress: string; decimals: number };
type SideShiftCoin = {
  coin: string;
  networks: string[];
  tokenDetails?: Record<string, SideShiftTokenDetails>;
  depositVariableOnly?: string[] | boolean;
  settleVariableOnly?: string[] | boolean;
  depositOffline?: string[] | boolean;
  settleOffline?: string[] | boolean;
};

type SideShiftConfig = {
  accountSecret?: string;
  publicKey?: string;
  privateKey?: string;
  affiliateId: string;
  refundAddress: string;
};

export type SideShiftDepositSource = {
  /** Ledger account used to fund the selected route (present for automatic account selection). */
  accountId?: string;
  assetSymbol: string;
  network: string;
  tokenContractAddress?: string | null;
  /** Exact spendable quantity from the digital-asset ledger. */
  maxDepositAmount?: string;
  /** Canonical decimals from the internal chain/token allowlist. */
  expectedDecimals?: number;
};

export type SideShiftRoute = {
  depositCoin: string;
  depositNetwork: string;
  depositAssetSymbol: string;
  depositTokenContractAddress: string | null;
  depositDecimals: number;
  settleCoin: "USDT";
  settleNetwork: "tron";
};

const API_BASE = "https://sideshift.ai";
const HEX_32 = /^[0-9a-f]{64}$/i;
const EVM_ADDRESS = /^0x[0-9a-f]{40}$/i;
const TRON_ADDRESS = /^T[1-9A-HJ-NP-Za-km-z]{25,36}$/;
const PKCS8_ED25519_PREFIX = "302e020100300506032b657004220420";
const NETWORK_ALIASES: Record<string, string> = {
  ETHEREUM: "ethereum",
  BASE: "base",
  ARBITRUM: "arbitrum",
  OPTIMISM: "optimism",
  POLYGON: "polygon",
  BSC: "bsc",
  AVALANCHE: "avax",
};
const NATIVE_ASSET_BY_NETWORK: Record<string, string> = {
  ethereum: "ETH",
  base: "ETH",
  arbitrum: "ETH",
  optimism: "ETH",
  polygon: "POL",
  bsc: "BNB",
  avax: "AVAX",
};

function readString(runtime: SideShiftRuntime, key: string) {
  const value = runtime[key];
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

export function getSideShiftConfig(runtime: SideShiftRuntime): SideShiftConfig {
  const config: SideShiftConfig = {
    accountSecret: readString(runtime, "SIDESHIFT_ACCOUNT_SECRET") || undefined,
    publicKey: readString(runtime, "SIDESHIFT_PUBLIC_KEY") || undefined,
    privateKey: readString(runtime, "SIDESHIFT_PRIVATE_KEY") || undefined,
    affiliateId: readString(runtime, "SIDESHIFT_AFFILIATE_ID"),
    refundAddress: readString(runtime, "SIDESHIFT_REFUND_ADDRESS") || readString(runtime, "PAYMEGATE_EVM_PAYOUT_ADDRESS"),
  };
  const signedConfigured = Boolean(config.publicKey && config.privateKey);
  const legacyConfigured = Boolean(config.accountSecret);
  if (!config.affiliateId || !config.refundAddress || (!signedConfigured && !legacyConfigured)) {
    throw new Error("SIDESHIFT_CONFIGURATION_INCOMPLETE");
  }
  if (!EVM_ADDRESS.test(config.refundAddress)) throw new Error("SIDESHIFT_REFUND_ADDRESS_INVALID");
  if (signedConfigured && (!HEX_32.test(config.publicKey!) || !HEX_32.test(config.privateKey!))) {
    throw new Error("SIDESHIFT_ED25519_KEY_INVALID");
  }
  return config;
}

function hexToBytes(value: string) {
  const normalized = value.startsWith("0x") ? value.slice(2) : value;
  if (!/^(?:[0-9a-f]{2})+$/i.test(normalized)) throw new Error("SIDESHIFT_HEX_INVALID");
  const bytes = new Uint8Array(normalized.length / 2);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = Number.parseInt(normalized.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function bytesToHex(bytes: Uint8Array) {
  return [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
}

async function createSignature(timestamp: string, method: string, path: string, body: string, privateKeyHex: string) {
  const seed = hexToBytes(privateKeyHex);
  if (seed.length !== 32) throw new Error("SIDESHIFT_ED25519_KEY_INVALID");
  const prefix = hexToBytes(PKCS8_ED25519_PREFIX);
  const encoded = new Uint8Array(prefix.length + seed.length);
  encoded.set(prefix, 0);
  encoded.set(seed, prefix.length);
  const key = await crypto.subtle.importKey(
    "pkcs8",
    encoded.buffer,
    { name: "Ed25519" } as Algorithm,
    false,
    ["sign"],
  );
  const message = new TextEncoder().encode(timestamp + method.toUpperCase() + path + body);
  const signature = await crypto.subtle.sign({ name: "Ed25519" } as Algorithm, key, message);
  return bytesToHex(new Uint8Array(signature));
}

function assertUserIp(value: string) {
  const ip = value.trim();
  if (!ip || ip.length > 64 || /[^0-9a-f:.]/i.test(ip)) throw new Error("SIDESHIFT_USER_IP_REQUIRED");
  return ip;
}

async function request<T>(
  runtime: SideShiftRuntime,
  method: "GET" | "POST",
  path: string,
  input?: unknown,
  options: { userIp?: string; authenticated?: boolean } = {},
): Promise<T> {
  const config = getSideShiftConfig(runtime);
  const body = input === undefined ? "" : JSON.stringify(input);
  const headers = new Headers({ accept: "application/json" });
  if (body) headers.set("content-type", "application/json");
  if (options.userIp) headers.set("x-user-ip", assertUserIp(options.userIp));
  if (options.authenticated !== false) {
    if (config.publicKey && config.privateKey) {
      const timestamp = Date.now().toString();
      headers.set("x-sideshift-key", config.publicKey);
      headers.set("x-sideshift-timestamp", timestamp);
      headers.set("x-sideshift-signature", await createSignature(timestamp, method, path, body, config.privateKey));
    } else if (config.accountSecret) {
      headers.set("x-sideshift-secret", config.accountSecret);
    }
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  let response: Response;
  let text: string;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      ...(body ? { body } : {}),
      // Never forward SideShift signatures or account secrets to redirect targets.
      redirect: "manual",
      signal: controller.signal,
    });
    if (response.status >= 300 && response.status < 400) throw new Error("SIDESHIFT_REDIRECT_REJECTED");
    text = await response.text();
  } finally {
    clearTimeout(timeout);
  }
  let payload: unknown = null;
  try { payload = text ? JSON.parse(text) : null; } catch { /* handled below */ }
  if (!response.ok) {
    const record = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
    const error = record.error && typeof record.error === "object" ? record.error as Record<string, unknown> : record;
    const code = typeof error.code === "string" ? error.code : `HTTP_${response.status}`;
    const message = typeof error.message === "string" ? error.message : "SideShift API request failed";
    throw new Error(`SIDESHIFT_${code}:${message.slice(0, 240)}`);
  }
  if (!payload || typeof payload !== "object") throw new Error("SIDESHIFT_RESPONSE_INVALID");
  return payload as T;
}

function containsNetwork(value: string[] | boolean | undefined, network: string) {
  return value === true || (Array.isArray(value) && value.some((item) => item.toLowerCase() === network));
}

function networkOffline(value: string[] | boolean | undefined, network: string) {
  return value === true || containsNetwork(value, network);
}

function parseDecimalUnits(value: string, decimals: number): bigint | null {
  const match = /^(\d{1,24})(?:\.(\d+))?$/.exec(String(value ?? "").trim());
  if (!match) return null;
  const fraction = match[2] ?? "";
  if (fraction.length > decimals && /[1-9]/.test(fraction.slice(decimals))) return null;
  return BigInt(match[1]!) * (10n ** BigInt(decimals))
    + BigInt(fraction.slice(0, decimals).padEnd(decimals, "0") || "0");
}


export type SideShiftReloadBinding = {
  reloadId: string;
  shiftId: string;
  quoteId: string;
  depositAddress: string;
  depositAmount: string;
  depositCoin: string;
  depositNetwork: string;
  depositAssetDecimals: number | null;
  settleAddress: string;
  refundAddress: string;
  settleAmount: string;
  expiresAt: Date | null;
};

/** Verifies that a live SideShift shift is still the exact fixed shift persisted for this reload. */
export function matchesSideShiftReloadBinding(
  shift: SideShiftShift,
  expected: SideShiftReloadBinding,
  now = new Date(),
) {
  const liveExpiry = Date.parse(shift.expiresAt);
  const expectedExpiry = expected.expiresAt?.getTime() ?? Number.NaN;
  const depositDecimals = expected.depositAssetDecimals;
  const expectedDeposit = depositDecimals === null
    ? null
    : parseDecimalUnits(expected.depositAmount, depositDecimals);
  const actualDeposit = depositDecimals === null
    ? null
    : parseDecimalUnits(shift.depositAmount, depositDecimals);
  const expectedSettle = parseDecimalUnits(expected.settleAmount, 6);
  const actualSettle = parseDecimalUnits(String(shift.settleAmount ?? ""), 6);
  // SideShift's GET schema omits settleAmount for some waiting fixed shifts.
  // The amount was validated and persisted from the create response; if GET
  // does include it, it must still match exactly.
  const settleAmountConsistent = shift.settleAmount === undefined
    ? true
    : actualSettle === expectedSettle;

  return Boolean(
    shift.id === expected.shiftId
    && shift.type === "fixed"
    && shift.quoteId === expected.quoteId
    && shift.externalId === expected.reloadId
    && shift.status === "waiting"
    && EVM_ADDRESS.test(shift.depositAddress)
    && shift.depositAddress.toLowerCase() === expected.depositAddress.toLowerCase()
    && shift.depositCoin?.toUpperCase() === expected.depositCoin.toUpperCase()
    && shift.depositNetwork?.toLowerCase() === expected.depositNetwork.toLowerCase()
    && shift.settleCoin?.toUpperCase() === "USDT"
    && shift.settleNetwork?.toLowerCase() === "tron"
    && shift.settleAddress === expected.settleAddress
    && shift.refundAddress?.toLowerCase() === expected.refundAddress.toLowerCase()
    && expectedDeposit !== null
    && expectedDeposit > 0n
    && actualDeposit === expectedDeposit
    && expectedSettle !== null
    && expectedSettle > 0n
    && settleAmountConsistent
    && Number.isFinite(liveExpiry)
    && Number.isFinite(expectedExpiry)
    && liveExpiry === expectedExpiry
    && liveExpiry > now.getTime() + 30_000
  );
}

function normalizeSideShiftSource(source: SideShiftDepositSource): { network: string; asset: string; contract: string | null } {
  const asset = source.assetSymbol.trim().toUpperCase();
  const configuredNetwork = source.network.trim().toUpperCase();
  const network = NETWORK_ALIASES[configuredNetwork] ?? configuredNetwork.toLowerCase();
  if (!/^[a-z0-9_-]{2,24}$/.test(network)) throw new Error("SIDESHIFT_SOURCE_NETWORK_INVALID");
  if (!/^[A-Z0-9]{2,12}$/.test(asset)) throw new Error("SIDESHIFT_SOURCE_ASSET_INVALID");
  const contract = source.tokenContractAddress?.trim().toLowerCase() || null;
  if (contract && !EVM_ADDRESS.test(contract)) throw new Error("SIDESHIFT_SOURCE_TOKEN_CONTRACT_INVALID");
  const nativeAsset = NATIVE_ASSET_BY_NETWORK[network];
  if (contract && nativeAsset === asset) throw new Error("SIDESHIFT_NATIVE_ASSET_MUST_NOT_HAVE_CONTRACT");
  if (!contract && nativeAsset !== asset) throw new Error("SIDESHIFT_SOURCE_TOKEN_CONTRACT_REQUIRED");
  return { network, asset, contract };
}

export async function checkSideShiftPermissions(runtime: SideShiftRuntime, userIp: string) {
  const result = await request<{ createShift?: boolean }>(runtime, "GET", "/api/v2/permissions", undefined, {
    userIp,
    authenticated: false,
  });
  return { createShift: result.createShift === true };
}

export async function listSideShiftCoins(runtime: SideShiftRuntime, userIp: string) {
  return request<SideShiftCoin[]>(runtime, "GET", "/api/v2/coins", undefined, {
    userIp,
    authenticated: false,
  });
}

export function resolveSideShiftDepositRoute(
  coins: SideShiftCoin[],
  source: SideShiftDepositSource,
): SideShiftRoute {
  const normalized = normalizeSideShiftSource(source);
  const depositCoin = coins.find((coin) => coin.coin.toUpperCase() === normalized.asset);
  const settleCoin = coins.find((coin) => coin.coin.toUpperCase() === "USDT");
  if (!depositCoin || !depositCoin.networks.some((network) => network.toLowerCase() === normalized.network)) {
    throw new Error("SIDESHIFT_SOURCE_ASSET_NETWORK_UNAVAILABLE");
  }
  if (!settleCoin || !settleCoin.networks.some((network) => network.toLowerCase() === "tron")) {
    throw new Error("SIDESHIFT_USDT_TRON_SETTLE_UNAVAILABLE");
  }
  if (
    containsNetwork(depositCoin.depositVariableOnly, normalized.network)
    || containsNetwork(settleCoin.settleVariableOnly, "tron")
    || networkOffline(depositCoin.depositOffline, normalized.network)
    || networkOffline(settleCoin.settleOffline, "tron")
  ) {
    // MooGold's reload order requires an exact USDT amount. Variable shifts
    // cannot guarantee that amount and must never be substituted silently.
    throw new Error("SIDESHIFT_FIXED_ROUTE_UNAVAILABLE");
  }

  let depositCoinParameter = normalized.asset;
  let depositDecimals = 18;
  let tokenContractAddress: string | null = null;
  if (normalized.contract) {
    const token = depositCoin.tokenDetails?.[normalized.network];
    if (!token || !EVM_ADDRESS.test(token.contractAddress) || token.contractAddress.toLowerCase() !== normalized.contract) {
      throw new Error("SIDESHIFT_SOURCE_TOKEN_CONTRACT_UNSUPPORTED");
    }
    if (!Number.isInteger(token.decimals) || token.decimals < 0 || token.decimals > 36) {
      throw new Error("SIDESHIFT_SOURCE_TOKEN_DECIMALS_INVALID");
    }
    depositCoinParameter = token.contractAddress;
    tokenContractAddress = token.contractAddress.toLowerCase();
    depositDecimals = token.decimals;
  }

  return {
    depositCoin: depositCoinParameter,
    depositNetwork: normalized.network,
    depositAssetSymbol: normalized.asset,
    depositTokenContractAddress: tokenContractAddress,
    depositDecimals,
    settleCoin: "USDT",
    settleNetwork: "tron",
  };
}

async function sourceAssetUsdPrice(
  source: SideShiftDepositSource,
  cache: Map<string, Promise<number>>,
) {
  const asset = source.assetSymbol.trim().toUpperCase();
  if (["USDC", "USDT", "PYUSD"].includes(asset)) return 1;
  const network = source.network.trim().toUpperCase();
  const normalizedNetwork = network === "AVAX" ? "AVALANCHE" : network;
  const chain = PAYMEGATE_EVM_CHAINS.find((item) => item.network === normalizedNetwork);
  if (!chain?.nativeAsset || chain.nativeAsset.symbol !== asset || source.tokenContractAddress) {
    throw new Error("SIDESHIFT_SOURCE_ASSET_PRICE_UNAVAILABLE");
  }
  const pair = chain.nativeAsset.marketPair;
  let pricePromise = cache.get(pair);
  if (!pricePromise) {
    pricePromise = (async () => {
      const url = new URL("https://data-api.binance.vision/api/v3/ticker/price");
      url.searchParams.set("symbol", pair);
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8_000);
      try {
        const response = await fetch(url, {
          headers: { accept: "application/json" },
          redirect: "follow",
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("SIDESHIFT_SOURCE_ASSET_PRICE_UNAVAILABLE");
        const result = await response.json() as { price?: unknown };
        const price = Number(result.price);
        if (!Number.isFinite(price) || price <= 0) throw new Error("SIDESHIFT_SOURCE_ASSET_PRICE_UNAVAILABLE");
        return price;
      } finally {
        clearTimeout(timeout);
      }
    })();
    cache.set(pair, pricePromise);
  }
  return pricePromise;
}

export async function createSideShiftFixedReload(
  runtime: SideShiftRuntime,
  input: {
    settleAmount: string;
    settleAddress: string;
    userIp: string;
    externalId: string;
    source?: SideShiftDepositSource;
    /** When provided, quote all funded candidates and choose the lowest exact fixed-quote input. */
    sourceCandidates?: SideShiftDepositSource[];
  },
) {
  const config = getSideShiftConfig(runtime);
  if (!TRON_ADDRESS.test(input.settleAddress)) throw new Error("SIDESHIFT_TRON_SETTLE_ADDRESS_INVALID");
  if (!/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(input.settleAmount) || Number(input.settleAmount) <= 0) {
    throw new Error("SIDESHIFT_SETTLE_AMOUNT_INVALID");
  }
  const permission = await checkSideShiftPermissions(runtime, input.userIp);
  if (!permission.createShift) throw new Error("SIDESHIFT_USER_NOT_ALLOWED");

  const defaultSource = {
    assetSymbol: "USDC",
    network: "BASE",
    tokenContractAddress: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
  };
  const candidates = input.sourceCandidates?.length
    ? input.sourceCandidates
    : [input.source ?? defaultSource];
  // The supported payout scanner recognizes up to 14 stablecoins plus one native asset on each of seven EVM chains.
  if (candidates.length > 21) throw new Error("SIDESHIFT_SOURCE_CANDIDATE_LIMIT_EXCEEDED");
  const coins = await listSideShiftCoins(runtime, input.userIp);
  const nativePriceCache = new Map<string, Promise<number>>();

  const quoted = await Promise.allSettled(candidates.map(async (candidate) => {
    const route = resolveSideShiftDepositRoute(coins, candidate);
    const quote = await request<SideShiftQuote>(runtime, "POST", "/api/v2/quotes", {
      depositCoin: route.depositCoin,
      depositNetwork: route.depositNetwork,
      settleCoin: route.settleCoin,
      settleNetwork: route.settleNetwork,
      settleAmount: input.settleAmount,
      affiliateId: config.affiliateId,
    }, { userIp: input.userIp });
    const depositAmount = Number(quote.depositAmount);
    const expiresAt = new Date(quote.expiresAt);
    const quoteDepositUnits = parseDecimalUnits(quote.depositAmount, route.depositDecimals);
    const quoteSettleUnits = parseDecimalUnits(quote.settleAmount, 6);
    const requestedSettleUnits = parseDecimalUnits(input.settleAmount, 6);
    if (
      !quote.id
      || !Number.isFinite(depositAmount) || depositAmount <= 0
      || quoteDepositUnits === null || quoteDepositUnits <= 0n
      || quoteSettleUnits === null || quoteSettleUnits <= 0n
      || requestedSettleUnits === null || quoteSettleUnits !== requestedSettleUnits
      || !Number.isFinite(expiresAt.getTime())
      || expiresAt.getTime() <= Date.now() + 30_000
      || (quote.depositNetwork && quote.depositNetwork.toLowerCase() !== route.depositNetwork)
      || (quote.settleNetwork && quote.settleNetwork.toLowerCase() !== route.settleNetwork)
    ) {
      throw new Error("SIDESHIFT_QUOTE_INVALID");
    }
    if (candidate.maxDepositAmount !== undefined) {
      const available = parseDecimalUnits(candidate.maxDepositAmount, route.depositDecimals);
      const required = parseDecimalUnits(quote.depositAmount, route.depositDecimals);
      if (available === null || required === null || required > available) {
        throw new Error("SIDESHIFT_SOURCE_ASSET_BALANCE_INSUFFICIENT");
      }
    }
    const unitPriceUsd = await sourceAssetUsdPrice(candidate, nativePriceCache);
    const estimatedSourceCostUsd = depositAmount * unitPriceUsd;
    if (!Number.isFinite(estimatedSourceCostUsd) || estimatedSourceCostUsd <= 0) {
      throw new Error("SIDESHIFT_SOURCE_ASSET_COST_INVALID");
    }
    return { source: candidate, route, quote, depositAmount, estimatedSourceCostUsd };
  }));

  const viable = quoted
    .filter((result): result is PromiseFulfilledResult<{
      source: SideShiftDepositSource;
      route: SideShiftRoute;
      quote: SideShiftQuote;
      depositAmount: number;
      estimatedSourceCostUsd: number;
    }> => result.status === "fulfilled")
    .map((result) => result.value)
    // Compare estimated USD value, not raw token quantities (e.g. 0.2 BNB is not cheaper than 100 USDC).
    .sort((a, b) => a.estimatedSourceCostUsd - b.estimatedSourceCostUsd
      || a.route.depositNetwork.localeCompare(b.route.depositNetwork)
      || a.route.depositAssetSymbol.localeCompare(b.route.depositAssetSymbol));

  if (!viable.length) {
    const firstFailure = quoted.find((result): result is PromiseRejectedResult => result.status === "rejected");
    const reason = firstFailure?.reason instanceof Error ? firstFailure.reason.message : "";
    throw new Error(reason || "SIDESHIFT_NO_FUNDED_FIXED_ROUTE");
  }

  // Fixed quotes include SideShift's trading/network fees. Compare each quoted source amount
  // at its estimated USD unit price so different assets are compared on an equivalent basis.
  const { source, route, quote } = viable[0]!;
  const depositAmount = Number(quote.depositAmount);

  const shift = await request<SideShiftShift>(runtime, "POST", "/api/v2/shifts/fixed", {
    settleAddress: input.settleAddress,
    refundAddress: config.refundAddress,
    affiliateId: config.affiliateId,
    quoteId: quote.id,
    externalId: input.externalId,
  }, { userIp: input.userIp });

  const shiftExpiresAt = new Date(shift.expiresAt);
  const shiftDepositUnits = parseDecimalUnits(shift.depositAmount, route.depositDecimals);
  const shiftSettleUnits = parseDecimalUnits(String(shift.settleAmount ?? ""), 6);
  const quoteDepositUnits = parseDecimalUnits(quote.depositAmount, route.depositDecimals);
  const quoteSettleUnits = parseDecimalUnits(quote.settleAmount, 6);
  if (
    !shift.id
    || shift.type !== "fixed"
    || shift.quoteId !== quote.id
    || shift.externalId !== input.externalId
    || !EVM_ADDRESS.test(shift.depositAddress)
    || shift.depositCoin?.toUpperCase() !== route.depositAssetSymbol
    || shift.depositNetwork?.toLowerCase() !== route.depositNetwork
    || shift.settleCoin?.toUpperCase() !== "USDT"
    || shift.settleNetwork?.toLowerCase() !== "tron"
    || shift.settleAddress !== input.settleAddress
    || shift.refundAddress?.toLowerCase() !== config.refundAddress.toLowerCase()
    || shiftDepositUnits === null || shiftDepositUnits !== quoteDepositUnits
    || shiftSettleUnits === null || shiftSettleUnits !== quoteSettleUnits
    || quoteSettleUnits !== parseDecimalUnits(input.settleAmount, 6)
    || !Number.isFinite(shiftExpiresAt.getTime())
    || shiftExpiresAt.getTime() <= Date.now() + 30_000
  ) {
    throw new Error("SIDESHIFT_SHIFT_RESPONSE_MISMATCH");
  }
  return { quote, shift, route, sourceAccountId: source.accountId ?? null };
}

export async function getSideShiftShift(runtime: SideShiftRuntime, shiftId: string) {
  if (!/^[a-zA-Z0-9-]{8,80}$/.test(shiftId)) throw new Error("SIDESHIFT_SHIFT_ID_INVALID");
  return request<SideShiftShift>(runtime, "GET", `/api/v2/shifts/${encodeURIComponent(shiftId)}`);
}

export function isSideShiftConfigured(runtime: SideShiftRuntime) {
  try { getSideShiftConfig(runtime); return true; } catch { return false; }
}


export type SideShiftGasRoute = {
  sourceAssetSymbol: string;
  sourceNetwork: string;
  sourceTokenContractAddress: string;
  sourceDecimals: number;
  gasAssetSymbol: string;
  gasNetwork: string;
  gasDecimals: 18;
};

/**
 * Creates a fixed SideShift conversion from an allowlisted ERC-20 stablecoin
 * into the native gas asset on the SAME EVM network and wallet.
 *
 * This function only creates and validates the quote/shift. It never signs or
 * broadcasts a deposit; callers must persist the binding before authorizing
 * the Turnkey transfer.
 */
export async function createSideShiftFixedGasTopup(
  runtime: SideShiftRuntime,
  input: {
    source: SideShiftDepositSource;
    gasNetwork: string;
    gasAssetSymbol: string;
    gasAmount: string;
    walletAddress: string;
    userIp: string;
    externalId: string;
  },
) {
  const config = getSideShiftConfig(runtime);
  if (!EVM_ADDRESS.test(input.walletAddress)) throw new Error("SIDESHIFT_GAS_WALLET_ADDRESS_INVALID");
  if (!/^[A-Za-z0-9_-]{3,80}$/.test(input.externalId)) throw new Error("SIDESHIFT_GAS_EXTERNAL_ID_INVALID");

  const normalizedSource = normalizeSideShiftSource(input.source);
  const gasNetwork = NETWORK_ALIASES[input.gasNetwork.trim().toUpperCase()] ?? input.gasNetwork.trim().toLowerCase();
  const expectedGasAsset = NATIVE_ASSET_BY_NETWORK[gasNetwork];
  if (!expectedGasAsset || expectedGasAsset !== input.gasAssetSymbol.trim().toUpperCase()) {
    throw new Error("SIDESHIFT_GAS_NATIVE_ASSET_NETWORK_MISMATCH");
  }
  if (normalizedSource.network !== gasNetwork) {
    throw new Error("SIDESHIFT_GAS_SOURCE_MUST_USE_SAME_NETWORK");
  }
  if (!normalizedSource.contract || !["USDC", "USDT", "PYUSD"].includes(normalizedSource.asset)) {
    throw new Error("SIDESHIFT_GAS_SOURCE_MUST_BE_ALLOWLISTED_STABLECOIN");
  }
  if (!/^(?:0|[1-9]\\d{0,17})(?:\\.\\d{1,18})?$/.test(input.gasAmount) || Number(input.gasAmount) <= 0) {
    throw new Error("SIDESHIFT_GAS_SETTLE_AMOUNT_INVALID");
  }

  const permission = await checkSideShiftPermissions(runtime, input.userIp);
  if (!permission.createShift) throw new Error("SIDESHIFT_USER_NOT_ALLOWED");
  const coins = await listSideShiftCoins(runtime, input.userIp);
  const sourceCoin = coins.find((coin) => coin.coin.toUpperCase() === normalizedSource.asset);
  const gasCoin = coins.find((coin) => coin.coin.toUpperCase() === expectedGasAsset);
  if (!sourceCoin || !sourceCoin.networks.some((network) => network.toLowerCase() === gasNetwork)) {
    throw new Error("SIDESHIFT_GAS_SOURCE_ASSET_NETWORK_UNAVAILABLE");
  }
  if (!gasCoin || !gasCoin.networks.some((network) => network.toLowerCase() === gasNetwork)) {
    throw new Error("SIDESHIFT_GAS_SETTLE_ASSET_NETWORK_UNAVAILABLE");
  }
  if (
    containsNetwork(sourceCoin.depositVariableOnly, gasNetwork)
    || containsNetwork(gasCoin.settleVariableOnly, gasNetwork)
    || networkOffline(sourceCoin.depositOffline, gasNetwork)
    || networkOffline(gasCoin.settleOffline, gasNetwork)
  ) {
    throw new Error("SIDESHIFT_GAS_FIXED_ROUTE_UNAVAILABLE");
  }
  const token = sourceCoin.tokenDetails?.[gasNetwork];
  if (!token || !EVM_ADDRESS.test(token.contractAddress)
    || token.contractAddress.toLowerCase() !== normalizedSource.contract
    || (input.source.expectedDecimals !== undefined && token.decimals !== input.source.expectedDecimals)
    || !Number.isInteger(token.decimals) || token.decimals < 0 || token.decimals > 36) {
    throw new Error("SIDESHIFT_GAS_SOURCE_TOKEN_CONTRACT_UNSUPPORTED");
  }

  const route: SideShiftGasRoute = {
    sourceAssetSymbol: normalizedSource.asset,
    sourceNetwork: gasNetwork,
    sourceTokenContractAddress: token.contractAddress.toLowerCase(),
    sourceDecimals: token.decimals,
    gasAssetSymbol: expectedGasAsset,
    gasNetwork,
    gasDecimals: 18,
  };
  const quote = await request<SideShiftQuote>(runtime, "POST", "/api/v2/quotes", {
    depositCoin: token.contractAddress,
    depositNetwork: gasNetwork,
    settleCoin: expectedGasAsset,
    settleNetwork: gasNetwork,
    settleAmount: input.gasAmount,
    affiliateId: config.affiliateId,
  }, { userIp: input.userIp });

  const quoteDepositUnits = parseDecimalUnits(quote.depositAmount, route.sourceDecimals);
  const quoteGasUnits = parseDecimalUnits(quote.settleAmount, route.gasDecimals);
  const requestedGasUnits = parseDecimalUnits(input.gasAmount, route.gasDecimals);
  const expiresAt = new Date(quote.expiresAt);
  if (!quote.id || quote.depositCoin?.toUpperCase() !== normalizedSource.asset
    || quote.settleCoin?.toUpperCase() !== expectedGasAsset
    || quote.depositNetwork?.toLowerCase() !== gasNetwork
    || quote.settleNetwork?.toLowerCase() !== gasNetwork
    || quote.affiliateId !== config.affiliateId
    || quoteDepositUnits === null || quoteDepositUnits <= 0n
    || quoteGasUnits === null || quoteGasUnits <= 0n || quoteGasUnits !== requestedGasUnits
    || !Number.isFinite(expiresAt.getTime()) || expiresAt.getTime() <= Date.now() + 30_000) {
    throw new Error("SIDESHIFT_GAS_QUOTE_INVALID");
  }
  if (input.source.maxDepositAmount !== undefined) {
    const available = parseDecimalUnits(input.source.maxDepositAmount, route.sourceDecimals);
    if (available === null || quoteDepositUnits > available) {
      throw new Error("SIDESHIFT_GAS_SOURCE_BALANCE_INSUFFICIENT");
    }
  }

  const shift = await request<SideShiftShift>(runtime, "POST", "/api/v2/shifts/fixed", {
    settleAddress: input.walletAddress,
    refundAddress: config.refundAddress,
    affiliateId: config.affiliateId,
    quoteId: quote.id,
  }, { userIp: input.userIp });

  const shiftExpiry = new Date(shift.expiresAt);
  const shiftDepositUnits = parseDecimalUnits(shift.depositAmount, route.sourceDecimals);
  const shiftGasUnits = parseDecimalUnits(String(shift.settleAmount ?? ""), route.gasDecimals);
  if (!shift.id || shift.type !== "fixed" || shift.status !== "waiting"
    || shift.quoteId !== quote.id
    || !EVM_ADDRESS.test(shift.depositAddress)
    || shift.depositCoin?.toUpperCase() !== route.sourceAssetSymbol
    || shift.depositNetwork?.toLowerCase() !== gasNetwork
    || shift.settleCoin?.toUpperCase() !== expectedGasAsset
    || shift.settleNetwork?.toLowerCase() !== gasNetwork
    || shift.settleAddress?.toLowerCase() !== input.walletAddress.toLowerCase()
    || shift.refundAddress?.toLowerCase() !== config.refundAddress.toLowerCase()
    || shiftDepositUnits === null || shiftDepositUnits !== quoteDepositUnits
    || shiftGasUnits === null || shiftGasUnits !== quoteGasUnits
    || !Number.isFinite(shiftExpiry.getTime()) || shiftExpiry.getTime() <= Date.now() + 30_000) {
    throw new Error("SIDESHIFT_GAS_SHIFT_RESPONSE_MISMATCH");
  }
  return { quote, shift, route, sourceAccountId: input.source.accountId ?? null };
}
