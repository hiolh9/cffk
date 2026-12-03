import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { supplierAccount } from "@/database/drizzle/schema-tables-b2";
import { acctAccount } from "@/database/drizzle/schema-settlement";
import { sideShiftAutoReloadClaim, sideShiftAutoReloadPolicy, sideShiftSupplierReload } from "@/database/drizzle/schema-sideshift";
import { listDigitalAssetLedger } from "@/server/accounting/digital-assets";
import { resolveTransactionFxRate, round2 } from "@/server/accounting/fx";
import { writeAuditLog } from "@/server/accounting/audit";
import { PAYMEGATE_EVM_CHAINS } from "@/server/payment/paymegate-settlement";
import { createSupplierAdapterFromAccount } from "./providers/factory";
import { MoogoldAdapter } from "./providers/moogold";
import { canAutoFundSideShift, submitSideShiftEvmDeposit } from "./evm-transfer";
import { createSideShiftFixedReload, getSideShiftConfig, isSideShiftConfigured } from "./sideshift";
import { planSideShiftAutoReload } from "./sideshift-auto-reload-policy";

const ACTIVE_RELOAD_STATUSES = ["WAITING_DEPOSIT", "PENDING", "PROCESSING", "REVIEW", "SETTLING", "SETTLED_PENDING_CONFIRMATION", "RECONCILING", "REFUNDING"] as const;
const ACTIVE_CLAIM_STATUSES = ["CLAIMED", "CREATED", "BROADCAST", "BROADCAST_UNKNOWN", "SIGNING", "MANUAL_REQUIRED", "PAYMENT_CONFIRMED"] as const;

type AutoReloadResult = { triggered: number; skipped?: string; failed?: boolean; errorCode?: string; reloadId?: string; claimId?: string; transferStatus?: string };

function isIpAddress(value: string) {
  const ip = value.trim();
  if (ip.includes(".")) {
    const parts = ip.split(".");
    return parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255);
  }
  return ip.includes(":") && /^[0-9a-f:]+$/i.test(ip);
}

function businessDateMyr(now: Date) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

function parseMinor(value: unknown) {
  const raw = String(value ?? "");
  if (!/^(?:0|[1-9]\d*)$/.test(raw)) return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export async function processSideShiftAutoMooGoldReload(database: D1Database, runtime: Record<string, unknown>, now = new Date()): Promise<AutoReloadResult> {
  const db = createDrizzleDb(database);
  const [policy] = await db.select().from(sideShiftAutoReloadPolicy)
    .where(eq(sideShiftAutoReloadPolicy.policyId, "moogold")).limit(1);
  if (!policy?.enabled) return { triggered: 0, skipped: "DISABLED" };
  if (!policy.updatedBy) return { triggered: 0, skipped: "POLICY_ACTOR_MISSING" };
  const payoutWallet = String(runtime.PAYMEGATE_EVM_PAYOUT_ADDRESS ?? runtime.SIDESHIFT_REFUND_ADDRESS ?? "").trim();
  const userIp = String(runtime.SIDESHIFT_AUTOMATION_USER_IP ?? "").trim();
  if (!isSideShiftConfigured(runtime) || !/^0x[0-9a-f]{40}$/i.test(payoutWallet) || !isIpAddress(userIp)) {
    return { triggered: 0, skipped: "AUTOMATION_CONFIGURATION_INCOMPLETE" as const };
  }
  const readiness = await canAutoFundSideShift(runtime, payoutWallet);
  if (!readiness.enabled) return { triggered: 0, skipped: readiness.reason || "TURNKEY_NOT_READY" };
  const [account] = await db.select().from(supplierAccount).where(and(
    eq(supplierAccount.provider, "moogold"),
    eq(supplierAccount.enabled, true),
  )).orderBy(desc(supplierAccount.updatedAt)).limit(1);
  if (!account || account.currency.toUpperCase() !== "MYR") return { triggered: 0, skipped: "MOOGOLD_MYR_ACCOUNT_NOT_FOUND" };
  const adapter = await createSupplierAdapterFromAccount(account);
  if (!(adapter instanceof MoogoldAdapter)) return { triggered: 0, skipped: "MOOGOLD_ADAPTER_REQUIRED" };
  const before = await adapter.testConnection();
  if (before.balance.currency.toUpperCase() !== "MYR") return { triggered: 0, skipped: "MOOGOLD_BALANCE_CURRENCY_NOT_MYR" };
  const currentBalanceMinor = parseMinor(before.balance.amountMinor);
  if (currentBalanceMinor === null) return { triggered: 0, skipped: "MOOGOLD_BALANCE_INVALID" };

  const fx = await resolveTransactionFxRate(database, "USD", now.getTime());
  const maximumRate = Number(policy.maximumUsdtMyrRate);
  if (!Number.isFinite(maximumRate) || maximumRate <= 0 || fx.rate > maximumRate) {
    return { triggered: 0, skipped: "USDT_MYR_RATE_ABOVE_CONFIGURED_CEILING" };
  }
  const businessDate = businessDateMyr(now);
  const [latestClaim] = await db.select().from(sideShiftAutoReloadClaim)
    .where(eq(sideShiftAutoReloadClaim.supplierAccountId, account.id))
    .orderBy(desc(sideShiftAutoReloadClaim.createdAt)).limit(1);
  const claimsToday = await db.select().from(sideShiftAutoReloadClaim).where(and(
    eq(sideShiftAutoReloadClaim.supplierAccountId, account.id),
    eq(sideShiftAutoReloadClaim.businessDate, businessDate),
    ne(sideShiftAutoReloadClaim.status, "FAILED"),
    ne(sideShiftAutoReloadClaim.status, "CANCELLED"),
  ));
  const dailyCommittedMinor = claimsToday.reduce((sum, claim) => sum + claim.requestedMyrMinor, 0);
  const activeClaim = claimsToday.some((claim) => ACTIVE_CLAIM_STATUSES.includes(claim.status as typeof ACTIVE_CLAIM_STATUSES[number]));
  const [activeReload] = await db.select({ reloadId: sideShiftSupplierReload.reloadId }).from(sideShiftSupplierReload).where(and(
    eq(sideShiftSupplierReload.supplierAccountId, account.id),
    inArray(sideShiftSupplierReload.status, [...ACTIVE_RELOAD_STATUSES]),
  )).limit(1);
  const plan = planSideShiftAutoReload({
    policy: {
      enabled: Boolean(policy.enabled),
      minimumBalanceMinor: policy.minimumBalanceMinor,
      targetBalanceMinor: policy.targetBalanceMinor,
      maxReloadMinor: policy.maxReloadMinor,
      maxDailyReloadMinor: policy.maxDailyReloadMinor,
      cooldownMinutes: policy.cooldownMinutes,
      maximumUsdtMyrRate: maximumRate,
    },
    currentBalanceMinor,
    dailyCommittedMinor,
    lastClaimAt: latestClaim?.createdAt.getTime() ?? null,
    now: now.getTime(),
    hasActiveClaim: activeClaim || Boolean(activeReload),
  });
  if (!plan.eligible) return { triggered: 0, skipped: plan.reason };

  const walletAssetRows = await db.select().from(acctAccount).where(and(
      eq(acctAccount.accountType, "DIGITAL_ASSET"),
      eq(acctAccount.isActive, true),
    ));
  const payoutWalletAssetRows = walletAssetRows.filter((row) => row.walletAddress?.toLowerCase() === payoutWallet.toLowerCase());
  const sourceAssetAccounts = payoutWalletAssetRows.filter((row) => {
      if (row.providerKey !== "PAYMEGATE" || !row.assetSymbol || !["USDC", "USDT"].includes(row.assetSymbol.toUpperCase())) return false;
      if (!row.network || !row.tokenContractAddress) return false;
      const chain = PAYMEGATE_EVM_CHAINS.find((item) => item.network === row.network!.toUpperCase());
      return Boolean(chain?.stablecoins.some((token) => token.symbol === row.assetSymbol!.toUpperCase()
        && token.contract.toLowerCase() === row.tokenContractAddress!.toLowerCase()));
    });
  const ledger = await listDigitalAssetLedger(database);
  const sourceCandidates = sourceAssetAccounts.flatMap((row) => {
      const sourceLedger = ledger.accounts.find((item) => item.accountId === row.accountId);
      const sourceQuantity = String(sourceLedger?.balanceQuantity ?? "0");
      if (!sourceLedger || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(sourceQuantity) || !/[1-9]/.test(sourceQuantity)) return [];
      const chain = PAYMEGATE_EVM_CHAINS.find((item) => item.network === row.network!.toUpperCase());
      if (!chain?.nativeAsset) return [];
      const gasAccount = payoutWalletAssetRows.find((item) => item.network?.toUpperCase() === chain.network
        && item.assetSymbol?.toUpperCase() === chain.nativeAsset!.symbol && item.accountId !== row.accountId);
      const gasLedger = gasAccount ? ledger.accounts.find((item) => item.accountId === gasAccount.accountId) : null;
      const gasQuantity = String(gasLedger?.balanceQuantity ?? "0");
      if (!gasLedger || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(gasQuantity) || !/[1-9]/.test(gasQuantity)) return [];
      return [{
        accountId: row.accountId,
        assetSymbol: row.assetSymbol!,
        network: row.network!,
        tokenContractAddress: row.tokenContractAddress,
        maxDepositAmount: sourceQuantity,
      }];
    });
  if (!sourceCandidates.length) return { triggered: 0, skipped: "SIDESHIFT_NO_FUNDED_STABLECOIN_SOURCE_WITH_GAS" };

  const claimId = "SSAR-" + crypto.randomUUID();
  const idempotencyKey = "MOOGOLD:" + account.id + ":" + businessDate + ":" + currentBalanceMinor + ":" + plan.requestedMyrMinor;
  const claim = await database.prepare(`
    INSERT INTO sideShiftAutoReloadClaim
      (claimId, supplierAccountId, businessDate, idempotencyKey, requestedMyrMinor, requestedUsdt, status, createdAt, updatedAt)
    SELECT ?, ?, ?, ?, ?, ?, 'CLAIMED', ?, ?
    WHERE
      COALESCE((
        SELECT SUM(requestedMyrMinor) FROM sideShiftAutoReloadClaim
        WHERE supplierAccountId = ? AND businessDate = ? AND status NOT IN ('FAILED', 'CANCELLED')
      ), 0) + ? <= ?
      AND NOT EXISTS (
        SELECT 1 FROM sideShiftAutoReloadClaim
        WHERE supplierAccountId = ? AND status IN ('CLAIMED', 'CREATED', 'BROADCAST', 'BROADCAST_UNKNOWN', 'SIGNING', 'MANUAL_REQUIRED', 'PAYMENT_CONFIRMED')
      )
      AND NOT EXISTS (
        SELECT 1 FROM sideShiftSupplierReload
        WHERE supplierAccountId = ? AND status IN ('WAITING_DEPOSIT', 'PENDING', 'PROCESSING', 'REVIEW', 'SETTLING', 'SETTLED_PENDING_CONFIRMATION', 'RECONCILING', 'REFUNDING')
      )
    ON CONFLICT(idempotencyKey) DO NOTHING
  `).bind(
    claimId, account.id, businessDate, idempotencyKey, plan.requestedMyrMinor, plan.requestedUsdt, now.getTime(), now.getTime(),
    account.id, businessDate, plan.requestedMyrMinor, policy.maxDailyReloadMinor,
    account.id, account.id,
  ).run();
  if ((claim.meta?.changes ?? 0) !== 1) return { triggered: 0, skipped: "AUTO_RELOAD_BUDGET_OR_IDEMPOTENCY_CLAIMED" };

  let reloadId = "SSR-" + crypto.randomUUID();
  let moogoldOrderId: string | null = null;
  let moogoldReload: { orderId: string; paymentAddress: string; amount: string; walletCurrency: string; requestedAmount: string } | null = null;
  try {


    moogoldReload = await adapter.reloadBalance(plan.requestedUsdt);
    moogoldOrderId = moogoldReload.orderId;
    const sideShiftConfig = getSideShiftConfig(runtime);
    const { quote, shift, route, sourceAccountId } = await createSideShiftFixedReload(runtime, {
      settleAmount: moogoldReload.requestedAmount,
      settleAddress: moogoldReload.paymentAddress,
      userIp,
      externalId: reloadId,
      sourceCandidates,
    });
    const sourceAccount = sourceAssetAccounts.find((row) => row.accountId === sourceAccountId);
    if (!sourceAccount) throw new Error("SIDESHIFT_SELECTED_SOURCE_ACCOUNT_MISSING");
    const nowDate = new Date(now);
    const estimatedCreditMyr = round2(Number(moogoldReload.requestedAmount) * fx.rate);
    await db.insert(sideShiftSupplierReload).values({
      reloadId,
      supplierAccountId: account.id,
      moogoldOrderId: moogoldReload.orderId,
      moogoldPaymentAddress: moogoldReload.paymentAddress,
      moogoldAmount: moogoldReload.amount,
      walletCurrency: moogoldReload.walletCurrency,
      depositAssetAccountId: sourceAccount.accountId,
      depositCoin: route.depositAssetSymbol,
      depositNetwork: route.depositNetwork,
      depositTokenContractAddress: route.depositTokenContractAddress,
      depositAssetDecimals: route.depositDecimals,
      walletTransferStatus: "NOT_SENT",
      shiftId: shift.id,
      quoteId: quote.id,
      status: shift.status === "waiting" ? "WAITING_DEPOSIT" : "PENDING",
      sideShiftStatus: shift.status,
      depositAddress: shift.depositAddress,
      depositAmount: shift.depositAmount,
      settleAmount: shift.settleAmount ?? moogoldReload.requestedAmount,
      rate: shift.rate,
      expiresAt: new Date(shift.expiresAt),
      depositHash: shift.depositHash ?? null,
      settleHash: shift.settleHash ?? null,
      refundAddress: sideShiftConfig.refundAddress,
      supplierBalanceBeforeMinor: before.balance.amountMinor,
      estimatedCreditMyr,
      fxRateToMyr: fx.rate,
      createdAt: nowDate,
      updatedAt: nowDate,
      notes: "Automatic MooGold replenishment from approved MYR threshold policy; conservative FX ceiling and daily budget claim applied.",
    });
    let transferStatus = "MANUAL_REQUIRED";
    let transferError: string | null = null;
    try {
      const transfer = await submitSideShiftEvmDeposit(database, runtime, reloadId, nowDate);
      transferStatus = transfer.status;
      transferError = transfer.reason ?? null;
    } catch (cause) {
      transferError = cause instanceof Error ? cause.message : "SIDESHIFT_AUTO_TRANSFER_FAILED";
      await db.update(sideShiftSupplierReload).set({
        walletTransferStatus: "MANUAL_REQUIRED",
        walletTransferErrorCode: transferError.slice(0, 240),
        updatedAt: new Date(),
      }).where(eq(sideShiftSupplierReload.reloadId, reloadId));
    }
    await db.update(sideShiftAutoReloadClaim).set({
      status: ["BROADCAST", "CONFIRMED"].includes(transferStatus) ? "BROADCAST" : transferStatus === "BROADCAST_UNKNOWN" ? "BROADCAST_UNKNOWN" : transferStatus === "SIGNING" ? "SIGNING" : "MANUAL_REQUIRED",
      reloadId,
      requestedUsdt: moogoldReload.requestedAmount,
      errorCode: transferError,
      updatedAt: new Date(),
    }).where(eq(sideShiftAutoReloadClaim.claimId, claimId));
    await writeAuditLog(database, {
      actorUserId: policy.updatedBy,
      action: "SIDESHIFT_MOOGOLD_AUTO_RELOAD_CREATED",
      entityType: "sideShiftSupplierReload",
      entityId: reloadId,
      after: { claimId, requestedMyrMinor: plan.requestedMyrMinor, requestedUsdt: moogoldReload.requestedAmount, shiftId: shift.id, sourceAccountId, transferStatus },
      note: "Opt-in MYR threshold policy created a fixed SideShift reload under the configured single/daily caps and cooldown.",
    });
    return { triggered: 1, reloadId, claimId, transferStatus };
  } catch (cause) {
    const errorCode = cause instanceof Error ? cause.message.slice(0, 240) : "SIDESHIFT_AUTO_RELOAD_FAILED";
    await db.update(sideShiftAutoReloadClaim).set({ status: "FAILED", errorCode, updatedAt: new Date() })
      .where(eq(sideShiftAutoReloadClaim.claimId, claimId));
    if (moogoldOrderId && moogoldReload) {
      await db.insert(sideShiftSupplierReload).values({
        reloadId,
        supplierAccountId: account.id,
        moogoldOrderId,
        moogoldPaymentAddress: moogoldReload.paymentAddress,
        moogoldAmount: moogoldReload.amount,
        walletCurrency: moogoldReload.walletCurrency,
        status: "FAILED",
        errorCode,
        createdAt: now,
        updatedAt: now,
        notes: "MooGold reload request may exist, but fixed SideShift creation failed. Do not send funds to any address.",
      }).onConflictDoNothing();
    }
    await writeAuditLog(database, {
      actorUserId: policy.updatedBy,
      action: "SIDESHIFT_MOOGOLD_AUTO_RELOAD_FAILED",
      entityType: "sideShiftAutoReloadClaim",
      entityId: claimId,
      after: { reloadId, moogoldOrderId, errorCode },
      note: "Automatic reload failed closed; no wallet transfer was authorized by this execution.",
    });
    return { triggered: 0, failed: true, errorCode };
  }
}
