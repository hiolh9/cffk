import { and, eq } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { acctAccount } from "@/database/drizzle/schema-settlement";
import { sideShiftGasReservePolicy, sideShiftGasTopup } from "@/database/drizzle/schema-sideshift";
import { listDigitalAssetLedger } from "@/server/accounting/digital-assets";
import { resolveTransactionFxRate } from "@/server/accounting/fx";
import { PAYMEGATE_EVM_CHAINS } from "@/server/payment/paymegate-settlement";
import { assertNoConflictingSideShiftSourceTransfers, getEvmNativeBalance } from "./evm-transfer";
import {
  attachGasTopupQuote,
  createGasTopupIntent,
  transitionGasTopup,
} from "./gas-topup-lifecycle";
import { createSideShiftFixedGasTopup, isSideShiftConfigured } from "./sideshift";

function normalizeNetwork(value: string) {
  const normalized = value.trim().toUpperCase();
  return normalized === "AVAX" ? "AVALANCHE" : normalized;
}

/**
 * Creates a durable intent and a fixed SideShift quote/shift only.
 * No Turnkey signing or deposit transfer is performed here.
 */
export async function prepareSideShiftGasTopup(
  database: D1Database,
  runtime: Record<string, unknown>,
  input: {
    idempotencyKey: string;
    network: string;
    sourceAccountId: string;
    expectedGasAmount: string;
    userIp: string;
  },
  now = new Date(),
) {
  const db = createDrizzleDb(database);
  const network = normalizeNetwork(input.network);
  const chain = PAYMEGATE_EVM_CHAINS.find((item) => item.network === network);
  if (!chain?.nativeAsset) throw new Error("GAS_TOPUP_NETWORK_UNSUPPORTED");
  if (!isSideShiftConfigured(runtime)) throw new Error("SIDESHIFT_CONFIGURATION_INCOMPLETE");
  const walletAddress = String(runtime.PAYMEGATE_EVM_PAYOUT_ADDRESS ?? runtime.SIDESHIFT_REFUND_ADDRESS ?? "").trim();
  if (!/^0x[0-9a-f]{40}$/i.test(walletAddress)) throw new Error("GAS_TOPUP_WALLET_INVALID");

  const [policy] = await db.select().from(sideShiftGasReservePolicy)
    .where(eq(sideShiftGasReservePolicy.network, network)).limit(1);
  if (!policy?.enabled || policy.gasAssetSymbol !== chain.nativeAsset.symbol) {
    throw new Error("GAS_TOPUP_POLICY_DISABLED_OR_MISMATCHED");
  }
  if (!policy.updatedBy || !Number.isSafeInteger(policy.maxTopupMyrMinor) || policy.maxTopupMyrMinor <= 0
    || !Number.isSafeInteger(policy.maxDailyTopupMyrMinor) || policy.maxDailyTopupMyrMinor <= 0
    || !Number.isInteger(policy.cooldownMinutes) || policy.cooldownMinutes < 0) {
    throw new Error("GAS_TOPUP_POLICY_BUDGET_INVALID");
  }

  const existingTopups = await db.select().from(sideShiftGasTopup)
    .where(eq(sideShiftGasTopup.network, network));
  const activeStatuses = new Set(["PLANNED", "QUOTED", "SIGNING", "BROADCAST", "SOURCE_CONFIRMED", "SETTLING", "RECONCILING", "PAUSED_MANUAL_REVIEW"]);
  if (existingTopups.some((row) => activeStatuses.has(row.status))) {
    throw new Error("GAS_TOPUP_ACTIVE_OR_MANUAL_REVIEW_EXISTS");
  }
  let latestTopup: (typeof existingTopups)[number] | null = null;
  for (const row of existingTopups) {
    if (!latestTopup || latestTopup.createdAt.getTime() < row.createdAt.getTime()) latestTopup = row;
  }
  if (latestTopup && now.getTime() - latestTopup.createdAt.getTime() < policy.cooldownMinutes * 60_000) {
    throw new Error("GAS_TOPUP_COOLDOWN_ACTIVE");
  }
  const businessDate = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(now);
  const dayStart = new Date(businessDate + "T00:00:00+08:00");
  const dailyCommitted = existingTopups
    .filter((row) => row.createdAt.getTime() >= dayStart.getTime() && !["FAILED", "EXPIRED"].includes(row.status))
    .reduce((sum, row) => sum + (row.quotedSourceCostMyrMinor ?? row.maximumSourceCostMyrMinor), 0);
  const dailyRemaining = policy.maxDailyTopupMyrMinor - dailyCommitted;
  const maximumSourceCostMyrMinor = Math.min(policy.maxTopupMyrMinor, dailyRemaining);
  if (!Number.isSafeInteger(maximumSourceCostMyrMinor) || maximumSourceCostMyrMinor <= 0) {
    throw new Error("GAS_TOPUP_DAILY_BUDGET_EXHAUSTED");
  }

  const [sourceAccount] = await db.select().from(acctAccount).where(and(
    eq(acctAccount.accountId, input.sourceAccountId),
    eq(acctAccount.accountType, "DIGITAL_ASSET"),
    eq(acctAccount.providerKey, "PAYMEGATE"),
    eq(acctAccount.custodianKey, "TURNKEY"),
    eq(acctAccount.isActive, true),
  )).limit(1);
  if (!sourceAccount || sourceAccount.walletAddress?.toLowerCase() !== walletAddress.toLowerCase()
    || sourceAccount.network.toUpperCase() !== network
    || !["USDC", "USDT", "PYUSD"].includes(String(sourceAccount.assetSymbol ?? "").toUpperCase())
    || !sourceAccount.tokenContractAddress) {
    throw new Error("GAS_TOPUP_SOURCE_ACCOUNT_INVALID");
  }
  const supportedSource = chain.stablecoins.find((token) =>
    token.symbol === sourceAccount.assetSymbol?.toUpperCase()
    && token.contract.toLowerCase() === sourceAccount.tokenContractAddress?.toLowerCase(),
  );
  if (!supportedSource) throw new Error("GAS_TOPUP_SOURCE_TOKEN_NOT_ALLOWLISTED");
  await assertNoConflictingSideShiftSourceTransfers(database, sourceAccount.accountId);

  const [gasAccount] = await db.select().from(acctAccount).where(and(
    eq(acctAccount.accountType, "DIGITAL_ASSET"),
    eq(acctAccount.providerKey, "PAYMEGATE"),
    eq(acctAccount.custodianKey, "TURNKEY"),
    eq(acctAccount.assetSymbol, chain.nativeAsset.symbol),
    eq(acctAccount.network, network),
    eq(acctAccount.isActive, true),
  )).limit(1);
  if (!gasAccount || gasAccount.walletAddress?.toLowerCase() !== walletAddress.toLowerCase()) {
    throw new Error("GAS_TOPUP_GAS_ACCOUNT_INVALID");
  }

  const ledger = await listDigitalAssetLedger(database);
  const sourceLedger = ledger.accounts.find((account) => account.accountId === sourceAccount.accountId);
  if (!sourceLedger || Number(sourceLedger.balanceQuantity) <= 0) {
    throw new Error("GAS_TOPUP_SOURCE_LEDGER_BALANCE_INSUFFICIENT");
  }
  const sourceBalance = sourceLedger.balanceQuantity;
  const intent = await createGasTopupIntent(database, {
    idempotencyKey: input.idempotencyKey,
    network,
    gasAssetSymbol: chain.nativeAsset.symbol,
    gasAccountId: gasAccount.accountId,
    walletAddress,
    sourceAssetSymbol: supportedSource.symbol,
    sourceTokenContractAddress: supportedSource.contract,
    sourceAccountId: sourceAccount.accountId,
    expectedGasAmount: input.expectedGasAmount,
    maximumSourceCostMyrMinor,
  }, now);

  if (!intent.created) {
    if (intent.row.status === "QUOTED" && intent.row.shiftId && intent.row.quoteId) {
      return { status: "QUOTED" as const, topupId: intent.row.topupId, shiftId: intent.row.shiftId, quoteId: intent.row.quoteId };
    }
    throw new Error("GAS_TOPUP_PRIOR_ATTEMPT_REQUIRES_MANUAL_REVIEW");
  }

  try {
    const destinationBalanceBefore = await getEvmNativeBalance(runtime, network, walletAddress);
    const result = await createSideShiftFixedGasTopup(runtime, {
      source: {
        accountId: sourceAccount.accountId,
        assetSymbol: supportedSource.symbol,
        network,
        tokenContractAddress: supportedSource.contract,
        expectedDecimals: supportedSource.decimals,
        maxDepositAmount: sourceBalance,
      },
      gasNetwork: network,
      gasAssetSymbol: chain.nativeAsset.symbol,
      gasAmount: input.expectedGasAmount,
      walletAddress,
      userIp: input.userIp,
      externalId: input.idempotencyKey,
    });
    const fx = await resolveTransactionFxRate(database, "USD", now.getTime());
    const quotedCostMyrMinor = Math.ceil(Number(result.quote.depositAmount) * fx.rate * 100);
    if (!Number.isSafeInteger(quotedCostMyrMinor) || quotedCostMyrMinor <= 0
      || quotedCostMyrMinor > maximumSourceCostMyrMinor) {
      throw new Error("GAS_TOPUP_SOURCE_COST_LIMIT_EXCEEDED");
    }
    const row = await attachGasTopupQuote(database, intent.row.topupId, {
      quoteId: result.quote.id,
      quoteExpiresAt: new Date(result.quote.expiresAt),
      shiftId: result.shift.id,
      depositAddress: result.shift.depositAddress,
      depositAmount: result.quote.depositAmount,
      sourceDecimals: result.route.sourceDecimals,
      quotedSourceCostMyrMinor,
      destinationBalanceBefore,
    }, now);
    return {
      status: "QUOTED" as const,
      topupId: row.topupId,
      quoteId: row.quoteId!,
      shiftId: row.shiftId!,
      depositAmount: row.depositAmount!,
      settleAmount: row.expectedGasAmount,
      expiresAt: row.quoteExpiresAt!,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "GAS_TOPUP_PREPARATION_FAILED";
    try {
      await transitionGasTopup(database, intent.row.topupId, "PAUSED_MANUAL_REVIEW", {
        failureCode: message.slice(0, 200),
        operatorNote: "SideShift quote/shift preparation interrupted. Verify the SideShift account before creating another shift.",
      }, new Date());
    } catch {
      // Preserve the original failure; the durable PLANNED row blocks automatic retries.
    }
    throw error;
  }
}
