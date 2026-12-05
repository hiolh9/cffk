import { and, desc, eq, gte } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { acctAccount } from "@/database/drizzle/schema-settlement";
import { sideShiftGasReservePolicy, sideShiftGasTopup } from "@/database/drizzle/schema-sideshift";
import { listDigitalAssetLedger } from "@/server/accounting/digital-assets";
import { resolveTransactionFxRate } from "@/server/accounting/fx";
import { PAYMEGATE_EVM_CHAINS } from "@/server/payment/paymegate-settlement";
import {
  canAutoFundSideShift,
  getEvmErc20Balance,
  getEvmNativeBalance,
  getConfiguredEvmGasReserveUnits,
  getTurnkeyEvmAutomationAssets,
} from "./evm-transfer";
import { planGasReserveTopup } from "./gas-reserve-policy";
import { createGasTopupIntent, attachGasTopupQuote, transitionGasTopup } from "./gas-topup-lifecycle";
import { createSideShiftFixedGasTopup } from "./sideshift";
import { isPublicIpAddress } from "./sideshift-auto-reload-policy";
import { getTurnkeyGasSourcePreflightStatus } from "./turnkey-gas-preflight";

const ACTIVE_TOPUP_STATUSES = [
  "PLANNED", "QUOTED", "SIGNING", "BROADCAST", "SOURCE_CONFIRMED",
  "SETTLING", "SETTLED", "RECONCILING", "PAUSED_MANUAL_REVIEW",
] as const;

function parseQuantity(value: string, decimals: number) {
  const match = /^(\d{1,24})(?:\.(\d+))?$/.exec(String(value ?? "").trim());
  if (!match || (match[2] ?? "").length > decimals && /[1-9]/.test((match[2] ?? "").slice(decimals))) return null;
  return BigInt(match[1]!) * (10n ** BigInt(decimals))
    + BigInt((match[2] ?? "").slice(0, decimals).padEnd(decimals, "0") || "0");
}

function formatQuantity(value: bigint, decimals: number) {
  const scale = 10n ** BigInt(decimals);
  const whole = value / scale;
  const fraction = (value % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

async function getNativeUsdPrice(marketPair: string) {
  const url = new URL("https://data-api.binance.vision/api/v3/ticker/price");
  url.searchParams.set("symbol", marketPair);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetch(url, {
      headers: { accept: "application/json" },
      redirect: "follow",
      signal: controller.signal,
    });
    if (!response.ok) throw new Error("SIDESHIFT_GAS_NATIVE_PRICE_UNAVAILABLE");
    const result = await response.json() as { price?: unknown };
    const price = Number(result.price);
    if (!Number.isFinite(price) || price <= 0) throw new Error("SIDESHIFT_GAS_NATIVE_PRICE_UNAVAILABLE");
    return price;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Five-minute gas reserve scanner. It is read-only by default. Creating a
 * funded quote requires three independent opt-ins: global transfer enabled,
 * gas auto-create enabled, and explicit acknowledgement that all relevant
 * Turnkey signer preflights passed. This module never signs or broadcasts.
 */
export async function scanSideShiftGasReserveDeficits(
  database: D1Database,
  runtime: Record<string, unknown>,
  now = new Date(),
  allowTaskCreation = true,
) {
  const db = createDrizzleDb(database);
  const policies = await db.select().from(sideShiftGasReservePolicy)
    .where(eq(sideShiftGasReservePolicy.enabled, true));
  if (!policies.length) {
    return { checked: 0, deficits: 0, eligible: 0, skipped: 0, errors: 0, networks: [] as Array<Record<string, unknown>> };
  }

  const walletAddress = String(runtime.PAYMEGATE_EVM_PAYOUT_ADDRESS ?? runtime.SIDESHIFT_REFUND_ADDRESS ?? "").trim();
  if (!/^0x[0-9a-f]{40}$/i.test(walletAddress)) {
    throw new Error("SIDESHIFT_GAS_SCAN_WALLET_INVALID");
  }
  const assets = getTurnkeyEvmAutomationAssets(runtime);
  const userIp = String(runtime.SIDESHIFT_AUTOMATION_USER_IP ?? "").trim();
  const autoCreateRequested = allowTaskCreation && (runtime.SIDESHIFT_GAS_AUTO_CREATE_ENABLED === true
    || String(runtime.SIDESHIFT_GAS_AUTO_CREATE_ENABLED ?? "").trim().toLowerCase() === "true");
  const signerPreflightAcknowledged = String(runtime.SIDESHIFT_GAS_SIGNER_PREFLIGHT_ACK ?? "")
    === "TURNKEY_ALL_NETWORK_SIGNER_PREFLIGHT_PASSED";
  const signerPreflightStatus = autoCreateRequested && signerPreflightAcknowledged
    ? await getTurnkeyGasSourcePreflightStatus(database, runtime, now)
    : { ready: false };
  const signerReadiness = autoCreateRequested && signerPreflightAcknowledged
    && signerPreflightStatus.ready && isPublicIpAddress(userIp)
    ? await canAutoFundSideShift(runtime, walletAddress)
    : { enabled: false, reason: "GAS_AUTO_CREATE_OR_SIGNER_PREFLIGHT_NOT_ACKNOWLEDGED" };
  const [ledger, accounts] = await Promise.all([
    listDigitalAssetLedger(database),
    db.select().from(acctAccount).where(and(
      eq(acctAccount.accountType, "DIGITAL_ASSET"),
      eq(acctAccount.providerKey, "PAYMEGATE"),
      eq(acctAccount.custodianKey, "TURNKEY"),
      eq(acctAccount.isActive, true),
    )),
  ]);
  const fx = await resolveTransactionFxRate(database, "USD", now.getTime());
  const dailyStart = new Date(now);
  dailyStart.setUTCHours(0, 0, 0, 0);
  const networks: Array<Record<string, unknown>> = [];
  let deficits = 0;
  let eligible = 0;
  let skipped = 0;
  let errors = 0;

  for (const policy of policies) {
    const network = policy.network.trim().toUpperCase();
    const chain = PAYMEGATE_EVM_CHAINS.find((item) => item.network === network);
    if (!chain?.nativeAsset || chain.nativeAsset.symbol !== policy.gasAssetSymbol) {
      errors += 1;
      networks.push({ network, status: "ERROR", reason: "GAS_RESERVE_POLICY_NETWORK_MISMATCH" });
      continue;
    }
    try {
      getConfiguredEvmGasReserveUnits(runtime, network);
      const globalGasFeeCap = Number(runtime.SIDESHIFT_AUTO_MAX_GAS_FEE_MYR ?? 0);
      if (!Number.isFinite(globalGasFeeCap) || globalGasFeeCap <= 0) {
        throw new Error("SIDESHIFT_AUTO_MAX_GAS_FEE_MYR_REQUIRED");
      }
      const gasAccount = accounts.find((item) =>
        item.network?.toUpperCase() === network
        && item.assetSymbol?.toUpperCase() === chain.nativeAsset!.symbol
        && !item.tokenContractAddress
        && item.walletAddress?.toLowerCase() === walletAddress.toLowerCase(),
      );
      const gasLedger = ledger.accounts.find((item) => item.accountId === gasAccount?.accountId);
      if (!gasAccount || !gasLedger) throw new Error("SIDESHIFT_GAS_LEDGER_ACCOUNT_MISSING");

      const [onChainBalance, nativeUsdPrice, topups, gasAccountLock] = await Promise.all([
        getEvmNativeBalance(runtime, network, walletAddress),
        getNativeUsdPrice(chain.nativeAsset.marketPair),
        db.select().from(sideShiftGasTopup)
          .where(and(eq(sideShiftGasTopup.network, network), gte(sideShiftGasTopup.createdAt, new Date(now.getTime() - 30 * 86_400_000))))
          .orderBy(desc(sideShiftGasTopup.createdAt)).limit(100),
        database.prepare("SELECT sourceAccountId FROM sideShiftSourceAccountLock WHERE sourceAccountId = ? LIMIT 1")
          .bind(gasAccount.accountId).first(),
      ]);
      const active = topups.some((row) => (ACTIVE_TOPUP_STATUSES as readonly string[]).includes(row.status));
      const lastTerminal = topups.find((row) => ["COMPLETED", "FAILED", "EXPIRED"].includes(row.status));
      const lastTerminalAt = lastTerminal?.completedAt ?? lastTerminal?.updatedAt;
      const cooldownActive = Boolean(lastTerminalAt
        && lastTerminalAt.getTime() + policy.cooldownMinutes * 60_000 > now.getTime());
      const dailySpentMinor = topups
        .filter((row) => row.createdAt.getTime() >= dailyStart.getTime()
          && !["FAILED", "EXPIRED"].includes(row.status))
        .reduce((sum, row) => sum + (row.quotedSourceCostMyrMinor ?? (
          ["PLANNED", "QUOTED", "SIGNING", "BROADCAST", "SOURCE_CONFIRMED", "SETTLING", "SETTLED", "RECONCILING", "PAUSED_MANUAL_REVIEW"].includes(row.status)
            ? row.maximumSourceCostMyrMinor : 0
        )), 0);
      const maxDailyMinor = policy.maxDailyTopupMyrMinor;
      const dailyRemainingMyr = Math.max(0, maxDailyMinor - dailySpentMinor) / 100;
      const reservePlan = planGasReserveTopup({
        enabled: policy.enabled,
        minimumReserveQuantity: policy.minimumReserveQuantity,
        targetReserveQuantity: policy.targetReserveQuantity,
        onChainBalance,
        ledgerBalance: String(gasLedger.balanceQuantity ?? "0"),
        nativeAssetMyrPrice: nativeUsdPrice * fx.rate,
        maxTopupMyr: policy.maxTopupMyrMinor / 100,
        dailyRemainingMyr,
        cooldownActive,
        hasActiveTopup: active || Boolean(gasAccountLock),
      });
      const networkGasFeeCap = Number(policy.maximumGasFeeMyr ?? 0);
      const plan = Number.isFinite(networkGasFeeCap) && networkGasFeeCap > 0
        ? reservePlan
        : {
          eligible: false as const,
          reason: "GAS_TOPUP_NETWORK_FEE_CAP_REQUIRED",
          spendableQuantity: reservePlan.spendableQuantity,
        };
      if (plan.eligible) deficits += 1;
      else skipped += 1;

      const sourceCandidates: Array<Record<string, unknown>> = [];
      if (plan.eligible) {
        for (const asset of assets.filter((item) => item.network === network)) {
          const account = accounts.find((item) =>
            item.network?.toUpperCase() === network
            && item.assetSymbol?.toUpperCase() === asset.assetSymbol
            && item.tokenContractAddress?.toLowerCase() === asset.tokenContractAddress.toLowerCase()
            && item.walletAddress?.toLowerCase() === walletAddress.toLowerCase(),
          );
          const sourceLedger = ledger.accounts.find((item) => item.accountId === account?.accountId);
          if (!account || !sourceLedger) continue;
          const token = chain.stablecoins.find((item) =>
            item.symbol === asset.assetSymbol && item.contract.toLowerCase() === asset.tokenContractAddress.toLowerCase(),
          );
          if (!token) continue;
          const [chainQuantity, locked] = await Promise.all([
            getEvmErc20Balance(runtime, network, token.symbol, token.contract, walletAddress),
            database.prepare("SELECT sourceAccountId FROM sideShiftSourceAccountLock WHERE sourceAccountId = ? LIMIT 1")
              .bind(account.accountId).first(),
          ]);
          if (locked) continue;
          const chainUnits = parseQuantity(chainQuantity, token.decimals);
          const ledgerUnits = parseQuantity(String(sourceLedger.balanceQuantity ?? "0"), token.decimals);
          if (chainUnits === null || ledgerUnits === null) continue;
          const availableUnits = chainUnits < ledgerUnits ? chainUnits : ledgerUnits;
          if (availableUnits <= 0n) continue;
          sourceCandidates.push({
            accountId: account.accountId,
            assetSymbol: token.symbol,
            tokenContractAddress: token.contract,
            decimals: token.decimals,
            chainBalance: chainQuantity,
            ledgerBalance: String(sourceLedger.balanceQuantity),
            availableBalance: formatQuantity(availableUnits, token.decimals),
          });
        }
      }
      sourceCandidates.sort((a, b) => {
        const priority = (symbol: unknown) => symbol === "USDC" ? 0 : symbol === "USDT" ? 1 : 2;
        return priority(a.assetSymbol) - priority(b.assetSymbol);
      });
      let createdTopupId: string | null = null;
      if (plan.eligible && sourceCandidates.length && autoCreateRequested
        && signerPreflightAcknowledged && signerReadiness.enabled && isPublicIpAddress(userIp)) {
        const selected = sourceCandidates[0]!;
        const topupIntent = await createGasTopupIntent(database, {
          idempotencyKey: `GAS:${network}:${Math.floor(now.getTime() / 300_000)}`,
          network,
          gasAssetSymbol: chain.nativeAsset.symbol,
          gasAccountId: gasAccount.accountId,
          walletAddress,
          sourceAssetSymbol: String(selected.assetSymbol),
          sourceTokenContractAddress: String(selected.tokenContractAddress),
          sourceAccountId: String(selected.accountId),
          expectedGasAmount: plan.topupQuantity,
          maximumSourceCostMyrMinor: policy.maxTopupMyrMinor,
        }, now);
        if (topupIntent.created) {
          try {
            const fixed = await createSideShiftFixedGasTopup(runtime, {
              source: {
                accountId: String(selected.accountId),
                assetSymbol: String(selected.assetSymbol),
                network,
                tokenContractAddress: String(selected.tokenContractAddress),
                maxDepositAmount: String(selected.availableBalance),
                expectedDecimals: Number(selected.decimals),
              },
              gasNetwork: network,
              gasAssetSymbol: chain.nativeAsset.symbol,
              gasAmount: plan.topupQuantity,
              walletAddress,
              userIp,
              externalId: `GAS${topupIntent.row.topupId.replace(/-/g, "")}`,
            });
            const quotedSourceCostMyrMinor = Math.ceil(Number(fixed.quote.depositAmount) * fx.rate * 100 * 1.02);
            if (!Number.isSafeInteger(quotedSourceCostMyrMinor) || quotedSourceCostMyrMinor <= 0) {
              throw new Error("GAS_TOPUP_QUOTED_SOURCE_COST_INVALID");
            }
            await attachGasTopupQuote(database, topupIntent.row.topupId, {
              quoteId: fixed.quote.id,
              quoteExpiresAt: new Date(fixed.quote.expiresAt),
              shiftId: fixed.shift.id,
              depositAddress: fixed.shift.depositAddress,
              depositAmount: fixed.quote.depositAmount,
              sourceDecimals: fixed.route.sourceDecimals,
              quotedSourceCostMyrMinor,
              destinationBalanceBefore: onChainBalance,
            }, now);
            createdTopupId = topupIntent.row.topupId;
          } catch (cause) {
            const [latest] = await db.select().from(sideShiftGasTopup)
              .where(eq(sideShiftGasTopup.topupId, topupIntent.row.topupId)).limit(1);
            if (latest && ["PLANNED", "QUOTED"].includes(latest.status)) {
              await transitionGasTopup(database, latest.topupId, "PAUSED_MANUAL_REVIEW", {
                failureCode: "GAS_TOPUP_QUOTE_CREATION_REQUIRES_REVIEW",
                operatorNote: "Quote/shift creation or persistence did not complete cleanly. Do not retry automatically; inspect SideShift using the persisted top-up ID before releasing this network lock.",
              }, now);
            }
            throw cause;
          }
        }
      }
      if (plan.eligible && sourceCandidates.length) eligible += 1;
      else if (plan.eligible) skipped += 1;
      networks.push({
        network,
        gasAssetSymbol: chain.nativeAsset.symbol,
        gasAccountId: gasAccount.accountId,
        onChainBalance,
        ledgerBalance: String(gasLedger.balanceQuantity),
        nativeAssetMyrPrice: Math.round(nativeUsdPrice * fx.rate * 100) / 100,
        dailySpentMyr: dailySpentMinor / 100,
        dailyRemainingMyr,
        cooldownActive,
        hasActiveTopup: active || Boolean(gasAccountLock),
        gasAccountLocked: Boolean(gasAccountLock),
        plan,
        sourceCandidates,
        createdTopupId,
        autoCreateEnabled: autoCreateRequested && signerPreflightAcknowledged && signerReadiness.enabled,
        status: createdTopupId ? "TOPUP_QUOTED" : plan.eligible && sourceCandidates.length ? "DEFICIT_WITH_FUNDED_SOURCE" : plan.eligible ? "DEFICIT_NO_FUNDED_SOURCE" : "NO_TOPUP_REQUIRED",
      });
    } catch (cause) {
      errors += 1;
      networks.push({
        network,
        status: "ERROR",
        reason: cause instanceof Error ? cause.message : "SIDESHIFT_GAS_SCAN_FAILED",
      });
    }
  }

  return { checked: policies.length, deficits, eligible, skipped, errors, networks };
}
