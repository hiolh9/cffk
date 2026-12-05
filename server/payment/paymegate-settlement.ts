import { and, asc, desc, eq, gte } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { order, paymentAttempt } from "@/database/drizzle/schema";
import { acctAccount } from "@/database/drizzle/schema-settlement";
import { acctDigitalAssetEvent } from "@/database/drizzle/schema-digital-assets";
import { createDigitalAssetAccount, createDigitalAssetEvent } from "@/server/accounting/digital-assets";
import { ensureGatewayClearingAccount } from "@/server/accounting/accounts";
import { resolveTransactionFxRate } from "@/server/accounting/fx";
import { getEnabledPaymentProvider } from "./config";
import { getProviderDefinition } from "./registry";

export function calculatePaymegateSettlementFeeMyr(orderAmountMinor: string | number, orderFxRate: number, payoutValueMyr: number) {
  const amount = Number(orderAmountMinor) / 100;
  if (!Number.isFinite(amount) || amount <= 0 || !Number.isFinite(orderFxRate) || orderFxRate <= 0 || !Number.isFinite(payoutValueMyr) || payoutValueMyr < 0) throw new Error("PAYMEGATE_SETTLEMENT_VALUE_INVALID");
  return Math.round((amount * orderFxRate - payoutValueMyr) * 100) / 100;
}

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const BINANCE_MARKET_DATA_ORIGIN = "https://data-api.binance.vision";

type RpcLog = { address?: unknown; topics?: unknown; data?: unknown };
type RpcReceipt = { status?: unknown; blockNumber?: unknown; logs?: unknown };
type RpcBlock = { timestamp?: unknown };
type RpcTransaction = { from?: unknown; to?: unknown; value?: unknown; blockNumber?: unknown };

export type EvmChainDefinition = {
  network: string;
  label: string;
  chainId: string;
  rpcUrls: string[];
  minimumConfirmations: number;
  stablecoins: Array<{ symbol: "USDC" | "USDT" | "PYUSD"; contract: string; decimals: number }>;
  nativeAsset: { symbol: "ETH" | "BNB" | "POL" | "AVAX"; marketPair: string } | null;
};

export const PAYMEGATE_EVM_CHAINS: EvmChainDefinition[] = [
  {
    network: "ETHEREUM", label: "Ethereum", chainId: "0x1", minimumConfirmations: 12,
    rpcUrls: ["https://ethereum-rpc.publicnode.com", "https://eth.drpc.org", "https://1rpc.io/eth", "https://eth-mainnet.public.blastapi.io"],
    stablecoins: [
      { symbol: "USDC", contract: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", decimals: 6 },
      { symbol: "USDT", contract: "0xdac17f958d2ee523a2206206994597c13d831ec7", decimals: 6 },
      { symbol: "PYUSD", contract: "0x6c3ea9036406852006290770bedfcaba0e23a0e8", decimals: 6 },
    ],
    nativeAsset: { symbol: "ETH", marketPair: "ETHUSDT" },
  },
  {
    network: "BASE", label: "Base", chainId: "0x2105", minimumConfirmations: 20,
    rpcUrls: ["https://mainnet.base.org", "https://base-rpc.publicnode.com", "https://base.drpc.org", "https://1rpc.io/base"],
    stablecoins: [
      { symbol: "USDC", contract: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", decimals: 6 },
      { symbol: "USDT", contract: "0xfde4c96c8593536e31f229ea8f37b2ada2699bb2", decimals: 6 },
    ],
    nativeAsset: { symbol: "ETH", marketPair: "ETHUSDT" },
  },
  {
    network: "ARBITRUM", label: "Arbitrum One", chainId: "0xa4b1", minimumConfirmations: 20,
    rpcUrls: ["https://arb1.arbitrum.io/rpc", "https://arbitrum-one-rpc.publicnode.com", "https://arbitrum.drpc.org", "https://1rpc.io/arb"],
    stablecoins: [
      { symbol: "USDC", contract: "0xaf88d065e77c8cc2239327c5edb3a432268e5831", decimals: 6 },
      { symbol: "USDT", contract: "0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9", decimals: 6 },
      { symbol: "PYUSD", contract: "0x46850ad61c2b7d64d08c9c754f45254596696984", decimals: 6 },
    ],
    nativeAsset: { symbol: "ETH", marketPair: "ETHUSDT" },
  },
  {
    network: "OPTIMISM", label: "Optimism", chainId: "0xa", minimumConfirmations: 20,
    rpcUrls: ["https://mainnet.optimism.io", "https://optimism-rpc.publicnode.com", "https://optimism.drpc.org", "https://1rpc.io/op"],
    stablecoins: [
      { symbol: "USDC", contract: "0x0b2c639c533813f4aa9d7837caf62653d097ff85", decimals: 6 },
      { symbol: "USDT", contract: "0x94b008aa00579c1307b0ef2c499ad98a8ce58e58", decimals: 6 },
    ],
    nativeAsset: { symbol: "ETH", marketPair: "ETHUSDT" },
  },
  {
    network: "POLYGON", label: "Polygon", chainId: "0x89", minimumConfirmations: 128,
    rpcUrls: ["https://polygon-bor-rpc.publicnode.com", "https://polygon.drpc.org", "https://1rpc.io/matic", "https://polygon.gateway.tenderly.co", "https://polygon.publicnode.com", "https://137.rpc.thirdweb.com"],
    stablecoins: [
      { symbol: "USDC", contract: "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359", decimals: 6 },
      { symbol: "USDT", contract: "0xc2132d05d31c914a87c6611c10748aeb04b58e8f", decimals: 6 },
      { symbol: "PYUSD", contract: "0x99af3eea856556646c98c8b9b2548fe815240750", decimals: 6 },
    ],
    nativeAsset: { symbol: "POL", marketPair: "POLUSDT" },
  },
  {
    network: "BSC", label: "BNB Smart Chain", chainId: "0x38", minimumConfirmations: 15,
    rpcUrls: ["https://bsc-dataseed.bnbchain.org", "https://bsc-rpc.publicnode.com", "https://bsc.drpc.org", "https://1rpc.io/bnb"],
    stablecoins: [
      { symbol: "USDC", contract: "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d", decimals: 18 },
      { symbol: "USDT", contract: "0x55d398326f99059ff775485246999027b3197955", decimals: 18 },
    ],
    nativeAsset: { symbol: "BNB", marketPair: "BNBUSDT" },
  },
  {
    network: "AVALANCHE", label: "Avalanche C-Chain", chainId: "0xa86a", minimumConfirmations: 12,
    rpcUrls: ["https://api.avax.network/ext/bc/C/rpc", "https://avalanche-c-chain-rpc.publicnode.com", "https://public.1rpc.io/avax/c", "https://avalanche.drpc.org", "https://avalanche.api.onfinality.io/public/ext/bc/C/rpc"],
    stablecoins: [
      { symbol: "USDC", contract: "0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e", decimals: 6 },
      { symbol: "USDT", contract: "0x9702230a8ea53601f5cd2dc00fdbc13d4df4a8c7", decimals: 6 },
    ],
    nativeAsset: { symbol: "AVAX", marketPair: "AVAXUSDT" },
  },
];

export const BASE_USDC_CONTRACT = PAYMEGATE_EVM_CHAINS.find((chain) => chain.network === "BASE")!.stablecoins.find((token) => token.symbol === "USDC")!.contract;

/** Backwards-compatible Base-only parser retained for existing callers and regression tests. */
export function parseBaseUsdcTransferReceipt(receipt: RpcReceipt, walletAddress: string) {
  const base = PAYMEGATE_EVM_CHAINS.find((chain) => chain.network === "BASE")!;
  const parsed = parseEvmStablecoinTransferReceipt(receipt, walletAddress, base);
  return parsed?.assetSymbol === "USDC"
    ? { quantity: parsed.quantity, sender: parsed.sender, blockNumber: parsed.blockNumber }
    : null;
}

type EvmRpcContext = EvmChainDefinition & { rpcUrl: string };
export type ParsedEvmPayout = {
  assetSymbol: string;
  quantity: string;
  sender: string;
  blockNumber: string;
  contractAddress: string | null;
  valuation: "USD_PEG" | "BINANCE_1M";
  marketPair?: string;
};

function isHex(value: unknown, bytes: number) {
  return typeof value === "string" && new RegExp(`^0x[0-9a-fA-F]{${bytes * 2}}$`).test(value);
}

function isEvmAddress(value: unknown): value is string {
  return typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value);
}

function formatUnits(value: bigint, decimals: number) {
  const scale = 10n ** BigInt(decimals);
  const whole = value / scale;
  const fraction = (value % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

function validBlockNumber(value: unknown): value is string {
  return typeof value === "string" && /^0x[0-9a-fA-F]+$/.test(value);
}

function recipientTopic(walletAddress: string) {
  return `0x${"0".repeat(24)}${walletAddress.slice(2).toLowerCase()}`;
}

/** Parses only allow-listed USDC/USDT/PYUSD contracts and exact recipient Transfer logs. */
export function parseEvmStablecoinTransferReceipt(
  receipt: RpcReceipt,
  walletAddress: string,
  chain: EvmChainDefinition,
): ParsedEvmPayout | null {
  if (!isEvmAddress(walletAddress) || receipt.status !== "0x1" || !validBlockNumber(receipt.blockNumber)) return null;
  const logs = Array.isArray(receipt.logs) ? receipt.logs as RpcLog[] : [];
  const wantedRecipient = recipientTopic(walletAddress);
  const matches: Array<{ token: EvmChainDefinition["stablecoins"][number]; amount: bigint; sender: string }> = [];

  for (const log of logs) {
    const token = chain.stablecoins.find((item) => typeof log.address === "string" && item.contract === log.address.toLowerCase());
    if (!token || !Array.isArray(log.topics) || log.topics.length < 3) continue;
    const topics = log.topics;
    if (typeof topics[0] !== "string" || topics[0].toLowerCase() !== TRANSFER_TOPIC) continue;
    if (typeof topics[1] !== "string" || !isHex(topics[1], 32)) continue;
    if (typeof topics[2] !== "string" || topics[2].toLowerCase() !== wantedRecipient) continue;
    if (typeof log.data !== "string" || !isHex(log.data, 32)) continue;
    const amount = BigInt(log.data);
    if (amount <= 0n) continue;
    matches.push({ token, amount, sender: `0x${topics[1].slice(-40)}`.toLowerCase() });
  }

  // One provider payout hash must represent one unambiguous token transfer.
  // Batched/multi-log payouts need explicit provider allocation data before booking.
  if (matches.length !== 1) return null;
  const token = matches[0]!.token;
  if (matches[0]!.amount <= 0n) return null;
  return {
    assetSymbol: token.symbol,
    quantity: formatUnits(matches[0]!.amount, token.decimals),
    sender: matches[0]!.sender,
    blockNumber: receipt.blockNumber.toLowerCase(),
    contractAddress: token.contract,
    valuation: "USD_PEG",
  };
}

/** Parses a direct native-coin transfer; internal calls and contract interactions are not treated as deposits. */
export function parseEvmNativeTransfer(
  transaction: RpcTransaction | null,
  receipt: RpcReceipt,
  walletAddress: string,
  chain: EvmChainDefinition,
): ParsedEvmPayout | null {
  const nativeAsset = chain.nativeAsset;
  if (!nativeAsset || !transaction || !isEvmAddress(walletAddress) || receipt.status !== "0x1" || !validBlockNumber(receipt.blockNumber)) return null;
  if (!isEvmAddress(transaction.from) || !isEvmAddress(transaction.to) || transaction.to.toLowerCase() !== walletAddress.toLowerCase()) return null;
  if (typeof transaction.value !== "string" || !/^0x[0-9a-fA-F]+$/.test(transaction.value)) return null;
  const amount = BigInt(transaction.value);
  if (amount <= 0n) return null;
  return {
    assetSymbol: nativeAsset.symbol,
    quantity: formatUnits(amount, 18),
    sender: transaction.from.toLowerCase(),
    blockNumber: receipt.blockNumber.toLowerCase(),
    contractAddress: null,
    valuation: "BINANCE_1M",
    marketPair: nativeAsset.marketPair,
  };
}

async function rpcCall<T>(rpcUrl: string, method: string, params: unknown[]): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      redirect: "follow",
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`PAYMEGATE_EVM_RPC_HTTP_${response.status}`);
    const payload = await response.json() as { result?: T; error?: { code?: number; message?: string } };
    if (payload.error || !Object.prototype.hasOwnProperty.call(payload, "result")) {
      throw new Error(`PAYMEGATE_EVM_RPC_${payload.error?.code ?? "INVALID_RESPONSE"}`);
    }
    return payload.result as T;
  } finally {
    clearTimeout(timeout);
  }
}

function parseRpcOverrides(runtime: Record<string, unknown>) {
  const raw = String(runtime.PAYMEGATE_EVM_RPC_URLS ?? "").trim();
  if (!raw) return {} as Record<string, string>;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error("PAYMEGATE_EVM_RPC_URLS_INVALID_JSON");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("PAYMEGATE_EVM_RPC_URLS_INVALID");
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    const network = key.trim().toUpperCase();
    if (!/^[A-Z0-9_-]{2,24}$/.test(network) || typeof entry !== "string") throw new Error("PAYMEGATE_EVM_RPC_URLS_INVALID");
    let url: URL;
    try {
      url = new URL(entry);
    } catch {
      throw new Error("PAYMEGATE_EVM_RPC_URLS_INVALID");
    }
    if (url.protocol !== "https:" || url.username || url.password) throw new Error("PAYMEGATE_EVM_RPC_URLS_INVALID");
    result[network] = url.toString();
  }
  return result;
}

async function resolveAvailableEvmChains(runtime: Record<string, unknown>): Promise<EvmRpcContext[]> {
  const overrides = parseRpcOverrides(runtime);
  const baseRpc = String(runtime.BASE_RPC_URL ?? "").trim();
  if (baseRpc) {
    let url: URL;
    try { url = new URL(baseRpc); } catch { throw new Error("PAYMEGATE_BASE_RPC_URL_INVALID"); }
    if (url.protocol !== "https:" || url.username || url.password) throw new Error("PAYMEGATE_BASE_RPC_URL_INVALID");
    if (!overrides.BASE) overrides.BASE = url.toString();
  }

  const resolved = await Promise.all(PAYMEGATE_EVM_CHAINS.map(async (chain) => {
    const candidates = overrides[chain.network]
      ? [overrides[chain.network]!, ...chain.rpcUrls.filter((url) => url !== overrides[chain.network])]
      : chain.rpcUrls;
    for (const rpcUrl of candidates) {
      try {
        const actualChainId = await rpcCall<string>(rpcUrl, "eth_chainId", []);
        if (actualChainId.toLowerCase() === chain.chainId) return { ...chain, rpcUrl };
      } catch {
        // Try the next public RPC for this chain.
      }
    }
    return null;
  }));
  // A missing chain must never be treated as proof that a transaction is unique
  // to another network: the same signed EVM transaction hash can exist on more
  // than one chain. Disable auto-booking until every supported chain can be checked.
  return resolved.every((item): item is EvmRpcContext => item !== null) ? resolved : [];
}

async function blockDate(rpcUrl: string, blockNumber: string, fallback: Date) {
  try {
    const block = await rpcCall<RpcBlock | null>(rpcUrl, "eth_getBlockByNumber", [blockNumber, false]);
    if (block && typeof block.timestamp === "string" && /^0x[0-9a-fA-F]+$/.test(block.timestamp)) {
      const timestampMs = Number(BigInt(block.timestamp)) * 1000;
      if (Number.isSafeInteger(timestampMs) && timestampMs > 0) return new Date(timestampMs);
    }
  } catch {
    // A successful receipt remains valid evidence; use the provider paid time as fallback.
  }
  return fallback;
}

export function hasSufficientEvmConfirmations(receiptBlockNumber: string, latestBlockNumber: string, minimumConfirmations: number) {
  if (!validBlockNumber(receiptBlockNumber) || !validBlockNumber(latestBlockNumber)
    || !Number.isSafeInteger(minimumConfirmations) || minimumConfirmations < 1) return false;
  const receiptBlock = BigInt(receiptBlockNumber);
  const latestBlock = BigInt(latestBlockNumber);
  return latestBlock >= receiptBlock && latestBlock - receiptBlock + 1n >= BigInt(minimumConfirmations);
}

async function inspectEvmPayout(chain: EvmRpcContext, txHash: string, walletAddress: string, fallbackDate: Date) {
  const receipt = await rpcCall<RpcReceipt | null>(chain.rpcUrl, "eth_getTransactionReceipt", [txHash]);
  if (!receipt) return null;
  // A successful receipt can still be reorganized. Do not recognize the asset
  // until the chain-specific minimum depth has been reached.
  const latestBlock = await rpcCall<string>(chain.rpcUrl, "eth_blockNumber", []);
  if (!hasSufficientEvmConfirmations(String(receipt.blockNumber ?? ""), latestBlock, chain.minimumConfirmations)) return null;
  const stablecoin = parseEvmStablecoinTransferReceipt(receipt, walletAddress, chain);
  let payout = stablecoin;
  if (!payout) {
    const transaction = await rpcCall<RpcTransaction | null>(chain.rpcUrl, "eth_getTransactionByHash", [txHash]);
    payout = parseEvmNativeTransfer(transaction, receipt, walletAddress, chain);
  }
  if (!payout) return null;
  const eventDate = await blockDate(chain.rpcUrl, payout.blockNumber, fallbackDate);
  return { ...payout, network: chain.network, networkLabel: chain.label, chainId: chain.chainId, eventDate };
}

async function findEvmPayout(
  chains: EvmRpcContext[],
  txHash: string,
  walletAddress: string,
  fallbackDate: Date,
) {
  const matches = (await Promise.all(chains.map(async (chain) => {
    try {
      return await inspectEvmPayout(chain, txHash, walletAddress, fallbackDate);
    } catch {
      return null;
    }
  }))).filter((item): item is NonNullable<typeof item> => item !== null);
  // A hash resolving to more than one allowed payout is ambiguous and must not be auto-booked.
  return matches.length === 1 ? matches[0]! : null;
}

const nativePriceCache = new Map<string, Promise<number | null>>();

export async function historicalNativeUsdPrice(pair: string, eventDate: Date): Promise<number | null> {
  const minute = Math.floor(eventDate.getTime() / 60_000) * 60_000;
  const cacheKey = `${pair}:${minute}`;
  const cached = nativePriceCache.get(cacheKey);
  if (cached) return cached;
  const pending = (async () => {
    const url = new URL("/api/v3/klines", BINANCE_MARKET_DATA_ORIGIN);
    url.searchParams.set("symbol", pair);
    url.searchParams.set("interval", "1m");
    url.searchParams.set("startTime", String(minute));
    url.searchParams.set("endTime", String(minute + 59_999));
    url.searchParams.set("limit", "1");
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8_000);
    try {
      const response = await fetch(url, { headers: { accept: "application/json" }, redirect: "follow", signal: controller.signal });
      if (!response.ok) return null;
      const rows = await response.json() as unknown;
      if (!Array.isArray(rows) || !Array.isArray(rows[0]) || typeof rows[0][4] !== "string") return null;
      const price = Number(rows[0][4]);
      return Number.isFinite(price) && price > 0 ? price : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timeout);
    }
  })();
  if (nativePriceCache.size > 300) nativePriceCache.clear();
  nativePriceCache.set(cacheKey, pending);
  return pending;
}

async function getOrCreatePaymegateAssetAccount(
  database: D1Database,
  assetSymbol: string,
  network: string,
  networkLabel: string,
  walletAddress: string,
  tokenContractAddress: string | null,
) {
  const db = createDrizzleDb(database);
  const candidates = await db.select().from(acctAccount).where(and(
    eq(acctAccount.accountType, "DIGITAL_ASSET"),
    eq(acctAccount.providerKey, "PAYMEGATE"),
    eq(acctAccount.assetSymbol, assetSymbol),
    eq(acctAccount.network, network),
    eq(acctAccount.isActive, true),
  ));
  const existing = candidates.find((item) =>
    item.walletAddress?.toLowerCase() === walletAddress.toLowerCase()
    && (item.tokenContractAddress?.toLowerCase() ?? null) === tokenContractAddress,
  );
  if (existing) return existing;
  const created = await createDigitalAssetAccount(database, {
    accountName: `Paymegate ${assetSymbol} (${networkLabel})`,
    providerKey: "PAYMEGATE",
    assetSymbol,
    network,
    walletAddress,
    tokenContractAddress,
    notes: "Automatically created for verified Custom EVM payout reconciliation.",
    createdBy: "PAYMEGATE_AUTO_RECONCILIATION",
  });
  const [account] = await db.select().from(acctAccount).where(eq(acctAccount.accountId, created.accountId)).limit(1);
  if (!account) throw new Error("PAYMEGATE_EVM_ASSET_ACCOUNT_CREATE_FAILED");
  return account;
}

export async function reconcilePaymegateEvmSettlements(
  database: D1Database,
  runtime: Record<string, unknown> = {},
  limit = 30,
  now = new Date(),
) {
  const walletAddress = String(runtime.PAYMEGATE_EVM_PAYOUT_ADDRESS ?? runtime.SIDESHIFT_REFUND_ADDRESS ?? "").trim();
  if (!isEvmAddress(walletAddress)) return { scanned: 0, recorded: 0, skipped: 0, failed: 0, configured: false };

  const chains = await resolveAvailableEvmChains(runtime);
  if (!chains.length) return { scanned: 0, recorded: 0, skipped: 0, failed: 0, configured: true, reason: "PAYMEGATE_EVM_NO_RPC_AVAILABLE" };

  const db = createDrizzleDb(database);
  const provider = await getEnabledPaymentProvider(database, "PAYMEGATE");
  const definition = provider && getProviderDefinition("PAYMEGATE");
  if (!provider || !definition) return { scanned: 0, recorded: 0, skipped: 0, failed: 0, configured: true, providerEnabled: false };
  const adapter = definition.createAdapter(JSON.parse(provider.configJson) as Record<string, unknown>);
  if (!adapter.query) return { scanned: 0, recorded: 0, skipped: 0, failed: 0, configured: true, providerEnabled: true };

  // Re-check PAID orders for 30 days so both late provider payout hashes and failed fee postings can be retried.
  const cutoff = new Date(now.getTime() - 30 * 24 * 60 * 60_000);
  const candidates = await db.select({
    id: order.id,
    orderNo: order.orderNo,
    amount: order.amount,
    currency: order.currency,
    paidAt: order.paidAt,
    createdAt: order.createdAt,
  }).from(order).where(and(
    eq(order.paymentProvider, "PAYMEGATE"),
    eq(order.paymentStatus, "PAID"),
    gte(order.paidAt, cutoff),
  )).orderBy(asc(order.paidAt)).limit(Math.max(1, Math.min(limit * 5, 200)));

  const gatewayAccountId = await ensureGatewayClearingAccount(database, "PAYMEGATE");
  let scanned = 0;
  let recorded = 0;
  let skipped = 0;
  let failed = 0;
  let feesRecorded = 0;
  let feeVarianceMyr = 0;

  for (const candidate of candidates) {
    if (recorded >= limit) break;
    try {
      const [attempt] = await db.select().from(paymentAttempt).where(and(
        eq(paymentAttempt.orderId, candidate.id),
        eq(paymentAttempt.provider, "PAYMEGATE"),
        eq(paymentAttempt.status, "PAID"),
      )).orderBy(desc(paymentAttempt.id)).limit(1);
      if (!attempt?.paymentOrderNo) { skipped += 1; continue; }

      const [existing] = await db.select({ eventId: acctDigitalAssetEvent.eventId, txHash: acctDigitalAssetEvent.txHash })
        .from(acctDigitalAssetEvent)
        .where(and(
          eq(acctDigitalAssetEvent.eventType, "RECEIPT"),
          eq(acctDigitalAssetEvent.externalRef, attempt.paymentOrderNo),
        )).limit(1);
      const receiptAlreadyRecorded = Boolean(existing);
      const feeExternalRef = "PAYMEGATE_FEE:" + attempt.paymentOrderNo;
      const [existingFee] = await db.select({ eventId: acctDigitalAssetEvent.eventId })
        .from(acctDigitalAssetEvent)
        .where(and(
          eq(acctDigitalAssetEvent.eventType, "FEE"),
          eq(acctDigitalAssetEvent.externalRef, feeExternalRef),
        )).limit(1);
      if (receiptAlreadyRecorded && existingFee) { skipped += 1; continue; }

      scanned += 1;
      const result = await adapter.query({
        orderNo: candidate.orderNo,
        paymentOrderNo: attempt.paymentOrderNo,
        amount: candidate.amount,
        currency: candidate.currency,
      });
      if (!result.verified || result.status !== "PAID" || !result.settlement || result.settlement.forced === true) {
        skipped += 1;
        continue;
      }

      const settlement = result.settlement;
      // receivingWallet is the merchant destination snapshot. providerPayoutAddress
      // is provider-side metadata and is not assumed to be the recipient wallet.
      // The actual Transfer log below must independently prove the same destination.
      const receivingWallet = String(settlement.receivingWallet ?? "").trim();
      if (!isEvmAddress(receivingWallet) || receivingWallet.toLowerCase() !== walletAddress.toLowerCase()) {
        skipped += 1;
        continue;
      }

      const txHash = String(settlement.providerTxOut ?? "").trim();
      if (!isHex(txHash, 32)) { skipped += 1; continue; }
      const fallbackDate = settlement.paidAt && !Number.isNaN(Date.parse(settlement.paidAt))
        ? new Date(settlement.paidAt)
        : candidate.paidAt ?? candidate.createdAt;
      const payout = await findEvmPayout(chains, txHash, walletAddress, fallbackDate);
      if (!payout) {
        skipped += 1;
        continue;
      }
      // Paymegate's public Order schema exposes receivedAmount/receivedCurrency
      // without defining whether they describe payer input or merchant payout.
      // Do not reject a chain-proven payout using ambiguous provider metadata.
      // The verified transaction receipt is authoritative for actual asset/amount.

      const fx = await resolveTransactionFxRate(database, "USD", payout.eventDate.getTime());
      const unitPriceUsd = payout.valuation === "USD_PEG"
        ? 1
        : await historicalNativeUsdPrice(payout.marketPair || "", payout.eventDate);
      if (!unitPriceUsd || !Number.isFinite(unitPriceUsd) || unitPriceUsd <= 0) {
        // Do not create a ledger value for volatile native assets without a timestamped market quote.
        skipped += 1;
        console.warn("paymegate-evm-payout-price-unavailable", {
          orderNo: candidate.orderNo,
          asset: payout.assetSymbol,
          network: payout.network,
          txHash,
        });
        continue;
      }

      const quantity = Number(payout.quantity);
      if (!Number.isFinite(quantity) || quantity <= 0) throw new Error("PAYMEGATE_EVM_PAYOUT_AMOUNT_INVALID");
      const valueMyr = Math.round(quantity * unitPriceUsd * fx.rate * 100) / 100;
      if (!Number.isFinite(valueMyr) || valueMyr <= 0) throw new Error("PAYMEGATE_EVM_PAYOUT_VALUE_INVALID");

      const [existingTx] = await db.select({ eventId: acctDigitalAssetEvent.eventId, externalRef: acctDigitalAssetEvent.externalRef })
        .from(acctDigitalAssetEvent)
        .where(and(
          eq(acctDigitalAssetEvent.eventType, "RECEIPT"),
          eq(acctDigitalAssetEvent.txHash, txHash),
        )).limit(1);
      if ((receiptAlreadyRecorded && existing?.txHash !== txHash) || (existingTx && existingTx.externalRef !== attempt.paymentOrderNo) || (existingTx && !receiptAlreadyRecorded)) {
        skipped += 1;
        continue;
      }

      const assetAccount = await getOrCreatePaymegateAssetAccount(
        database,
        payout.assetSymbol,
        payout.network,
        payout.networkLabel,
        walletAddress,
        payout.contractAddress,
      );
      if (!receiptAlreadyRecorded) {
        await createDigitalAssetEvent(database, {
          eventDate: payout.eventDate,
          eventType: "RECEIPT",
          destinationAccountId: assetAccount.accountId,
          counterAccountId: gatewayAccountId,
          quantity: payout.quantity,
          outputValueMyr: valueMyr,
          counterValueMyr: valueMyr,
          externalRef: attempt.paymentOrderNo,
          txHash,
          counterpartyAddress: payout.sender,
          exchangeRateSource: payout.valuation === "USD_PEG"
            ? payout.assetSymbol + "/USD 1:1 assumed × BNM monthly USD/MYR " + fx.rate + " (" + fx.yearMonth + ", " + fx.source + ")"
            : payout.assetSymbol + "/USDT Binance 1-minute close " + unitPriceUsd + " × BNM monthly USD/MYR " + fx.rate + " (" + fx.yearMonth + ", " + fx.source + ")",
          evidenceRef: candidate.orderNo,
          notes: [
            "Automatic Paymegate Custom EVM payout reconciliation.",
            "Verified chain " + payout.networkLabel + " (chainId " + payout.chainId + ").",
            payout.contractAddress ? "Allow-listed token contract " + payout.contractAddress + "." : "Direct native-coin transfer.",
            "Payout destination matched the configured MetaMask EVM address.",
          ].join(" "),
          createdBy: "PAYMEGATE_AUTO_RECONCILIATION",
        });
        recorded += 1;
      }

      if (!existingFee) {
        const orderFx = await resolveTransactionFxRate(database, candidate.currency, (candidate.paidAt ?? candidate.createdAt).getTime());
        const feeMyr = calculatePaymegateSettlementFeeMyr(candidate.amount, orderFx.rate, valueMyr);
        if (feeMyr > 0.01) {
          const feeEventDate = new Date(Math.max(payout.eventDate.getTime(), (candidate.paidAt ?? candidate.createdAt).getTime()));
          await createDigitalAssetEvent(database, {
            eventDate: feeEventDate,
            eventType: "FEE",
            counterAccountId: gatewayAccountId,
            quantity: feeMyr.toFixed(2),
            assetSymbol: "MYR",
            network: "FIAT",
            outputValueMyr: feeMyr,
            counterValueMyr: feeMyr,
            externalRef: feeExternalRef,
            evidenceRef: txHash,
            exchangeRateSource: "Order currency " + candidate.currency + " → MYR at BNM " + orderFx.rate + " (" + orderFx.yearMonth + ", " + orderFx.source + "); payout valued at MYR " + valueMyr,
            notes: "Unclassified Paymegate settlement deduction. Gross local order value MYR " + (Number(candidate.amount) / 100 * orderFx.rate).toFixed(2) + "; verified on-chain payout value MYR " + valueMyr.toFixed(2) + "; difference MYR " + feeMyr.toFixed(2) + ". Provider/platform/network fee components are not separately disclosed in verified settlement data.",
            createdBy: "PAYMEGATE_AUTO_RECONCILIATION",
          });
          feesRecorded += 1;
          feeVarianceMyr += feeMyr;
        } else if (feeMyr < -0.01) {
          console.warn("paymegate-settlement-payout-exceeds-order-value-review", { orderNo: candidate.orderNo, grossOrderValueMyr: Number(candidate.amount) / 100 * orderFx.rate, payoutValueMyr: valueMyr });
          skipped += 1;
        }
      }
    } catch (cause) {
      failed += 1;
      console.error("paymegate-evm-settlement-reconciliation", {
        orderNo: candidate.orderNo,
        error: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }

  return {
    scanned,
    recorded,
    feesRecorded,
    feeVarianceMyr: Math.round(feeVarianceMyr * 100) / 100,
    skipped,
    failed,
    configured: true,
    walletAddress,
    enabledNetworks: chains.map((chain) => chain.network),
  };
}

/** Backward-compatible export for any callers using the old Base-only name. */
export const reconcilePaymegateBaseUsdcSettlements = reconcilePaymegateEvmSettlements;
