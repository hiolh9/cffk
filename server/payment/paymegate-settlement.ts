import { and, asc, desc, eq, gte } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { order, paymentAttempt } from "@/database/drizzle/schema";
import { acctAccount } from "@/database/drizzle/schema-settlement";
import { acctDigitalAssetEvent } from "@/database/drizzle/schema-digital-assets";
import { createDigitalAssetEvent } from "@/server/accounting/digital-assets";
import { ensureGatewayClearingAccount } from "@/server/accounting/accounts";
import { resolveTransactionFxRate } from "@/server/accounting/fx";
import { getEnabledPaymentProvider } from "./config";
import { getProviderDefinition } from "./registry";

export const BASE_USDC_CONTRACT = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const BASE_CHAIN_ID = "0x2105";
const USDC_SCALE = 1_000_000n;

type RpcLog = { address?: unknown; topics?: unknown; data?: unknown };
type RpcReceipt = {
  status?: unknown;
  blockNumber?: unknown;
  logs?: unknown;
};
type RpcBlock = { timestamp?: unknown };

export type BaseUsdcTransfer = {
  quantity: string;
  sender: string;
  blockNumber: string;
};

function isHex(value: unknown, bytes: number) {
  return typeof value === "string" && new RegExp(`^0x[0-9a-fA-F]{${bytes * 2}}$`).test(value);
}

function isEvmAddress(value: unknown): value is string {
  return typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value);
}

function formatUsdc(micros: bigint) {
  const whole = micros / USDC_SCALE;
  const fraction = (micros % USDC_SCALE).toString().padStart(6, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

function parseUsdcMicros(value: string): bigint | null {
  const match = /^(\d{1,18})(?:\.(\d{1,6}))?$/.exec(value.trim());
  if (!match) return null;
  return BigInt(match[1]!) * USDC_SCALE + BigInt((match[2] ?? "").padEnd(6, "0") || "0");
}

/** Extract only native Circle USDC Transfer logs to the exact configured EVM wallet. */
export function parseBaseUsdcTransferReceipt(receipt: RpcReceipt, walletAddress: string): BaseUsdcTransfer | null {
  if (!isEvmAddress(walletAddress) || receipt.status !== "0x1" || typeof receipt.blockNumber !== "string" || !/^0x[0-9a-fA-F]+$/.test(receipt.blockNumber)) return null;
  const logs = Array.isArray(receipt.logs) ? receipt.logs as RpcLog[] : [];
  const wantedRecipientTopic = `0x${"0".repeat(24)}${walletAddress.slice(2).toLowerCase()}`;
  let total = 0n;
  let sender = "";

  for (const log of logs) {
    if (typeof log.address !== "string" || log.address.toLowerCase() !== BASE_USDC_CONTRACT) continue;
    if (!Array.isArray(log.topics) || log.topics.length < 3) continue;
    const topics = log.topics;
    if (typeof topics[0] !== "string" || topics[0].toLowerCase() !== TRANSFER_TOPIC) continue;
    if (typeof topics[1] !== "string" || topics[1].length !== 66) continue;
    if (typeof topics[2] !== "string" || topics[2].toLowerCase() !== wantedRecipientTopic) continue;
    if (typeof log.data !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(log.data)) continue;

    const amount = BigInt(log.data);
    if (amount <= 0n) continue;
    const logSender = `0x${topics[1].slice(-40)}`.toLowerCase();
    if (sender && sender !== logSender) return null;
    total += amount;
    sender = logSender;
  }

  if (total <= 0n || !sender) return null;
  return {
    quantity: formatUsdc(total),
    sender,
    blockNumber: String(receipt.blockNumber).toLowerCase(),
  };
}

async function baseRpc<T>(rpcUrl: string, method: string, params: unknown[]): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      redirect: "error",
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`PAYMEGATE_BASE_RPC_HTTP_${response.status}`);
    const payload = await response.json() as { result?: T; error?: { code?: number; message?: string } };
    if (payload.error || payload.result === undefined) {
      throw new Error(`PAYMEGATE_BASE_RPC_${payload.error?.code ?? "INVALID_RESPONSE"}`);
    }
    return payload.result;
  } finally {
    clearTimeout(timeout);
  }
}

async function inspectBaseUsdcTransfer(rpcUrl: string, txHash: string, walletAddress: string) {
  if (!isHex(txHash, 32)) return null;
  const chainId = await baseRpc<string>(rpcUrl, "eth_chainId", []);
  if (chainId.toLowerCase() !== BASE_CHAIN_ID) return null;
  const receipt = await baseRpc<RpcReceipt | null>(rpcUrl, "eth_getTransactionReceipt", [txHash]);
  if (!receipt) return null;
  const transfer = parseBaseUsdcTransferReceipt(receipt, walletAddress);
  if (!transfer) return null;

  let eventDate = new Date();
  try {
    const block = await baseRpc<RpcBlock | null>(rpcUrl, "eth_getBlockByNumber", [transfer.blockNumber, false]);
    if (block && typeof block.timestamp === "string" && /^0x[0-9a-fA-F]+$/.test(block.timestamp)) {
      const timestampMs = Number(BigInt(block.timestamp)) * 1000;
      if (Number.isSafeInteger(timestampMs) && timestampMs > 0) eventDate = new Date(timestampMs);
    }
  } catch {
    // The confirmed receipt is sufficient evidence; use the Paymegate paid time fallback.
  }
  return { ...transfer, eventDate };
}

export async function reconcilePaymegateBaseUsdcSettlements(
  database: D1Database,
  runtime: Record<string, unknown> = {},
  limit = 30,
  now = new Date(),
) {
  const walletAddress = String(runtime.SIDESHIFT_REFUND_ADDRESS ?? "").trim();
  if (!isEvmAddress(walletAddress)) return { scanned: 0, recorded: 0, skipped: 0, failed: 0, configured: false };

  const rpcSetting = String(runtime.BASE_RPC_URL ?? "").trim();
  const rpcUrl = rpcSetting || "https://mainnet.base.org";
  let parsedRpc: URL;
  try {
    parsedRpc = new URL(rpcUrl);
  } catch {
    throw new Error("PAYMEGATE_BASE_RPC_URL_INVALID");
  }
  if (parsedRpc.protocol !== "https:") throw new Error("PAYMEGATE_BASE_RPC_URL_INVALID");

  const db = createDrizzleDb(database);
  const [assetAccount] = await db.select().from(acctAccount).where(and(
    eq(acctAccount.accountType, "DIGITAL_ASSET"),
    eq(acctAccount.providerKey, "PAYMEGATE"),
    eq(acctAccount.assetSymbol, "USDC"),
    eq(acctAccount.network, "BASE"),
    eq(acctAccount.walletAddress, walletAddress),
    eq(acctAccount.isActive, true),
  )).limit(1);
  if (!assetAccount) return { scanned: 0, recorded: 0, skipped: 0, failed: 0, configured: true, reason: "PAYMEGATE_BASE_USDC_ACCOUNT_MISSING" };

  const provider = await getEnabledPaymentProvider(database, "PAYMEGATE");
  const definition = provider && getProviderDefinition("PAYMEGATE");
  if (!provider || !definition) return { scanned: 0, recorded: 0, skipped: 0, failed: 0, configured: true, providerEnabled: false };
  const adapter = definition.createAdapter(JSON.parse(provider.configJson) as Record<string, unknown>);
  if (!adapter.query) return { scanned: 0, recorded: 0, skipped: 0, failed: 0, configured: true, providerEnabled: true };

  // Retry recent provider payouts for up to two hours without rescanning the whole order history every five minutes.
  const cutoff = new Date(now.getTime() - 2 * 60 * 60_000);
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

  for (const candidate of candidates) {
    if (recorded >= limit) break;
    try {
      const [attempt] = await db.select().from(paymentAttempt).where(and(
        eq(paymentAttempt.orderId, candidate.id),
        eq(paymentAttempt.provider, "PAYMEGATE"),
        eq(paymentAttempt.status, "PAID"),
      )).orderBy(desc(paymentAttempt.id)).limit(1);
      if (!attempt?.paymentOrderNo) {
        skipped += 1;
        continue;
      }
      const [existing] = await db.select({ eventId: acctDigitalAssetEvent.eventId }).from(acctDigitalAssetEvent).where(and(
        eq(acctDigitalAssetEvent.eventType, "RECEIPT"),
        eq(acctDigitalAssetEvent.externalRef, attempt.paymentOrderNo),
      )).limit(1);
      if (existing) {
        skipped += 1;
        continue;
      }

      scanned += 1;
      const result = await adapter.query({
        orderNo: candidate.orderNo,
        paymentOrderNo: attempt.paymentOrderNo,
        amount: candidate.amount,
        currency: candidate.currency,
      });
      if (!result.verified || result.status !== "PAID" || !result.settlement) {
        skipped += 1;
        continue;
      }

      const settlement = result.settlement;
      if (settlement.forced === true || (settlement.receivedCurrency && settlement.receivedCurrency.toUpperCase() !== "USDC")) {
        skipped += 1;
        continue;
      }
      const reportedWallets = [settlement.receivingWallet, settlement.providerPayoutAddress].filter((value): value is string => Boolean(value));
      const walletMatches = reportedWallets.some((value) => isEvmAddress(value) && value.toLowerCase() === walletAddress.toLowerCase());
      if (!reportedWallets.length || reportedWallets.some((value) => !isEvmAddress(value)) || !walletMatches) {
        skipped += 1;
        continue;
      }
      const txHash = String(settlement.providerTxOut ?? "").trim();
      if (!isHex(txHash, 32)) {
        skipped += 1;
        continue;
      }

      const transfer = await inspectBaseUsdcTransfer(rpcUrl, txHash, walletAddress);
      if (!transfer) {
        // EVM wallet family is not a Base-network assertion. Keep unknown/other
        // EVM networks out of the Base USDC ledger until a supported chain is proven.
        skipped += 1;
        continue;
      }
      if (settlement.receivedAmount) {
        const reportedMicros = parseUsdcMicros(settlement.receivedAmount);
        const chainMicros = parseUsdcMicros(transfer.quantity);
        if (reportedMicros === null || reportedMicros !== chainMicros) {
          skipped += 1;
          continue;
        }
      }

      // The payout asset is USD-pegged USDC even when the customer order was AUD.
      // Use the USD/MYR rate for the actual asset, never the customer's order currency.
      const valuationDate = candidate.paidAt ?? candidate.createdAt;
      const fx = await resolveTransactionFxRate(database, "USD", valuationDate.getTime());
      const rate = fx.rate;
      const quantity = Number(transfer.quantity);
      if (!Number.isFinite(quantity) || quantity <= 0) throw new Error("PAYMEGATE_BASE_USDC_AMOUNT_INVALID");
      const valueMyr = Math.round(quantity * rate * 100) / 100;
      if (!Number.isFinite(valueMyr) || valueMyr <= 0) throw new Error("PAYMEGATE_BASE_USDC_VALUE_INVALID");

      await createDigitalAssetEvent(database, {
        eventDate: transfer.eventDate,
        eventType: "RECEIPT",
        destinationAccountId: assetAccount.accountId,
        counterAccountId: gatewayAccountId,
        quantity: transfer.quantity,
        outputValueMyr: valueMyr,
        counterValueMyr: valueMyr,
        externalRef: attempt.paymentOrderNo,
        txHash,
        counterpartyAddress: transfer.sender,
        exchangeRateSource: `USDC/USD 1:1 × BNM monthly USD/MYR ${rate} (${fx.yearMonth}, ${fx.source})`,
        evidenceRef: candidate.orderNo,
        notes: `Automatic Paymegate custom EVM payout reconciliation. Confirmed Circle native USDC transfer on Base for order ${candidate.orderNo}.`,
        createdBy: "PAYMEGATE_AUTO_RECONCILIATION",
      });
      recorded += 1;
    } catch (cause) {
      failed += 1;
      console.error("paymegate-base-usdc-reconciliation", {
        orderNo: candidate.orderNo,
        error: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }

  return { scanned, recorded, skipped, failed, configured: true, walletAddress };
}
