import { and, eq } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { acctAccount } from "@/database/drizzle/schema-settlement";
import { acctDigitalAssetEvent } from "@/database/drizzle/schema-digital-assets";
import { sideShiftAutoReloadClaim, sideShiftSupplierReload } from "@/database/drizzle/schema-sideshift";
import { createDigitalAssetEvent } from "@/server/accounting/digital-assets";
import { resolveTransactionFxRate, round2 } from "@/server/accounting/fx";
import { getSideShiftShift } from "./sideshift";
import { verifyMooGoldTronUsdtSettlement } from "./tron-settlement";

export async function reconcileSideShiftMooGoldOnchainCredit(
  database: D1Database,
  runtime: Record<string, unknown>,
  reloadId: string,
  now = new Date(),
) {
  const db = createDrizzleDb(database);
  await database.prepare("UPDATE sideShiftSupplierReload SET supplierCreditStatus = ?, updatedAt = ? WHERE reloadId = ? AND supplierCreditStatus = ? AND supplierCreditAttemptedAt < ?")
    .bind("PENDING", now.getTime(), reloadId, "VERIFYING", now.getTime() - 5 * 60_000).run();
  const [reload] = await db.select().from(sideShiftSupplierReload)
    .where(eq(sideShiftSupplierReload.reloadId, reloadId)).limit(1);
  if (!reload || reload.status !== "SETTLED_PENDING_CONFIRMATION") return { status: "NOT_READY" as const };
  if (reload.supplierCreditStatus === "PAYMENT_CONFIRMED" || reload.supplierCreditStatus === "BALANCE_CONFIRMED") {
    return { status: reload.supplierCreditStatus as string, alreadyConfirmed: true };
  }
  if (reload.walletTransferStatus !== "CONFIRMED" || !reload.walletTransferHash || !reload.shiftId || !reload.depositAssetAccountId) {
    return { status: "WAITING_FOR_EVM_TRANSFER" as const };
  }
  const shift = await getSideShiftShift(runtime, reload.shiftId);
  if (shift.status !== "settled" || !shift.depositHash || !shift.settleHash) return { status: "WAITING_FOR_SIDESHIFT" as const };
  const normalizeHash = (value: string) => value.trim().replace(/^0x/i, "").toLowerCase();
  if (normalizeHash(shift.depositHash) !== normalizeHash(reload.walletTransferHash)) {
    throw new Error("SIDESHIFT_EVM_DEPOSIT_HASH_MISMATCH");
  }
  if (
    shift.depositCoin?.toUpperCase() !== reload.depositCoin?.toUpperCase()
    || shift.depositNetwork?.toLowerCase() !== reload.depositNetwork?.toLowerCase()
    || shift.settleCoin?.toUpperCase() !== "USDT"
    || shift.settleNetwork?.toLowerCase() !== "tron"
    || shift.settleAddress !== reload.moogoldPaymentAddress
    || String(shift.settleAmount) !== String(reload.settleAmount)
  ) throw new Error("SIDESHIFT_SETTLEMENT_DETAILS_MISMATCH");
  const transfer = await verifyMooGoldTronUsdtSettlement(runtime, {
    transactionId: shift.settleHash,
    destinationAddress: reload.moogoldPaymentAddress,
    expectedAmount: String(reload.settleAmount),
    minTimestamp: reload.createdAt,
  });
  if (!transfer) return { status: "WAITING_FOR_CONFIRMED_TRON_TRANSFER" as const };

  const [assetAccount] = await db.select().from(acctAccount).where(and(
    eq(acctAccount.accountId, reload.depositAssetAccountId),
    eq(acctAccount.accountType, "DIGITAL_ASSET"),
    eq(acctAccount.providerKey, "PAYMEGATE"),
    eq(acctAccount.isActive, true),
  )).limit(1);
  const payoutWallet = String(runtime.PAYMEGATE_EVM_PAYOUT_ADDRESS ?? runtime.SIDESHIFT_REFUND_ADDRESS ?? "").trim().toLowerCase();
  if (!assetAccount || !payoutWallet || assetAccount.walletAddress?.toLowerCase() !== payoutWallet
    || assetAccount.assetSymbol !== reload.depositCoin
    || assetAccount.network?.toLowerCase() !== String(reload.depositNetwork).toLowerCase()
    || assetAccount.tokenContractAddress?.toLowerCase() !== String(reload.depositTokenContractAddress ?? "").toLowerCase()) {
    throw new Error("SIDESHIFT_SOURCE_ASSET_ACCOUNT_MISMATCH");
  }
  const [existing] = await db.select().from(acctDigitalAssetEvent).where(and(
    eq(acctDigitalAssetEvent.eventType, "SUPPLIER_TOPUP"),
    eq(acctDigitalAssetEvent.supplierKey, "moogold"),
    eq(acctDigitalAssetEvent.supplierReference, reload.moogoldOrderId),
  )).limit(1);
  if (existing) {
    const matches = existing.sourceAccountId === assetAccount.accountId
      && existing.quantity === String(reload.depositAmount)
      && existing.outputAssetSymbol === "USDT"
      && existing.outputNetwork === "TRON"
      && existing.outputQuantity === String(reload.settleAmount)
      && existing.externalRef === reload.shiftId
      && existing.txHash === reload.walletTransferHash
      && Boolean(existing.journalEntryId)
      && Number(existing.outputValueMyr) > 0;
    if (!matches) throw new Error("SIDESHIFT_ACCOUNTING_EVENT_CONFLICT");
    await db.update(sideShiftSupplierReload).set({
      supplierCreditStatus: "PAYMENT_CONFIRMED",
      supplierCreditConfirmedAt: transfer.blockTimestamp,
      supplierCreditTxHash: transfer.transactionId,
      updatedAt: now,
    }).where(eq(sideShiftSupplierReload.reloadId, reloadId));
    await db.update(sideShiftAutoReloadClaim).set({ status: "PAYMENT_CONFIRMED", updatedAt: now }).where(eq(sideShiftAutoReloadClaim.reloadId, reloadId));
    return { status: "PAYMENT_CONFIRMED" as const, alreadyRecorded: true, eventId: existing.eventId };
  }

  const claim = await database.prepare(
    "UPDATE sideShiftSupplierReload SET supplierCreditStatus = ?, supplierCreditAttemptedAt = ?, updatedAt = ? WHERE reloadId = ? AND supplierCreditStatus = ? AND status = ? AND walletTransferStatus = ?",
  ).bind("VERIFYING", now.getTime(), now.getTime(), reloadId, "PENDING", "SETTLED_PENDING_CONFIRMATION", "CONFIRMED").run();
  if ((claim.meta?.changes ?? 0) !== 1) return { status: "CLAIMED_OR_ALREADY_PROCESSED" as const };
  try {
    const fx = await resolveTransactionFxRate(database, "USD", transfer.blockTimestamp.getTime());
    const outputValueMyr = round2(Number(transfer.quantity) * fx.rate);
    if (!Number.isFinite(outputValueMyr) || outputValueMyr <= 0) throw new Error("SIDESHIFT_SUPPLIER_PREPAYMENT_VALUE_INVALID");
    const event = await createDigitalAssetEvent(database, {
      eventDate: transfer.blockTimestamp,
      eventType: "SUPPLIER_TOPUP",
      sourceAccountId: assetAccount.accountId,
      quantity: String(reload.depositAmount),
      outputQuantity: transfer.quantity,
      outputAssetSymbol: "USDT",
      outputNetwork: "TRON",
      outputValueMyr,
      supplierKey: "moogold",
      supplierReference: reload.moogoldOrderId,
      externalRef: reload.shiftId,
      txHash: reload.walletTransferHash,
      counterpartyAddress: reload.moogoldPaymentAddress,
      exchangeRateSource: `USDT/USD 1:1 assumed × BNM monthly USD/MYR ${fx.rate} (${fx.yearMonth}, ${fx.source})`,
      evidenceRef: transfer.transactionId,
      notes: `Exact confirmed ${transfer.quantity} USDT TRC20 transfer verified at the unique MooGold reload address. SideShift EVM deposit ${reload.depositAmount} ${reload.depositCoin}/${reload.depositNetwork}; source FIFO cost and FX variance recorded separately. Supplier wallet display balance may update later.`,
      createdBy: "SIDESHIFT_TRONGRID_AUTO_RECONCILIATION",
    });
    await db.update(sideShiftSupplierReload).set({
      supplierCreditStatus: "PAYMENT_CONFIRMED",
      supplierCreditConfirmedAt: transfer.blockTimestamp,
      supplierCreditTxHash: transfer.transactionId,
      sourceAssetCostMyr: event.inputCostMyr,
      sideShiftStatus: shift.status,
      depositHash: shift.depositHash,
      settleHash: transfer.transactionId,
      lastCheckedAt: now,
      updatedAt: now,
      errorCode: null,
    }).where(eq(sideShiftSupplierReload.reloadId, reloadId));
    await db.update(sideShiftAutoReloadClaim).set({ status: "PAYMENT_CONFIRMED", updatedAt: now }).where(eq(sideShiftAutoReloadClaim.reloadId, reloadId));
    return { status: "PAYMENT_CONFIRMED" as const, eventId: event.eventId, journalEntryId: event.journalEntryId, outputValueMyr };
  } catch (cause) {
    await db.update(sideShiftSupplierReload).set({
      supplierCreditStatus: "PENDING",
      errorCode: cause instanceof Error ? cause.message.slice(0, 240) : "SIDESHIFT_SUPPLIER_CREDIT_RECONCILIATION_FAILED",
      updatedAt: now,
    }).where(eq(sideShiftSupplierReload.reloadId, reloadId));
    throw cause;
  }
}
