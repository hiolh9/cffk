import { and, desc, eq, inArray, lt } from "drizzle-orm";
import { telefuncAction } from "@/server/telefunc-action";
import { appError, errorCode } from "@/lib/app-error";
import { requireAdmin, requireAdminSecure } from "@/server/telefunc-context";
import { assertStepUp } from "@/server/security/step-up";
import { writeAuditLog } from "@/server/accounting/audit";
import { supplierAccount } from "@/database/drizzle/schema-tables-b2";
import { acctAccount } from "@/database/drizzle/schema-settlement";
import { sideShiftAutoReloadClaim, sideShiftAutoReloadPolicy, sideShiftGasReservePolicy, sideShiftGasTopup, sideShiftSupplierReload } from "@/database/drizzle/schema-sideshift";
import { acctDigitalAssetEvent } from "@/database/drizzle/schema-digital-assets";
import { createSupplierAdapterFromAccount } from "./providers/factory";
import { MoogoldAdapter } from "./providers/moogold";
import { createDigitalAssetEvent, listDigitalAssetLedger } from "@/server/accounting/digital-assets";
import { resolveTransactionFxRate, round2 } from "@/server/accounting/fx";
import { checkSideShiftPermissions, createSideShiftFixedReload, getSideShiftConfig, getSideShiftShift, isSideShiftConfigured } from "./sideshift";
import { canAutoFundSideShift, getNativeEvmFundingCapacity, getTurnkeyEvmAutomationAssets, getTurnkeyEvmNativeAutomationAssets, submitSideShiftEvmDeposit, testTurnkeyBaseUsdcSigner, testTurnkeyEvmAssetSigner } from "./evm-transfer";
import { PAYMEGATE_EVM_CHAINS } from "@/server/payment/paymegate-settlement";
import { isPublicIpAddress, requiresOperatorAcknowledgementAfterTurnkeySubmitRejection, validateSideShiftAutoReloadPolicy } from "./sideshift-auto-reload-policy";
import { verifyMooGoldTronUsdtSettlement } from "./tron-settlement";
import { scanSideShiftGasReserveDeficits } from "./sideshift-gas-reserve-scan";
import { getTurnkeyGasSourcePreflightStatus } from "./turnkey-gas-preflight";

const ACTIVE_STATUSES = ["WAITING_DEPOSIT", "PENDING", "PROCESSING", "REVIEW", "SETTLING", "SETTLED_PENDING_CONFIRMATION", "RECONCILING", "REFUNDING"] as const;

function safeTurnkeyPreflightError(cause: unknown) {
  const raw = cause instanceof Error ? cause.message : String(cause ?? "UNKNOWN_ERROR");
  const sanitize = (value: string, max: number) => value
    .replace(/https?:\/\/[^\s"'<>]+/gi, "[url]")
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[ip]")
    .replace(/0x[0-9a-f]{40,}/gi, "[hex]")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[^a-zA-Z0-9 _.:/()\-]/g, "")
    .slice(0, max);
  const clean = sanitize(raw, 240);
  const code = clean.match(/^([A-Z][A-Z0-9_:-]{2,79})/)?.[1]
    ?? (cause instanceof Error && cause.name === "AbortError" ? "REQUEST_TIMEOUT"
      : cause instanceof TypeError ? "REQUEST_TYPE_ERROR" : "REQUEST_FAILED");
  return { errorCode: code, errorDetail: clean || code };
}


function safeReloadRow(row: typeof sideShiftSupplierReload.$inferSelect) {
  return {
    reloadId: row.reloadId,
    supplierAccountId: row.supplierAccountId,
    moogoldOrderId: row.moogoldOrderId,
    moogoldPaymentAddress: row.moogoldPaymentAddress,
    moogoldAmount: row.moogoldAmount,
    walletCurrency: row.walletCurrency,
    depositAssetAccountId: row.depositAssetAccountId,
    depositCoin: row.depositCoin,
    depositNetwork: row.depositNetwork,
    depositTokenContractAddress: row.depositTokenContractAddress,
    depositAssetDecimals: row.depositAssetDecimals,
    walletTransferAttemptedAt: row.walletTransferAttemptedAt?.toISOString() ?? null,
    walletTransferErrorCode: row.walletTransferErrorCode,
    walletTransferHash: row.walletTransferHash,
    walletTransferStatus: row.walletTransferStatus,
    walletTransferFeeQuantity: row.walletTransferFeeQuantity,
    walletTransferFeeAsset: row.walletTransferFeeAsset,
    walletTransferFeeMyr: row.walletTransferFeeMyr,
    sourceAssetCostMyr: row.sourceAssetCostMyr,
    supplierCreditStatus: row.supplierCreditStatus,
    supplierCreditAttemptedAt: row.supplierCreditAttemptedAt?.toISOString() ?? null,
    supplierCreditConfirmedAt: row.supplierCreditConfirmedAt?.toISOString() ?? null,
    supplierCreditTxHash: row.supplierCreditTxHash,
    shiftId: row.shiftId,
    status: row.status,
    sideShiftStatus: row.sideShiftStatus,
    depositAddress: row.depositAddress,
    depositAmount: row.depositAmount,
    settleAmount: row.settleAmount,
    rate: row.rate,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    depositHash: row.depositHash,
    settleHash: row.settleHash,
    supplierBalanceBeforeMinor: row.supplierBalanceBeforeMinor,
    supplierBalanceAfterMinor: row.supplierBalanceAfterMinor,
    estimatedCreditMyr: row.estimatedCreditMyr,
    fxRateToMyr: row.fxRateToMyr,
    lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
    errorCode: row.errorCode,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
  };
}

export const onGetSideShiftAutoReloadPolicy = telefuncAction(async () => {
  const { db } = requireAdmin();
  const [policy] = await db.select().from(sideShiftAutoReloadPolicy)
    .where(eq(sideShiftAutoReloadPolicy.policyId, "moogold")).limit(1);
  const pendingSupplierSubmissions = await db.select({
    claimId: sideShiftAutoReloadClaim.claimId,
    requestedMyrMinor: sideShiftAutoReloadClaim.requestedMyrMinor,
    requestedUsdt: sideShiftAutoReloadClaim.requestedUsdt,
    createdAt: sideShiftAutoReloadClaim.createdAt,
    errorCode: sideShiftAutoReloadClaim.errorCode,
  }).from(sideShiftAutoReloadClaim).where(eq(sideShiftAutoReloadClaim.status, "SUPPLIER_SUBMISSION_UNKNOWN"))
    .orderBy(desc(sideShiftAutoReloadClaim.createdAt)).limit(10);
  const enabledMooGoldAccounts = await db.select({ id: supplierAccount.id }).from(supplierAccount).where(and(
    eq(supplierAccount.provider, "moogold"),
    eq(supplierAccount.enabled, true),
  ));
  const [latestClaim] = enabledMooGoldAccounts.length === 1
    ? await db.select().from(sideShiftAutoReloadClaim)
      .where(eq(sideShiftAutoReloadClaim.supplierAccountId, enabledMooGoldAccounts[0]!.id))
      .orderBy(desc(sideShiftAutoReloadClaim.createdAt)).limit(1)
    : [undefined];
  const latestClaimReloadRows = latestClaim?.reloadId
    ? await db.select({ walletTransferAttemptedAt: sideShiftSupplierReload.walletTransferAttemptedAt })
      .from(sideShiftSupplierReload)
      .where(eq(sideShiftSupplierReload.reloadId, latestClaim.reloadId))
      .limit(1)
    : [];
  const turnkeyRejectionHold = requiresOperatorAcknowledgementAfterTurnkeySubmitRejection({
    latestClaimStatus: latestClaim?.status ?? null,
    latestClaimErrorCode: latestClaim?.errorCode ?? null,
    latestSigningAttemptAt: latestClaimReloadRows[0]?.walletTransferAttemptedAt ?? null,
    policyUpdatedAt: policy?.updatedAt ?? null,
  });
  return {
    ...(policy ?? {
      policyId: "moogold",
      enabled: false,
      minimumBalanceMinor: 0,
      targetBalanceMinor: 0,
      maxReloadMinor: 0,
      maxDailyReloadMinor: 0,
      cooldownMinutes: 1440,
      maximumUsdtMyrRate: null,
      updatedBy: null,
    }),
    pendingSupplierSubmissions: pendingSupplierSubmissions.map((claim) => ({
      ...claim,
      createdAt: claim.createdAt.toISOString(),
    })),
    turnkeyRejectionHold,
    turnkeyRejectionErrorCode: turnkeyRejectionHold ? latestClaim?.errorCode ?? null : null,
  };
});

export const onResolveUnknownMooGoldReloadSubmission = telefuncAction(async (input: { claimId: string; confirmation: string; reason: string }) => {
  const { database, adminUserId } = await requireAdminSecure();
  await assertStepUp(database, adminUserId);
  const claimId = String(input?.claimId ?? "").trim();
  const confirmation = String(input?.confirmation ?? "").trim();
  const reason = String(input?.reason ?? "").trim();
  if (!/^(?:SSAR|SSMC)-[A-Za-z0-9-]{8,80}$/.test(claimId)
    || confirmation !== "MOO_GOLD_ORDER_NOT_FOUND"
    || reason.length < 12 || reason.length > 500) appError("SIDESHIFT_UNKNOWN_SUBMISSION_RESOLUTION_INVALID");
  const now = new Date();
  const cutoff = new Date(now.getTime() - 10 * 60_000);
  const result = await database.prepare(
    "UPDATE sideShiftAutoReloadClaim SET status = ?, errorCode = ?, updatedAt = ? WHERE claimId = ? AND status = ? AND reloadId IS NULL AND createdAt <= ?"
  ).bind("FAILED", "ADMIN_VERIFIED_NO_MOOGOLD_ORDER", now.getTime(), claimId, "SUPPLIER_SUBMISSION_UNKNOWN", cutoff.getTime()).run();
  if ((result.meta?.changes ?? 0) !== 1) appError("SIDESHIFT_UNKNOWN_SUBMISSION_NOT_RESOLVABLE");
  await writeAuditLog(database, {
    actorUserId: adminUserId,
    action: "SIDESHIFT_MOOGOLD_UNKNOWN_SUBMISSION_RESOLVED_NO_ORDER",
    entityType: "sideShiftAutoReloadClaim",
    entityId: claimId,
    after: { status: "FAILED", reason },
    note: "Admin explicitly confirmed MooGold order history contains no matching order before releasing the uncertain supplier submission lock.",
  });
  return { resolved: true, claimId };
});

export const onSaveSideShiftAutoReloadPolicy = telefuncAction(async (input: {
  enabled: boolean;
  minimumBalanceMinor: number;
  targetBalanceMinor: number;
  maxReloadMinor: number;
  maxDailyReloadMinor: number;
  cooldownMinutes: number;
  maximumUsdtMyrRate: number;
}) => {
  const { database, db, adminUserId, context } = await requireAdminSecure();
  await assertStepUp(database, adminUserId);
  const policy = {
    enabled: input?.enabled === true,
    minimumBalanceMinor: input?.minimumBalanceMinor,
    targetBalanceMinor: input?.targetBalanceMinor,
    maxReloadMinor: input?.maxReloadMinor,
    maxDailyReloadMinor: input?.maxDailyReloadMinor,
    cooldownMinutes: input?.cooldownMinutes,
    maximumUsdtMyrRate: input?.maximumUsdtMyrRate,
  };
  if (![policy.minimumBalanceMinor, policy.targetBalanceMinor, policy.maxReloadMinor, policy.maxDailyReloadMinor, policy.cooldownMinutes].every((value) => Number.isSafeInteger(value) && value >= 0)
    || !Number.isFinite(policy.maximumUsdtMyrRate)
    || policy.maximumUsdtMyrRate < 0) {
    appError("SIDESHIFT_AUTO_RELOAD_POLICY_INVALID");
  }
  if (policy.enabled) {
    try {
      validateSideShiftAutoReloadPolicy(policy);
    } catch {
      appError("SIDESHIFT_AUTO_RELOAD_POLICY_INVALID");
    }
  } else if (![policy.minimumBalanceMinor, policy.targetBalanceMinor, policy.maxReloadMinor, policy.maxDailyReloadMinor, policy.cooldownMinutes].every((value) => Number.isSafeInteger(value) && value >= 0)
    || policy.targetBalanceMinor < policy.minimumBalanceMinor
    || policy.maxDailyReloadMinor < policy.maxReloadMinor) {
    appError("SIDESHIFT_AUTO_RELOAD_POLICY_INVALID");
  }
  if (policy.enabled) {
    const runtime = context.env ?? {};
    const payoutWallet = String(runtime.PAYMEGATE_EVM_PAYOUT_ADDRESS ?? runtime.SIDESHIFT_REFUND_ADDRESS ?? "").trim();
    const userIp = String(runtime.SIDESHIFT_AUTOMATION_USER_IP ?? "").trim();
    if (!isSideShiftConfigured(runtime) || !/^0x[0-9a-f]{40}$/i.test(payoutWallet) || !isPublicIpAddress(userIp)) {
      appError("SIDESHIFT_AUTO_RELOAD_RUNTIME_NOT_READY");
    }
    const readiness = await canAutoFundSideShift(runtime, payoutWallet);
    if (!readiness.enabled) appError("SIDESHIFT_AUTO_RELOAD_SIGNER_NOT_READY");
    const fx = await resolveTransactionFxRate(database, "USD", Date.now());
    if (fx.rate > policy.maximumUsdtMyrRate) appError("SIDESHIFT_AUTO_RELOAD_RATE_CEILING_TOO_LOW");
  }
  const now = new Date();
  await db.insert(sideShiftAutoReloadPolicy).values({
    policyId: "moogold",
    enabled: policy.enabled,
    minimumBalanceMinor: policy.minimumBalanceMinor,
    targetBalanceMinor: policy.targetBalanceMinor,
    maxReloadMinor: policy.maxReloadMinor,
    maxDailyReloadMinor: policy.maxDailyReloadMinor,
    cooldownMinutes: policy.cooldownMinutes,
    maximumUsdtMyrRate: policy.maximumUsdtMyrRate > 0 ? policy.maximumUsdtMyrRate : null,
    updatedBy: adminUserId,
    createdAt: now,
    updatedAt: now,
  }).onConflictDoUpdate({
    target: sideShiftAutoReloadPolicy.policyId,
    set: {
      enabled: policy.enabled,
      minimumBalanceMinor: policy.minimumBalanceMinor,
      targetBalanceMinor: policy.targetBalanceMinor,
      maxReloadMinor: policy.maxReloadMinor,
      maxDailyReloadMinor: policy.maxDailyReloadMinor,
      cooldownMinutes: policy.cooldownMinutes,
      maximumUsdtMyrRate: policy.maximumUsdtMyrRate > 0 ? policy.maximumUsdtMyrRate : null,
      updatedBy: adminUserId,
      updatedAt: now,
    },
  });
  await writeAuditLog(database, {
    actorUserId: adminUserId,
    action: "SIDESHIFT_AUTO_RELOAD_POLICY_UPDATED",
    entityType: "sideShiftAutoReloadPolicy",
    entityId: "moogold",
    after: policy,
    note: policy.enabled ? "Enabled opt-in MooGold automatic replenishment with explicit MYR caps and a maximum MYR/USDT rate ceiling." : "Disabled automatic MooGold replenishment.",
  });
  const [saved] = await db.select().from(sideShiftAutoReloadPolicy)
    .where(eq(sideShiftAutoReloadPolicy.policyId, "moogold")).limit(1);
  return saved;
});

export const onGetSideShiftReloads = telefuncAction(async () => {
  const { db, context } = requireAdmin();
  const rows = await db.select().from(sideShiftSupplierReload)
    .orderBy(desc(sideShiftSupplierReload.createdAt))
    .limit(20);
  let turnkeyAutomationAssets: ReturnType<typeof getTurnkeyEvmAutomationAssets> = [];
  let turnkeyNativeAutomationAssets: ReturnType<typeof getTurnkeyEvmNativeAutomationAssets> = [];
  try { turnkeyAutomationAssets = getTurnkeyEvmAutomationAssets(context.env ?? {}); } catch { /* Invalid allowlists fail closed and expose no selectable assets. */ }
  try { turnkeyNativeAutomationAssets = getTurnkeyEvmNativeAutomationAssets(context.env ?? {}); } catch { /* Invalid allowlists fail closed and expose no selectable assets. */ }
  return {
    configured: isSideShiftConfigured(context.env ?? {}),
    rows: rows.map(safeReloadRow),
    turnkeyAutomationAssets,
    turnkeyNativeAutomationAssets,
  };
});
export const onTestTurnkeyEvmAssetSigner = telefuncAction(async (input: { network: string; assetSymbol: string }) => {
  const { database, adminUserId, context } = await requireAdminSecure();
  await assertStepUp(database, adminUserId);
  const network = String(input?.network ?? "").trim().toUpperCase();
  const assetSymbol = String(input?.assetSymbol ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9_-]{2,24}$/.test(network) || !["USDC", "USDT", "PYUSD", "ETH", "BNB", "POL", "AVAX"].includes(assetSymbol)) appError("TURNKEY_PREFLIGHT_ASSET_INPUT_INVALID");
  const testedAt = new Date().toISOString();
  try {
    const result = await testTurnkeyEvmAssetSigner(context.env ?? {}, network, assetSymbol);
    await writeAuditLog(database, {
      actorUserId: adminUserId,
      action: "TURNKEY_EVM_ASSET_SIGNER_PREFLIGHT_SUCCEEDED",
      entityType: "digitalAssetWallet",
      entityId: result.walletAddress,
      after: { network: result.network, chainId: result.chainId, asset: result.asset, tokenContractAddress: result.tokenContractAddress, transferAmountBaseUnits: result.transferAmountBaseUnits, broadcast: false, testedAt },
      note: `Turnkey signed and discarded a zero-amount ${result.network} ${result.asset} self-transfer preflight; no transaction was broadcast.`,
    });
    if (["USDC", "USDT", "PYUSD"].includes(assetSymbol)) {
      await writeAuditLog(database, {
        actorUserId: adminUserId,
        action: "TURNKEY_GAS_SOURCE_SIGNER_PREFLIGHT_SUCCEEDED",
        entityType: "digitalAssetWallet",
        entityId: result.walletAddress.toLowerCase(),
        after: { network: result.network, assetSymbol, tokenContractAddress: result.tokenContractAddress, testedAt, broadcast: false },
        note: "Stablecoin signer passed the zero-amount, no-broadcast gas-source preflight.",
      });
    }
    return { ...result, testedAt };
  } catch (cause) {
    // A failed preflight is useful operational evidence. Store only the normalized
    // error code; never log API signatures, private keys or signed transaction bytes.
    try {
      await writeAuditLog(database, {
        actorUserId: adminUserId,
        action: "TURNKEY_EVM_ASSET_SIGNER_PREFLIGHT_FAILED",
        entityType: "digitalAssetWallet",
        entityId: `${network}:${assetSymbol}`,
        after: { network, assetSymbol, errorCode: errorCode(cause), broadcast: false, testedAt },
        note: "Turnkey zero-amount signer preflight failed; no transaction was broadcast.",
      });
      if (["USDC", "USDT", "PYUSD"].includes(assetSymbol)) {
        await writeAuditLog(database, {
          actorUserId: adminUserId,
          action: "TURNKEY_GAS_SOURCE_SIGNER_PREFLIGHT_FAILED",
          entityType: "digitalAssetWallet",
          entityId: String(context.env?.PAYMEGATE_EVM_PAYOUT_ADDRESS ?? context.env?.SIDESHIFT_REFUND_ADDRESS ?? "").trim().toLowerCase(),
          after: { network, assetSymbol, errorCode: errorCode(cause), testedAt, broadcast: false },
          note: "Stablecoin signer failed the zero-amount, no-broadcast gas-source preflight.",
        });
      }
    } catch {
      // Preserve the original signing/preflight failure if audit storage is unavailable.
    }
    throw cause;
  }
});

/** Run every configured EVM asset preflight sequentially. Each signature is discarded and never broadcast. */
export const onTestAllTurnkeyEvmAssetSigners = telefuncAction(async (input: { startIndex?: number; limit?: number } = {}) => {
  const { database, adminUserId, context } = await requireAdminSecure();
  await assertStepUp(database, adminUserId);
  const runtime = context.env ?? {};
  const configured: Array<{ network: string; assetSymbol: string }> = [];
  let configurationError: string | null = null;
  try {
    configured.push(...getTurnkeyEvmAutomationAssets(runtime).map(({ network, assetSymbol }) => ({ network, assetSymbol })));
    configured.push(...getTurnkeyEvmNativeAutomationAssets(runtime));
  } catch (cause) {
    configurationError = errorCode(cause);
  }
  if (configurationError) appError(configurationError);
  if (configured.length === 0) appError("TURNKEY_PREFLIGHT_NO_ASSETS_CONFIGURED");
  if (configured.length > 21) appError("TURNKEY_PREFLIGHT_ASSET_LIMIT_EXCEEDED");

  const startIndex = input.startIndex ?? 0;
  const limit = input.limit ?? 1;
  if (!Number.isSafeInteger(startIndex) || startIndex < 0 || startIndex >= configured.length
    || !Number.isSafeInteger(limit) || limit !== 1) appError("TURNKEY_PREFLIGHT_BATCH_RANGE_INVALID");
  const batch = configured.slice(startIndex, startIndex + limit);
  const testedAt = new Date().toISOString();
  const results: Array<{
    network: string;
    assetSymbol: string;
    status: "SIGNED_NOT_BROADCAST" | "FAILED";
    chainId?: number;
    tokenContractAddress?: string | null;
    errorCode?: string;
    broadcast: false;
  }> = [];

  // Deliberately sequential: avoid bursting public RPC providers and Turnkey.
  for (const asset of batch) {
    try {
      const result = await testTurnkeyEvmAssetSigner(runtime, asset.network, asset.assetSymbol);
      results.push({
        network: result.network,
        assetSymbol: result.asset,
        status: "SIGNED_NOT_BROADCAST",
        chainId: result.chainId,
        tokenContractAddress: result.tokenContractAddress,
        broadcast: false,
      });
    } catch (cause) {
      const diagnostic = safeTurnkeyPreflightError(cause);
      results.push({
        network: asset.network,
        assetSymbol: asset.assetSymbol,
        status: "FAILED",
        ...diagnostic,
        broadcast: false,
      });
    }
  }

  const succeeded = results.filter((item) => item.status === "SIGNED_NOT_BROADCAST").length;
  const failed = results.length - succeeded;
  const nextIndex = startIndex + batch.length;
  await writeAuditLog(database, {
    actorUserId: adminUserId,
    action: "TURNKEY_EVM_BATCH_PREFLIGHT_COMPLETED",
    entityType: "digitalAssetWallet",
    entityId: String(runtime.PAYMEGATE_EVM_PAYOUT_ADDRESS ?? runtime.SIDESHIFT_REFUND_ADDRESS ?? "").trim(),
    after: { testedAt, startIndex, nextIndex, total: configured.length, tested: results.length, succeeded, failed, broadcast: false, results },
    note: `Sequential no-broadcast Turnkey signer preflight batch completed: ${succeeded}/${results.length} assets signed; ${failed} failed. Signed payloads were discarded.`,
  });
  return { testedAt, startIndex, nextIndex, total: configured.length, tested: results.length, succeeded, failed, complete: nextIndex >= configured.length, broadcast: false as const, results };
});

export const onTestTurnkeyBaseUsdcSigner = telefuncAction(async () => {
  const { database, adminUserId, context } = await requireAdminSecure();
  await assertStepUp(database, adminUserId);
  const result = await testTurnkeyBaseUsdcSigner(context.env ?? {});
  const testedAt = new Date().toISOString();
  await writeAuditLog(database, {
    actorUserId: adminUserId,
    action: "TURNKEY_BASE_USDC_SIGNER_PREFLIGHT_SUCCEEDED",
    entityType: "digitalAssetWallet",
    entityId: result.walletAddress,
    after: { network: result.network, chainId: result.chainId, asset: result.asset, transferAmountBaseUnits: result.transferAmountBaseUnits, broadcast: false, testedAt },
    note: "Turnkey signed a zero-amount Base USDC self-transfer preflight. The signed payload was discarded and never broadcast.",
  });
  return { ...result, testedAt };
});

export const onCheckSideShiftReadiness = telefuncAction(async () => {
  const { context } = await requireAdminSecure();
  await assertStepUp(context.env?.DB as D1Database, context.user?.id ?? "");
  const runtime = context.env ?? {};
  if (!isSideShiftConfigured(runtime)) appError("SIDESHIFT_CONFIGURATION_INCOMPLETE");
  if (!context.clientIp) appError("SIDESHIFT_USER_IP_REQUIRED");
  const permissions = await checkSideShiftPermissions(runtime, context.clientIp);
  return {
    configured: true,
    createShiftAllowed: permissions.createShift,
    supportedDepositChains: ["ethereum", "base", "arbitrum", "optimism", "polygon", "bsc", "avax"],
    settleRoute: "USDT / tron (TRC20)",
  };
});

export const onCreateSideShiftMooGoldReload = telefuncAction(async (input: { supplierAccountId: string; amountUsdt: string; sourceAssetAccountId?: string }) => {
  const { database, db, adminUserId, context } = await requireAdminSecure();
  await assertStepUp(database, adminUserId);
  const supplierAccountId = String(input?.supplierAccountId ?? "").trim();
  const amountUsdt = String(input?.amountUsdt ?? "").trim();
  const sourceAssetAccountId = String(input?.sourceAssetAccountId ?? "AUTO").trim() || "AUTO";
  const automaticSourceSelection = sourceAssetAccountId === "AUTO";
  if (!supplierAccountId || (!automaticSourceSelection && !sourceAssetAccountId) || !/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(amountUsdt) || Number(amountUsdt) <= 0) {
    appError("SUPPLIER_ACCOUNT_INPUT_INVALID");
  }
  const runtime = context.env ?? {};
  if (!context.clientIp) appError("SIDESHIFT_USER_IP_REQUIRED");
  const sideShiftConfig = getSideShiftConfig(runtime);
  const payoutWalletAddress = String(runtime.PAYMEGATE_EVM_PAYOUT_ADDRESS ?? runtime.SIDESHIFT_REFUND_ADDRESS ?? "").trim();
  if (!/^0x[0-9a-f]{40}$/i.test(payoutWalletAddress)) appError("PAYMEGATE_EVM_PAYOUT_ADDRESS_INVALID");

  const walletAssetRows = await db.select().from(acctAccount).where(and(
    eq(acctAccount.accountType, "DIGITAL_ASSET"),
    eq(acctAccount.isActive, true),
  ));
  const payoutWalletAssetRows = walletAssetRows.filter((row) =>
    row.walletAddress?.toLowerCase() === payoutWalletAddress.toLowerCase(),
  );
  const sourceAssetAccounts = payoutWalletAssetRows.filter((row) => {
    if (row.providerKey !== "PAYMEGATE" || !row.assetSymbol || !row.network) return false;
    const network = row.network.toUpperCase();
    const assetSymbol = row.assetSymbol.toUpperCase();
    const contract = row.tokenContractAddress?.toLowerCase() ?? null;
    const chain = PAYMEGATE_EVM_CHAINS.find((item) => item.network === network);
    const token = chain?.stablecoins.find((item) => item.symbol === assetSymbol
      && item.contract.toLowerCase() === contract);
    if (token) return true;
    return Boolean(!contract && chain?.nativeAsset?.symbol === assetSymbol);
  }).filter((row) => automaticSourceSelection || row.accountId === sourceAssetAccountId);

  if (!sourceAssetAccounts.length) appError("SIDESHIFT_SOURCE_ASSET_ACCOUNT_NOT_FOUND");

  const assetLedger = await listDigitalAssetLedger(database);
  const sourceBalances = sourceAssetAccounts.map((row) => ({
    row,
    ledger: assetLedger.accounts.find((item) => item.accountId === row.accountId),
  })).filter(({ ledger }) => {
    const available = String(ledger?.balanceQuantity ?? "0");
    return Boolean(ledger && /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(available) && /[1-9]/.test(available));
  });
  const sourceCandidates: Array<{
    accountId: string;
    assetSymbol: string;
    network: string;
    tokenContractAddress?: string | null;
    maxDepositAmount: string;
  }> = [];
  for (const { row, ledger } of sourceBalances) {
    const chain = PAYMEGATE_EVM_CHAINS.find((item) => item.network === row.network!.toUpperCase());
    if (!chain?.nativeAsset) continue;
    const nativeSource = !row.tokenContractAddress && chain.nativeAsset.symbol === row.assetSymbol!.toUpperCase();
    if (nativeSource) {
      try {
        const spendable = await getNativeEvmFundingCapacity(runtime, chain.network, payoutWalletAddress, String(ledger!.balanceQuantity));
        if (Number(spendable) > 0) sourceCandidates.push({
          accountId: row.accountId,
          assetSymbol: row.assetSymbol!,
          network: row.network!,
          tokenContractAddress: null,
          maxDepositAmount: spendable,
        });
      } catch {
        // Do not quote native funding unless a live gas reserve can be established.
      }
      continue;
    }
    const gasAccount = payoutWalletAssetRows.find((item) =>
      item.network?.toUpperCase() === chain.network
      && item.assetSymbol?.toUpperCase() === chain.nativeAsset!.symbol
      && item.walletAddress?.toLowerCase() === payoutWalletAddress.toLowerCase()
      && item.accountId !== row.accountId,
    );
    const gasLedger = gasAccount ? assetLedger.accounts.find((item) => item.accountId === gasAccount.accountId) : null;
    const gasQuantity = String(gasLedger?.balanceQuantity ?? "0");
    // Do not create a fixed SideShift order unless a token source has a separately
    // recorded native gas reserve in this exact MetaMask wallet.
    if (!gasLedger || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(gasQuantity) || !/[1-9]/.test(gasQuantity)) continue;
    sourceCandidates.push({
      accountId: row.accountId,
      assetSymbol: row.assetSymbol!,
      network: row.network!,
      tokenContractAddress: row.tokenContractAddress,
      maxDepositAmount: String(ledger!.balanceQuantity),
    });
  }
  if (!sourceCandidates.length) {
    if (sourceBalances.length) appError("SIDESHIFT_GAS_ASSET_LEDGER_ACCOUNT_MISSING");
    appError("SIDESHIFT_SOURCE_ASSET_BALANCE_INSUFFICIENT");
  }

  const [account] = await db.select().from(supplierAccount).where(and(
    eq(supplierAccount.id, supplierAccountId),
    eq(supplierAccount.provider, "moogold"),
    eq(supplierAccount.enabled, true),
  )).limit(1);
  if (!account) appError("SUPPLIER_ACCOUNT_NOT_FOUND");

  const [active] = await db.select({ reloadId: sideShiftSupplierReload.reloadId })
    .from(sideShiftSupplierReload)
    .where(and(
      eq(sideShiftSupplierReload.supplierAccountId, account.id),
      inArray(sideShiftSupplierReload.status, [...ACTIVE_STATUSES]),
    ))
    .limit(1);
  if (active) appError("SIDESHIFT_RELOAD_ALREADY_IN_PROGRESS");

  const adapter = await createSupplierAdapterFromAccount(account);
  if (!(adapter instanceof MoogoldAdapter)) appError("SUPPLIER_ACCOUNT_INPUT_INVALID");
  const before = await adapter.testConnection();
  const now = new Date();
  const fx = await resolveTransactionFxRate(database, "USD", now.getTime());
  const [autoPolicy] = await db.select().from(sideShiftAutoReloadPolicy)
    .where(eq(sideShiftAutoReloadPolicy.policyId, "moogold")).limit(1);
  const configuredCeiling = Number(autoPolicy?.maximumUsdtMyrRate);
  const budgetRate = autoPolicy?.enabled && Number.isFinite(configuredCeiling) && configuredCeiling > 0
    ? Math.max(configuredCeiling, fx.rate)
    : fx.rate;
  const reservedMyrMinor = Math.ceil(Number(amountUsdt) * budgetRate * 100);
  if (!Number.isSafeInteger(reservedMyrMinor) || reservedMyrMinor <= 0) appError("SIDESHIFT_MANUAL_RELOAD_AMOUNT_INVALID");
  // Do not auto-release a stale pre-reload claim. The worker may have died
  // after MooGold accepted the request but before the order ID was persisted.
  // An administrator must verify MooGold order history before any retry.
  const manualClaimId = "SSMC-" + crypto.randomUUID();
  const manualIdempotencyKey = "MANUAL:" + account.id + ":" + manualClaimId;
  const manualClaim = await database.prepare(`
    INSERT INTO sideShiftAutoReloadClaim
      (claimId, supplierAccountId, businessDate, idempotencyKey, requestedMyrMinor, requestedUsdt, status, createdAt, updatedAt)
    SELECT ?, ?, ?, ?, ?, ?, 'MANUAL_CREATING', ?, ?
    WHERE NOT EXISTS (
      SELECT 1 FROM sideShiftAutoReloadClaim
      WHERE supplierAccountId = ? AND status IN ('CLAIMED', 'MANUAL_CREATING', 'SUPPLIER_SUBMISSION_UNKNOWN', 'CREATED', 'BROADCAST', 'BROADCAST_UNKNOWN', 'SIGNING', 'MANUAL_REQUIRED', 'PAYMENT_CONFIRMED')
    )
    AND NOT EXISTS (
      SELECT 1 FROM sideShiftSupplierReload
      WHERE supplierAccountId = ? AND status IN ('WAITING_DEPOSIT', 'PENDING', 'PROCESSING', 'REVIEW', 'SETTLING', 'SETTLED_PENDING_CONFIRMATION', 'RECONCILING', 'REFUNDING')
    )
    ON CONFLICT(idempotencyKey) DO NOTHING
  `).bind(
    manualClaimId, account.id,
    new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit", day: "2-digit" }).format(now),
    manualIdempotencyKey, reservedMyrMinor, amountUsdt, now.getTime(), now.getTime(),
    account.id, account.id,
  ).run();
  if ((manualClaim.meta?.changes ?? 0) !== 1) appError("SIDESHIFT_RELOAD_ALREADY_IN_PROGRESS");
  let reload: Awaited<ReturnType<typeof adapter.reloadBalance>>;
  try {
    await db.update(sideShiftAutoReloadClaim).set({
      status: "SUPPLIER_SUBMISSION_UNKNOWN",
      errorCode: "MOO_GOLD_REQUEST_IN_FLIGHT_VERIFY_BEFORE_RETRY",
      updatedAt: new Date(),
    }).where(eq(sideShiftAutoReloadClaim.claimId, manualClaimId));
    reload = await adapter.reloadBalance(amountUsdt);
  } catch (cause) {
    const errorCode = cause instanceof Error ? cause.message.slice(0, 240) : "MOOGOLD_RELOAD_CREATE_RESULT_UNKNOWN";
    await db.update(sideShiftAutoReloadClaim).set({
      status: "SUPPLIER_SUBMISSION_UNKNOWN",
      errorCode,
      updatedAt: new Date(),
    }).where(eq(sideShiftAutoReloadClaim.claimId, manualClaimId));
    await writeAuditLog(database, {
      actorUserId: adminUserId,
      action: "SIDESHIFT_MOOGOLD_RELOAD_SUBMISSION_UNKNOWN",
      entityType: "sideShiftAutoReloadClaim",
      entityId: manualClaimId,
      after: { status: "SUPPLIER_SUBMISSION_UNKNOWN", errorCode },
      note: "MooGold reload API outcome is uncertain. Claim remains locked until an administrator checks supplier order history.",
    });
    throw cause;
  }
  const reloadId = `SSR-${crypto.randomUUID()}`;
  const fxRateToMyr = fx.rate;
  const estimatedCreditMyr = round2(Number(reload.requestedAmount) * fx.rate);

  let selectedSourceAssetAccount: typeof acctAccount.$inferSelect | null = null;
  try {
    const { quote, shift, route, sourceAccountId } = await createSideShiftFixedReload(runtime, {
      settleAmount: reload.requestedAmount,
      settleAddress: reload.paymentAddress,
      userIp: context.clientIp,
      externalId: reloadId,
      sourceCandidates,
    });
    selectedSourceAssetAccount = sourceAssetAccounts.find((row) => row.accountId === sourceAccountId) ?? null;
    if (!selectedSourceAssetAccount) throw new Error("SIDESHIFT_SELECTED_SOURCE_ACCOUNT_MISSING");
    const now = new Date();
    await db.insert(sideShiftSupplierReload).values({
      reloadId,
      supplierAccountId: account.id,
      moogoldOrderId: reload.orderId,
      moogoldPaymentAddress: reload.paymentAddress,
      moogoldAmount: reload.amount,
      walletCurrency: reload.walletCurrency,
      depositAssetAccountId: selectedSourceAssetAccount.accountId,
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
      settleAmount: shift.settleAmount ?? reload.requestedAmount,
      rate: shift.rate,
      expiresAt: new Date(shift.expiresAt),
      depositHash: shift.depositHash ?? null,
      settleHash: shift.settleHash ?? null,
      refundAddress: sideShiftConfig.refundAddress,
      supplierBalanceBeforeMinor: before.balance.amountMinor,
      estimatedCreditMyr,
      fxRateToMyr,
      createdAt: now,
      updatedAt: now,
      notes: `Best funded fixed quote selected from ${sourceCandidates.length} Paymegate EVM stablecoin account(s): ${route.depositAssetSymbol}/${route.depositNetwork} → USDT/TRON.`,
    });
    await db.update(sideShiftAutoReloadClaim).set({
      status: "MANUAL_REQUIRED",
      reloadId,
      requestedUsdt: reload.requestedAmount,
      updatedAt: new Date(),
    }).where(eq(sideShiftAutoReloadClaim.claimId, manualClaimId));
    let transferResult: { status: string; txHash?: string; reason?: string } = { status: "MANUAL_REQUIRED", reason: "SIDESHIFT_AUTO_TRANSFER_NOT_ENABLED" };
    try {
      const readiness = await canAutoFundSideShift(runtime, payoutWalletAddress);
      if (readiness.enabled) {
        transferResult = await submitSideShiftEvmDeposit(database, runtime, reloadId, new Date());
      } else {
        await db.update(sideShiftSupplierReload).set({
          walletTransferStatus: "MANUAL_REQUIRED",
          walletTransferErrorCode: readiness.reason,
          updatedAt: new Date(),
        }).where(eq(sideShiftSupplierReload.reloadId, reloadId));
        transferResult = { status: "MANUAL_REQUIRED", reason: readiness.reason };
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "SIDESHIFT_AUTO_TRANSFER_FAILED";
      const [current] = await db.select().from(sideShiftSupplierReload)
        .where(eq(sideShiftSupplierReload.reloadId, reloadId)).limit(1);
      if (current?.walletTransferStatus === "NOT_SENT") {
        await db.update(sideShiftSupplierReload).set({
          walletTransferStatus: "MANUAL_REQUIRED",
          walletTransferErrorCode: message.slice(0, 240),
          updatedAt: new Date(),
        }).where(eq(sideShiftSupplierReload.reloadId, reloadId));
      }
      transferResult = { status: current?.walletTransferStatus ?? "MANUAL_REQUIRED", reason: message };
    }

    await db.update(sideShiftAutoReloadClaim).set({
      status: transferResult.status === "BROADCAST" || transferResult.status === "CONFIRMED" ? "BROADCAST"
        : transferResult.status === "BROADCAST_UNKNOWN" ? "BROADCAST_UNKNOWN"
          : transferResult.status === "SIGNING" ? "SIGNING" : "MANUAL_REQUIRED",
      reloadId,
      requestedUsdt: reload.requestedAmount,
      updatedAt: new Date(),
    }).where(eq(sideShiftAutoReloadClaim.claimId, manualClaimId));
    await writeAuditLog(database, {
      actorUserId: adminUserId,
      action: "SIDESHIFT_MOOGOLD_RELOAD_CREATED",
      entityType: "sideShiftSupplierReload",
      entityId: reloadId,
      after: {
        moogoldOrderId: reload.orderId,
        shiftId: shift.id,
        sourceAsset: `${route.depositAssetSymbol}/${route.depositNetwork}`,
        sourceAccountId: selectedSourceAssetAccount.accountId,
        sourceSelection: automaticSourceSelection ? "AUTO_LOWEST_FIXED_DEPOSIT" : "MANUAL_ACCOUNT",
        depositAmount: shift.depositAmount,
        depositAddress: shift.depositAddress,
        settleAmount: shift.settleAmount,
        settleAddress: shift.settleAddress,
        rate: shift.rate,
        expiresAt: shift.expiresAt,
        walletTransferStatus: transferResult.status,
        walletTransferHash: transferResult.txHash ?? null,
      },
      note: transferResult.status === "BROADCAST"
        ? "Created MooGold reload + best-funded SideShift fixed route and broadcast the exact allow-listed EVM token deposit."
        : `Created MooGold reload + best-funded SideShift fixed route; wallet transfer remains ${transferResult.status}.`,
    });
    const [savedReload] = await db.select().from(sideShiftSupplierReload).where(eq(sideShiftSupplierReload.reloadId, reloadId)).limit(1);
    return {
      ...safeReloadRow(savedReload!),
      sourceWalletAddress: payoutWalletAddress,
      sourceSelection: automaticSourceSelection ? "AUTO_LOWEST_FIXED_DEPOSIT" : "MANUAL_ACCOUNT",
      requiresManualTransfer: transferResult.status !== "BROADCAST",
      transferStatus: transferResult.status,
      transferError: transferResult.reason ?? null,
    };
  } catch (cause) {
    const now = new Date();
    await db.update(sideShiftAutoReloadClaim).set({
      status: "FAILED",
      errorCode: cause instanceof Error ? cause.message.slice(0, 240) : "SIDESHIFT_CREATE_FAILED",
      updatedAt: now,
    }).where(eq(sideShiftAutoReloadClaim.claimId, manualClaimId));
    await db.insert(sideShiftSupplierReload).values({
      reloadId,
      supplierAccountId: account.id,
      moogoldOrderId: reload.orderId,
      moogoldPaymentAddress: reload.paymentAddress,
      moogoldAmount: reload.amount,
      walletCurrency: reload.walletCurrency,
      status: "FAILED",
      errorCode: cause instanceof Error ? cause.message.slice(0, 240) : "SIDESHIFT_CREATE_FAILED",
      supplierBalanceBeforeMinor: before.balance.amountMinor,
      estimatedCreditMyr,
      fxRateToMyr,
      createdAt: now,
      updatedAt: now,
      depositAssetAccountId: selectedSourceAssetAccount?.accountId ?? null,
      depositCoin: selectedSourceAssetAccount?.assetSymbol ?? null,
      depositNetwork: selectedSourceAssetAccount?.network ?? null,
      depositTokenContractAddress: selectedSourceAssetAccount?.tokenContractAddress ?? null,
      notes: "MooGold reload request was created, but the SideShift shift could not be created. Do not transfer funds to any address.",
    }).onConflictDoNothing();
    await writeAuditLog(database, {
      actorUserId: adminUserId,
      action: "SIDESHIFT_MOOGOLD_RELOAD_CREATE_FAILED",
      entityType: "sideShiftSupplierReload",
      entityId: reloadId,
      after: { moogoldOrderId: reload.orderId, error: cause instanceof Error ? cause.message : String(cause) },
      note: "MooGold reload may remain unpaid/expired; no funds were sent.",
    });
    throw cause;
  }
});
export const onAttachSideShiftWalletTransferHash = telefuncAction(async (input: { reloadId: string; txHash: string }) => {
  const { database, db, adminUserId } = await requireAdminSecure();
  await assertStepUp(database, adminUserId);
  const reloadId = String(input?.reloadId ?? "").trim();
  const txHash = String(input?.txHash ?? "").trim();
  if (!reloadId || !/^0x[0-9a-f]{64}$/i.test(txHash)) appError("SIDESHIFT_WALLET_TRANSFER_TX_HASH_INVALID");
  const [reload] = await db.select().from(sideShiftSupplierReload)
    .where(eq(sideShiftSupplierReload.reloadId, reloadId)).limit(1);
  if (!reload || !reload.shiftId || !reload.depositAssetAccountId) appError("SIDESHIFT_RELOAD_NOT_FOUND");
  if (reload.walletTransferHash || !["MANUAL_REQUIRED", "NOT_SENT", "FAILED", "REJECTED", "BROADCAST_UNKNOWN"].includes(reload.walletTransferStatus)) {
    appError("SIDESHIFT_WALLET_TRANSFER_ALREADY_ATTEMPTED");
  }
  const attachedAt = new Date();
  const attach = await database.prepare(
    "UPDATE sideShiftSupplierReload SET walletTransferHash = ?, walletTransferStatus = ?, walletTransferAttemptedAt = ?, walletTransferErrorCode = NULL, updatedAt = ?, notes = ? WHERE reloadId = ? AND walletTransferHash IS NULL AND walletTransferStatus IN ('MANUAL_REQUIRED', 'NOT_SENT', 'FAILED', 'REJECTED', 'BROADCAST_UNKNOWN')",
  ).bind(
    txHash,
    "BROADCAST",
    attachedAt.getTime(),
    attachedAt.getTime(),
    "Manual MetaMask transaction hash supplied by admin; awaiting independent on-chain recipient, token and amount verification.",
    reloadId,
  ).run();
  if ((attach.meta?.changes ?? 0) !== 1) appError("SIDESHIFT_WALLET_TRANSFER_ALREADY_ATTEMPTED");
  await writeAuditLog(database, {
    actorUserId: adminUserId,
    action: "SIDESHIFT_EVM_WALLET_TRANSFER_HASH_ATTACHED",
    entityType: "sideShiftSupplierReload",
    entityId: reloadId,
    after: { txHash },
    note: "Manually supplied EVM transaction hash; not accepted as a payment until the RPC receipt and exact ERC-20 Transfer are verified.",
  });
  const [updated] = await db.select().from(sideShiftSupplierReload)
    .where(eq(sideShiftSupplierReload.reloadId, reloadId)).limit(1);
  return safeReloadRow(updated!);
});

export const onPreviewSideShiftSupplierCredit = telefuncAction(async (input: { reloadId: string }) => {
  const { database, db, context, adminUserId } = await requireAdminSecure();
  await assertStepUp(database, adminUserId);
  const reloadId = String(input?.reloadId ?? "").trim();
  if (!reloadId || reloadId.length > 128) appError("SIDESHIFT_RELOAD_NOT_FOUND");
  const [reload] = await db.select().from(sideShiftSupplierReload).where(eq(sideShiftSupplierReload.reloadId, reloadId)).limit(1);
  if (!reload || !reload.shiftId || reload.status !== "SETTLED_PENDING_CONFIRMATION") appError("SIDESHIFT_RELOAD_NOT_READY");
  if (reload.walletTransferStatus !== "CONFIRMED" || !reload.walletTransferHash) appError("SIDESHIFT_WALLET_TRANSFER_NOT_CONFIRMED");
  const shift = await getSideShiftShift(context.env ?? {}, reload.shiftId);
  if (shift.status !== "settled" || !shift.depositHash || !shift.settleHash) appError("SIDESHIFT_RELOAD_NOT_SETTLED");
  const normalizeHash = (value: string) => value.trim().replace(/^0x/i, "").toLowerCase();
  if (normalizeHash(shift.depositHash) !== normalizeHash(reload.walletTransferHash)) {
    appError("SIDESHIFT_EVM_DEPOSIT_HASH_MISMATCH");
  }
  const verifiedTronTransfer = await verifyMooGoldTronUsdtSettlement(context.env ?? {}, {
    transactionId: shift.settleHash,
    destinationAddress: reload.moogoldPaymentAddress,
    expectedAmount: String(reload.settleAmount),
    minTimestamp: reload.createdAt,
  });
  if (!verifiedTronTransfer) appError("SIDESHIFT_TRON_TRANSFER_NOT_CONFIRMED");
  if (
    shift.depositCoin?.toUpperCase() !== reload.depositCoin?.toUpperCase()
    || shift.depositNetwork?.toLowerCase() !== reload.depositNetwork?.toLowerCase()
    || shift.settleCoin?.toUpperCase() !== "USDT"
    || shift.settleNetwork?.toLowerCase() !== "tron"
    || shift.settleAddress !== reload.moogoldPaymentAddress
    || Number(shift.settleAmount) !== Number(reload.settleAmount)
  ) appError("SIDESHIFT_SETTLEMENT_DETAILS_MISMATCH");
  const [account] = await db.select().from(supplierAccount).where(eq(supplierAccount.id, reload.supplierAccountId)).limit(1);
  if (!account || account.provider !== "moogold") appError("SUPPLIER_ACCOUNT_NOT_FOUND");
  const adapter = await createSupplierAdapterFromAccount(account);
  if (!(adapter instanceof MoogoldAdapter)) appError("SUPPLIER_ACCOUNT_INPUT_INVALID");
  const balance = await adapter.testConnection();
  const beforeMinor = Number(reload.supplierBalanceBeforeMinor ?? 0);
  const afterMinor = Number(balance.balance.amountMinor);
  if (balance.balance.currency !== "MYR" || !Number.isSafeInteger(afterMinor) || afterMinor <= beforeMinor) appError("SIDESHIFT_MOOGOLD_CREDIT_NOT_VISIBLE");
  return {
    reloadId,
    currency: "MYR",
    beforeMinor,
    afterMinor,
    creditedMinor: afterMinor - beforeMinor,
    beforeMyr: beforeMinor / 100,
    afterMyr: afterMinor / 100,
    creditedMyr: (afterMinor - beforeMinor) / 100,
    checkedAt: new Date().toISOString(),
  };
});

export const onConfirmSideShiftSupplierCredit = telefuncAction(async (input: { reloadId: string; expectedBalanceAfterMinor: number }) => {
  const { database, db, adminUserId, context } = await requireAdminSecure();
  await assertStepUp(database, adminUserId);
  const reloadId = String(input?.reloadId ?? "").trim();
  if (!reloadId || reloadId.length > 128) appError("SIDESHIFT_RELOAD_NOT_FOUND");
  let [reload] = await db.select().from(sideShiftSupplierReload).where(eq(sideShiftSupplierReload.reloadId, reloadId)).limit(1);
  if (reload?.status === "RECONCILING" && Date.now() - reload.updatedAt.getTime() > 10 * 60_000) {
    // Recover an abandoned claim after a Worker restart. The journal event is
    // independently checked below before any retry can post a second entry.
    await db.update(sideShiftSupplierReload).set({
      status: "SETTLED_PENDING_CONFIRMATION",
      errorCode: "SIDESHIFT_RECONCILIATION_STALE_CLAIM_RECOVERED",
      updatedAt: new Date(),
    }).where(and(
      eq(sideShiftSupplierReload.reloadId, reloadId),
      eq(sideShiftSupplierReload.status, "RECONCILING"),
      lt(sideShiftSupplierReload.updatedAt, new Date(Date.now() - 10 * 60_000)),
    ));
    [reload] = await db.select().from(sideShiftSupplierReload).where(eq(sideShiftSupplierReload.reloadId, reloadId)).limit(1);
  }
  if (!reload || !reload.shiftId || reload.status !== "SETTLED_PENDING_CONFIRMATION") appError("SIDESHIFT_RELOAD_NOT_READY");
  if (reload.walletTransferStatus !== "CONFIRMED" || !reload.walletTransferHash) appError("SIDESHIFT_WALLET_TRANSFER_NOT_CONFIRMED");

  // Claim the reconciliation atomically so two admin clicks / retries cannot
  // consume the same USDC FIFO lots or post duplicate supplier prepayments.
  const claim = await database.prepare(
    "UPDATE sideShiftSupplierReload SET status = 'RECONCILING', updatedAt = ? WHERE reloadId = ? AND status = 'SETTLED_PENDING_CONFIRMATION' AND supplierCreditStatus <> 'VERIFYING'",
  ).bind(Date.now(), reloadId).run();
  if ((claim.meta?.changes ?? 0) !== 1) appError("SIDESHIFT_RELOAD_RECONCILIATION_IN_PROGRESS");

  try {
  const runtime = context.env ?? {};
  const supplierShift = await getSideShiftShift(runtime, reload.shiftId);
  if (supplierShift.status !== "settled" || !supplierShift.depositHash || !supplierShift.settleHash) {
    appError("SIDESHIFT_RELOAD_NOT_SETTLED");
  }
  const normalizeHash = (value: string) => value.trim().replace(/^0x/i, "").toLowerCase();
  if (normalizeHash(supplierShift.depositHash) !== normalizeHash(reload.walletTransferHash)) {
    appError("SIDESHIFT_EVM_DEPOSIT_HASH_MISMATCH");
  }
  if (
    supplierShift.depositCoin?.toUpperCase() !== reload.depositCoin?.toUpperCase()
    || supplierShift.depositNetwork?.toLowerCase() !== reload.depositNetwork?.toLowerCase()
    || supplierShift.settleCoin?.toUpperCase() !== "USDT"
    || supplierShift.settleNetwork?.toLowerCase() !== "tron"
    || supplierShift.settleAddress !== reload.moogoldPaymentAddress
    || Number(supplierShift.settleAmount) !== Number(reload.settleAmount)
  ) appError("SIDESHIFT_SETTLEMENT_DETAILS_MISMATCH");
  const verifiedTronTransfer = await verifyMooGoldTronUsdtSettlement(runtime, {
    transactionId: supplierShift.settleHash,
    destinationAddress: reload.moogoldPaymentAddress,
    expectedAmount: String(reload.settleAmount),
    minTimestamp: reload.createdAt,
  });
  if (!verifiedTronTransfer) appError("SIDESHIFT_TRON_TRANSFER_NOT_CONFIRMED");
  const [account] = await db.select().from(supplierAccount).where(eq(supplierAccount.id, reload.supplierAccountId)).limit(1);
  if (!account || account.provider !== "moogold") appError("SUPPLIER_ACCOUNT_NOT_FOUND");
  const adapter = await createSupplierAdapterFromAccount(account);
  if (!(adapter instanceof MoogoldAdapter)) appError("SUPPLIER_ACCOUNT_INPUT_INVALID");
  const after = await adapter.testConnection();
  const beforeMinor = Number(reload.supplierBalanceBeforeMinor ?? 0);
  const creditedMinor = after.balance.amountMinor - beforeMinor;
  if (!Number.isSafeInteger(input.expectedBalanceAfterMinor) || after.balance.currency !== "MYR" || after.balance.amountMinor !== input.expectedBalanceAfterMinor) appError("SIDESHIFT_MOOGOLD_BALANCE_CHANGED_RECHECK_REQUIRED");
  if (!Number.isFinite(creditedMinor) || creditedMinor <= 0) appError("SIDESHIFT_MOOGOLD_CREDIT_NOT_VISIBLE");

  const payoutWallet = String(runtime.PAYMEGATE_EVM_PAYOUT_ADDRESS ?? runtime.SIDESHIFT_REFUND_ADDRESS ?? "").trim().toLowerCase();
  const [assetAccount] = await db.select().from(acctAccount).where(and(
    eq(acctAccount.accountId, reload.depositAssetAccountId ?? ""),
    eq(acctAccount.accountType, "DIGITAL_ASSET"),
    eq(acctAccount.providerKey, "PAYMEGATE"),
    eq(acctAccount.isActive, true),
  )).limit(1);
  if (!assetAccount || !assetAccount.assetSymbol || !assetAccount.network
    || !payoutWallet || assetAccount.walletAddress?.toLowerCase() !== payoutWallet) appError("SIDESHIFT_SOURCE_ASSET_ACCOUNT_MISSING");
  if (
    assetAccount.assetSymbol !== reload.depositCoin
    || assetAccount.network.toLowerCase() !== String(reload.depositNetwork ?? "").toLowerCase()
    || (assetAccount.tokenContractAddress?.toLowerCase() ?? null) !== (reload.depositTokenContractAddress?.toLowerCase() ?? null)
  ) appError("SIDESHIFT_SOURCE_ASSET_ACCOUNT_MISMATCH");
  if (
    supplierShift.depositCoin?.toUpperCase() !== reload.depositCoin?.toUpperCase()
    || supplierShift.depositNetwork?.toLowerCase() !== reload.depositNetwork?.toLowerCase()
    || supplierShift.settleCoin?.toUpperCase() !== "USDT"
    || supplierShift.settleNetwork?.toLowerCase() !== "tron"
    || supplierShift.settleAddress !== reload.moogoldPaymentAddress
    || Number(supplierShift.settleAmount) !== Number(reload.settleAmount)
  ) appError("SIDESHIFT_SETTLEMENT_DETAILS_MISMATCH");

  const depositQuantity = String(reload.depositAmount ?? "");
  const settledQuantity = String(reload.settleAmount ?? "");
  const [existingEvent] = await db.select().from(acctDigitalAssetEvent).where(and(
    eq(acctDigitalAssetEvent.eventType, "SUPPLIER_TOPUP"),
    eq(acctDigitalAssetEvent.supplierKey, "moogold"),
    eq(acctDigitalAssetEvent.supplierReference, reload.moogoldOrderId),
  )).limit(1);

  let event: Omit<Awaited<ReturnType<typeof createDigitalAssetEvent>>, "alreadyRecorded"> & { alreadyRecorded: boolean };
  if (existingEvent) {
    const matches = existingEvent.sourceAccountId === assetAccount.accountId
      && existingEvent.assetSymbol === assetAccount.assetSymbol
      && existingEvent.network === assetAccount.network
      && existingEvent.quantity === depositQuantity
      && existingEvent.outputAssetSymbol === "USDT"
      && existingEvent.outputNetwork === "TRON"
      && existingEvent.outputQuantity === settledQuantity
      && existingEvent.externalRef === reload.shiftId
      && existingEvent.txHash === (reload.walletTransferHash || supplierShift.depositHash)
      && (!existingEvent.evidenceRef || normalizeHash(existingEvent.evidenceRef) === verifiedTronTransfer.transactionId)
      && Boolean(existingEvent.journalEntryId);
    if (!matches || Number(existingEvent.outputValueMyr) <= 0) appError("SIDESHIFT_ACCOUNTING_EVENT_CONFLICT");
    event = {
      eventId: existingEvent.eventId,
      journalEntryId: existingEvent.journalEntryId!,
      eventType: "SUPPLIER_TOPUP",
      inputCostMyr: Number(existingEvent.inputCostMyr),
      outputValueMyr: Number(existingEvent.outputValueMyr),
      counterValueMyr: Number(existingEvent.counterValueMyr),
      realisedGainLossMyr: Number(existingEvent.realisedGainLossMyr),
      alreadyRecorded: true,
    };
  } else {
    if (creditedMinor <= 0) appError("SIDESHIFT_MOOGOLD_CREDIT_NOT_VISIBLE");
    event = await createDigitalAssetEvent(database, {
      eventDate: new Date(),
      eventType: "SUPPLIER_TOPUP",
      sourceAccountId: assetAccount.accountId,
      quantity: depositQuantity,
      outputQuantity: settledQuantity,
      outputAssetSymbol: "USDT",
      outputNetwork: "TRON",
      outputValueMyr: creditedMinor / 100,
      supplierKey: "moogold",
      supplierReference: reload.moogoldOrderId,
      externalRef: reload.shiftId,
      txHash: reload.walletTransferHash,
      counterpartyAddress: reload.depositAddress,
      exchangeRateSource: "MooGold user/balance before-after; actual credited MYR",
      evidenceRef: verifiedTronTransfer.transactionId,
      notes: `SideShift settled ${reload.depositAmount} ${reload.depositCoin}/${reload.depositNetwork} → ${reload.settleAmount} USDT/Tron; MooGold balance increased by MYR ${(creditedMinor / 100).toFixed(2)}. SideShift sweep hash: ${supplierShift.depositHash}.`,
      createdBy: adminUserId,
    });
  }

  const now = new Date();
  await db.update(supplierAccount).set({
    balanceMinor: after.balance.amountMinor,
    balanceSyncedAt: now,
    healthStatus: "healthy",
    consecutiveFailures: 0,
    lastErrorCode: null,
    lastErrorAt: null,
    updatedAt: now,
  }).where(eq(supplierAccount.id, account.id));
  await db.update(sideShiftSupplierReload).set({
    status: "COMPLETED",
    sourceAssetCostMyr: event.inputCostMyr,
    supplierCreditStatus: "BALANCE_CONFIRMED",
    supplierCreditConfirmedAt: reload.supplierCreditConfirmedAt ?? now,
    supplierCreditTxHash: verifiedTronTransfer.transactionId,
    sideShiftStatus: supplierShift.status,
    depositHash: supplierShift.depositHash,
    settleHash: supplierShift.settleHash,
    supplierBalanceAfterMinor: after.balance.amountMinor,
    lastCheckedAt: now,
    updatedAt: now,
    completedAt: now,
    errorCode: null,
  }).where(eq(sideShiftSupplierReload.reloadId, reloadId));
  await db.update(sideShiftAutoReloadClaim).set({ status: "COMPLETED", updatedAt: now }).where(eq(sideShiftAutoReloadClaim.reloadId, reloadId));
  await writeAuditLog(database, {
    actorUserId: adminUserId,
    action: "SIDESHIFT_MOOGOLD_RELOAD_RECONCILED",
    entityType: "sideShiftSupplierReload",
    entityId: reloadId,
    after: { eventId: event.eventId, journalEntryId: event.journalEntryId, supplierBalanceBeforeMinor: beforeMinor, supplierBalanceAfterMinor: after.balance.amountMinor, creditedMyr: event.outputValueMyr, alreadyRecorded: event.alreadyRecorded },
    note: "MooGold balance increase confirmed; digital asset FIFO consumption and supplier prepayment journal posted.",
  });
  return { reloadId, status: "COMPLETED", creditedMyr: event.outputValueMyr, accountingEventId: event.eventId };
  } catch (cause) {
    // Allow a deliberate retry after a transient API/ledger failure. If the
    // journal already posted, its event reference prevents a second posting.
    await db.update(sideShiftSupplierReload).set({
      status: "SETTLED_PENDING_CONFIRMATION",
      errorCode: cause instanceof Error ? cause.message.slice(0, 240) : "SIDESHIFT_RECONCILIATION_FAILED",
      updatedAt: new Date(),
    }).where(eq(sideShiftSupplierReload.reloadId, reloadId));
    throw cause;
  }
});


function parseGasReserveUnits(value: unknown) {
  const text = String(value ?? "").trim();
  if (text.length > 43) return null;
  const match = /^(?:0|[1-9]\d*)(?:\.\d{1,18})?$/.exec(text);
  if (!match) return null;
  const [whole, fraction = ""] = text.split(".");
  return BigInt(whole!) * 10n ** 18n + BigInt(fraction.padEnd(18, "0") || "0");
}

export const onGetSideShiftGasReserveDashboard = telefuncAction(async () => {
  const { db, context } = requireAdmin();
  const runtime = context.env ?? {};
  const [policies, topups] = await Promise.all([
    db.select().from(sideShiftGasReservePolicy),
    db.select().from(sideShiftGasTopup).orderBy(desc(sideShiftGasTopup.createdAt)).limit(30),
  ]);
  let signerPreflightStatus: Awaited<ReturnType<typeof getTurnkeyGasSourcePreflightStatus>> | {
    walletAddress: string;
    ready: false;
    checkedAt: string;
    total: number;
    passed: number;
    failed: number;
    remaining: number;
    assets: [];
    errorCode: string;
  };
  try {
    signerPreflightStatus = await getTurnkeyGasSourcePreflightStatus(context.env?.DB as D1Database, runtime);
  } catch (cause) {
    signerPreflightStatus = {
      walletAddress: String(runtime.PAYMEGATE_EVM_PAYOUT_ADDRESS ?? ""),
      ready: false,
      checkedAt: new Date().toISOString(),
      total: 0,
      passed: 0,
      failed: 0,
      remaining: 0,
      assets: [],
      errorCode: errorCode(cause),
    };
  }
  return {
    policies,
    signerPreflightStatus,
    automation: {
      autoTransferEnabled: String(runtime.SIDESHIFT_AUTO_TRANSFER_ENABLED ?? "").trim().toLowerCase() === "true",
      autoCreateEnabled: String(runtime.SIDESHIFT_GAS_AUTO_CREATE_ENABLED ?? "").trim().toLowerCase() === "true",
      signerPreflightAcknowledged: String(runtime.SIDESHIFT_GAS_SIGNER_PREFLIGHT_ACK ?? "") === "TURNKEY_ALL_NETWORK_SIGNER_PREFLIGHT_PASSED",
      signerPreflightReady: signerPreflightStatus.ready,
      policyAcknowledged: String(runtime.SIDESHIFT_AUTO_TRANSFER_POLICY_ACK ?? "") === "SIDESHIFT_DYNAMIC_RECIPIENT_RISK_ACK",
    },
    topups: topups.map((row) => ({
      topupId: row.topupId,
      network: row.network,
      gasAssetSymbol: row.gasAssetSymbol,
      sourceAssetSymbol: row.sourceAssetSymbol,
      sourceAmount: row.sourceAmount,
      expectedGasAmount: row.expectedGasAmount,
      quotedSourceCostMyrMinor: row.quotedSourceCostMyrMinor,
      status: row.status,
      failureCode: row.failureCode,
      operatorNote: row.operatorNote,
      quoteExpiresAt: row.quoteExpiresAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      completedAt: row.completedAt?.toISOString() ?? null,
    })),
  };
});

export const onSaveSideShiftGasReservePolicy = telefuncAction(async (input: {
  network: string;
  enabled: boolean;
  minimumReserveQuantity: string;
  targetReserveQuantity: string;
  maxTopupMyrMinor: number;
  maxDailyTopupMyrMinor: number;
  cooldownMinutes: number;
  maximumGasFeeMyr: number;
}) => {
  const { database, db, adminUserId } = await requireAdminSecure();
  await assertStepUp(database, adminUserId);
  const network = String(input?.network ?? "").trim().toUpperCase();
  const chain = PAYMEGATE_EVM_CHAINS.find((item) => item.network === network);
  const minimum = parseGasReserveUnits(input?.minimumReserveQuantity);
  const target = parseGasReserveUnits(input?.targetReserveQuantity);
  const maxTopupMyrMinor = input?.maxTopupMyrMinor;
  const maxDailyTopupMyrMinor = input?.maxDailyTopupMyrMinor;
  const cooldownMinutes = input?.cooldownMinutes;
  const maximumGasFeeMyr = input?.maximumGasFeeMyr;
  if (!chain?.nativeAsset || minimum === null || target === null || minimum <= 0n || target < minimum
    || !Number.isSafeInteger(maxTopupMyrMinor) || maxTopupMyrMinor <= 0
    || !Number.isSafeInteger(maxDailyTopupMyrMinor) || maxDailyTopupMyrMinor < maxTopupMyrMinor
    || !Number.isSafeInteger(cooldownMinutes) || cooldownMinutes < 0 || cooldownMinutes > 43_200
    || !Number.isFinite(maximumGasFeeMyr) || maximumGasFeeMyr <= 0 || maximumGasFeeMyr > 100_000) {
    appError("SIDESHIFT_GAS_RESERVE_POLICY_INVALID");
  }
  const now = new Date();
  await db.insert(sideShiftGasReservePolicy).values({
    network,
    gasAssetSymbol: chain.nativeAsset.symbol,
    enabled: input.enabled === true,
    minimumReserveQuantity: String(input.minimumReserveQuantity).trim(),
    targetReserveQuantity: String(input.targetReserveQuantity).trim(),
    maxTopupMyrMinor,
    maxDailyTopupMyrMinor,
    cooldownMinutes,
    maximumGasFeeMyr,
    updatedBy: adminUserId,
    createdAt: now,
    updatedAt: now,
  }).onConflictDoUpdate({
    target: sideShiftGasReservePolicy.network,
    set: {
      gasAssetSymbol: chain.nativeAsset.symbol,
      enabled: input.enabled === true,
      minimumReserveQuantity: String(input.minimumReserveQuantity).trim(),
      targetReserveQuantity: String(input.targetReserveQuantity).trim(),
      maxTopupMyrMinor,
      maxDailyTopupMyrMinor,
      cooldownMinutes,
      maximumGasFeeMyr,
      updatedBy: adminUserId,
      updatedAt: now,
    },
  });
  await writeAuditLog(database, {
    actorUserId: adminUserId,
    action: "SIDESHIFT_GAS_RESERVE_POLICY_UPDATED",
    entityType: "sideShiftGasReservePolicy",
    entityId: network,
    after: {
      network,
      gasAssetSymbol: chain.nativeAsset.symbol,
      enabled: input.enabled === true,
      minimumReserveQuantity: String(input.minimumReserveQuantity).trim(),
      targetReserveQuantity: String(input.targetReserveQuantity).trim(),
      maxTopupMyrMinor,
      maxDailyTopupMyrMinor,
      cooldownMinutes,
      maximumGasFeeMyr,
    },
    note: "Per-network SideShift native gas reserve policy changed by an administrator.",
  });
  const [saved] = await db.select().from(sideShiftGasReservePolicy)
    .where(eq(sideShiftGasReservePolicy.network, network)).limit(1);
  return saved;
});

export const onPreviewSideShiftGasReserveScan = telefuncAction(async () => {
  const { database, context } = await requireAdminSecure();
  await assertStepUp(database, context.user?.id ?? "");
  // Explicitly read-only: the scheduled scanner's automatic quote creator is disabled for this preview call.
  return scanSideShiftGasReserveDeficits(database, context.env ?? {}, new Date(), false);
});


export const onGetTurnkeyGasSourcePreflightStatus = telefuncAction(async () => {
  const { database, context } = requireAdmin();
  return getTurnkeyGasSourcePreflightStatus(database, context.env ?? {});
});

/** Test exactly one stablecoin signer per click; never batch-burst Turnkey. */
export const onTestNextTurnkeyGasSourceSigner = telefuncAction(async () => {
  const { database, adminUserId, context } = await requireAdminSecure();
  await assertStepUp(database, adminUserId);
  const runtime = context.env ?? {};
  const before = await getTurnkeyGasSourcePreflightStatus(database, runtime);
  const next = before.assets.find((asset) => asset.status !== "PASSED");
  if (!next) return { status: "COMPLETE" as const, preflight: before };
  if (next.status === "FAILED" && next.retryAt && new Date(next.retryAt).getTime() > Date.now()) {
    return { status: "BLOCKED" as const, asset: next, retryAt: next.retryAt, preflight: before };
  }

  const testedAt = new Date().toISOString();
  try {
    const result = await testTurnkeyEvmAssetSigner(runtime, next.network, next.assetSymbol);
    await writeAuditLog(database, {
      actorUserId: adminUserId,
      action: "TURNKEY_GAS_SOURCE_SIGNER_PREFLIGHT_SUCCEEDED",
      entityType: "digitalAssetWallet",
      entityId: before.walletAddress,
      after: {
        network: result.network,
        assetSymbol: result.asset,
        tokenContractAddress: result.tokenContractAddress,
        testedAt,
        broadcast: false,
      },
      note: "One configured stablecoin signer passed a zero-amount preflight. Signed payload was discarded and never broadcast.",
    });
    return {
      status: "PASSED" as const,
      asset: { network: result.network, assetSymbol: result.asset },
      preflight: await getTurnkeyGasSourcePreflightStatus(database, runtime),
    };
  } catch (cause) {
    const diagnostic = safeTurnkeyPreflightError(cause);
    await writeAuditLog(database, {
      actorUserId: adminUserId,
      action: "TURNKEY_GAS_SOURCE_SIGNER_PREFLIGHT_FAILED",
      entityType: "digitalAssetWallet",
      entityId: before.walletAddress,
      after: {
        network: next.network,
        assetSymbol: next.assetSymbol,
        errorCode: diagnostic.errorCode,
        testedAt,
        broadcast: false,
      },
      note: "One configured stablecoin signer preflight failed. Further testing of this asset is rate-limited; no transaction was broadcast.",
    });
    return {
      status: "FAILED" as const,
      asset: { network: next.network, assetSymbol: next.assetSymbol },
      errorCode: diagnostic.errorCode,
      preflight: await getTurnkeyGasSourcePreflightStatus(database, runtime),
    };
  }
});
