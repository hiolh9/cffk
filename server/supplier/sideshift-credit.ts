import { and, eq } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { acctAccount } from "@/database/drizzle/schema-settlement";
import { acctDigitalAssetEvent } from "@/database/drizzle/schema-digital-assets";
import { sideShiftAutoReloadClaim, sideShiftSupplierReload } from "@/database/drizzle/schema-sideshift";
import { supplierAccount } from "@/database/drizzle/schema-tables-b2";
import { createDigitalAssetEvent } from "@/server/accounting/digital-assets";
import { createSupplierAdapterFromAccount } from "./providers/factory";
import { MoogoldAdapter } from "./providers/moogold";
import { getSideShiftShift } from "./sideshift";
import { verifyMooGoldTronUsdtSettlement } from "./tron-settlement";
import { releaseSideShiftSourceAccountLock } from "./sideshift-source-lock";

/** Reject balance movements that cannot reasonably be attributed to this fixed-quote reload. */
export function isMooGoldReloadBalanceDeltaAcceptable(expectedMyr: number, actualMyr: number) {
  if (!Number.isFinite(expectedMyr) || !Number.isFinite(actualMyr) || expectedMyr <= 0 || actualMyr <= 0) return false;
  const tolerance = Math.max(2, expectedMyr * 0.05);
  return Math.abs(actualMyr - expectedMyr) <= tolerance;
}

export function getMooGoldReloadBalanceDeltaDisposition(expectedMyr: number, actualMyr: number) {
  if (!Number.isFinite(actualMyr) || actualMyr <= 0) return "WAITING_FOR_MOOGOLD_BALANCE" as const;
  return isMooGoldReloadBalanceDeltaAcceptable(expectedMyr, actualMyr)
    ? "BALANCE_CONFIRMED" as const
    : "MANUAL_REVIEW_REQUIRED" as const;
}

export function isSideShiftCreditManualReviewError(errorCode: string) {
  return errorCode.includes("MANUAL_REVIEW")
    || errorCode === "SIDESHIFT_MOOGOLD_BALANCE_DELTA_OUTSIDE_EXPECTED_RANGE"
    || errorCode === "SIDESHIFT_ACCOUNTING_EVENT_CONFLICT"
    || errorCode === "SIDESHIFT_SOURCE_ASSET_ACCOUNT_MISMATCH"
    || errorCode === "SIDESHIFT_RELOAD_NOT_FOUND"
    || errorCode === "SUPPLIER_ACCOUNT_NOT_FOUND"
    || errorCode === "SUPPLIER_ACCOUNT_INPUT_INVALID";
}

/**
 * Verify the complete SideShift → TRON payment first. This stage deliberately
 * does not post Supplier Prepaid: the supplier's MYR wallet must show the
 * corresponding balance increase before the operational reload is completed.
 */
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

  const claim = await database.prepare(
    "UPDATE sideShiftSupplierReload SET supplierCreditStatus = ?, supplierCreditAttemptedAt = ?, supplierCreditConfirmedAt = ?, supplierCreditTxHash = ?, sideShiftStatus = ?, depositHash = ?, settleHash = ?, lastCheckedAt = ?, updatedAt = ? WHERE reloadId = ? AND supplierCreditStatus = ? AND status = ? AND walletTransferStatus = ?",
  ).bind("PAYMENT_CONFIRMED", now.getTime(), transfer.blockTimestamp.getTime(), transfer.transactionId, shift.status, shift.depositHash, transfer.transactionId, now.getTime(), now.getTime(), reloadId, "PENDING", "SETTLED_PENDING_CONFIRMATION", "CONFIRMED").run();
  if ((claim.meta?.changes ?? 0) !== 1) {
    const [latest] = await db.select({ supplierCreditStatus: sideShiftSupplierReload.supplierCreditStatus })
      .from(sideShiftSupplierReload).where(eq(sideShiftSupplierReload.reloadId, reloadId)).limit(1);
    return { status: latest?.supplierCreditStatus ?? "CLAIMED_OR_ALREADY_PROCESSED" };
  }
  await db.update(sideShiftAutoReloadClaim).set({ status: "PAYMENT_CONFIRMED", updatedAt: now })
    .where(eq(sideShiftAutoReloadClaim.reloadId, reloadId));
  return { status: "PAYMENT_CONFIRMED" as const, transferHash: transfer.transactionId };
}

/**
 * Poll MooGold's live MYR balance after the independently verified TRON
 * transfer. A matching before/after delta completes the operational reload,
 * posts the existing FIFO/Supplier Prepaid journal, and releases queued orders.
 * Accounting records remain available for later admin review; no admin click is
 * required for normal fulfilment.
 */
export async function reconcileSideShiftMooGoldBalanceDelta(
  database: D1Database,
  reloadId: string,
  now = new Date(),
) {
  const db = createDrizzleDb(database);
  const claim = await database.prepare(
    "UPDATE sideShiftSupplierReload SET status = 'RECONCILING', supplierCreditStatus = 'VERIFYING', supplierCreditAttemptedAt = ?, updatedAt = ? WHERE reloadId = ? AND status = 'SETTLED_PENDING_CONFIRMATION' AND supplierCreditStatus = 'PAYMENT_CONFIRMED'",
  ).bind(now.getTime(), now.getTime(), reloadId).run();
  if ((claim.meta?.changes ?? 0) !== 1) return { status: "CLAIMED_OR_ALREADY_PROCESSED" as const };

  try {
    const [reload] = await db.select().from(sideShiftSupplierReload)
      .where(eq(sideShiftSupplierReload.reloadId, reloadId)).limit(1);
    if (!reload || !reload.shiftId || !reload.depositAssetAccountId) throw new Error("SIDESHIFT_RELOAD_NOT_FOUND");
    const [account] = await db.select().from(supplierAccount)
      .where(eq(supplierAccount.id, reload.supplierAccountId)).limit(1);
    if (!account || account.provider !== "moogold" || account.currency !== "MYR") throw new Error("SUPPLIER_ACCOUNT_NOT_FOUND");
    const adapter = await createSupplierAdapterFromAccount(account);
    if (!(adapter instanceof MoogoldAdapter)) throw new Error("SUPPLIER_ACCOUNT_INPUT_INVALID");
    const balance = await adapter.testConnection();
    const beforeMinor = Number(reload.supplierBalanceBeforeMinor);
    const afterMinor = Number(balance.balance.amountMinor);
    if (balance.balance.currency !== "MYR" || !Number.isSafeInteger(beforeMinor) || beforeMinor < 0
      || !Number.isSafeInteger(afterMinor) || afterMinor <= beforeMinor) {
      await db.update(sideShiftSupplierReload).set({
        status: "SETTLED_PENDING_CONFIRMATION",
        supplierCreditStatus: "PAYMENT_CONFIRMED",
        lastCheckedAt: now,
        errorCode: "SIDESHIFT_MOOGOLD_CREDIT_NOT_VISIBLE",
        updatedAt: now,
      }).where(eq(sideShiftSupplierReload.reloadId, reloadId));
      return { status: "WAITING_FOR_MOOGOLD_BALANCE" as const };
    }
    const creditedMinor = afterMinor - beforeMinor;
    const expectedMyr = Number(reload.estimatedCreditMyr ?? 0);
    const actualMyr = creditedMinor / 100;
    const disposition = getMooGoldReloadBalanceDeltaDisposition(expectedMyr, actualMyr);
    if (disposition === "MANUAL_REVIEW_REQUIRED") {
      // A positive but materially different balance movement is not a transient
      // visibility delay. Stop polling and hold the claim for explicit review.
      await db.update(sideShiftSupplierReload).set({
        status: "MANUAL_REVIEW",
        supplierCreditStatus: "PAYMENT_CONFIRMED",
        supplierBalanceAfterMinor: afterMinor,
        lastCheckedAt: now,
        errorCode: "SIDESHIFT_MOOGOLD_BALANCE_DELTA_OUTSIDE_EXPECTED_RANGE",
        updatedAt: now,
      }).where(eq(sideShiftSupplierReload.reloadId, reloadId));
      await db.update(sideShiftAutoReloadClaim).set({
        status: "MANUAL_REQUIRED",
        errorCode: "SIDESHIFT_MOOGOLD_BALANCE_DELTA_OUTSIDE_EXPECTED_RANGE",
        updatedAt: now,
      }).where(eq(sideShiftAutoReloadClaim.reloadId, reloadId));
      return { status: "MANUAL_REVIEW_REQUIRED" as const, expectedMyr, actualMyr };
    }

    const [assetAccount] = await db.select().from(acctAccount).where(and(
      eq(acctAccount.accountId, reload.depositAssetAccountId),
      eq(acctAccount.accountType, "DIGITAL_ASSET"),
      eq(acctAccount.providerKey, "PAYMEGATE"),
      eq(acctAccount.isActive, true),
    )).limit(1);
    if (!assetAccount || !assetAccount.assetSymbol || !assetAccount.network
      || assetAccount.assetSymbol !== reload.depositCoin
      || assetAccount.network.toLowerCase() !== String(reload.depositNetwork).toLowerCase()
      || (assetAccount.tokenContractAddress?.toLowerCase() ?? null) !== (reload.depositTokenContractAddress?.toLowerCase() ?? null)) {
      throw new Error("SIDESHIFT_SOURCE_ASSET_ACCOUNT_MISMATCH");
    }
    // The exact SideShift/TRON route was already verified by the preceding
    // payment-confirmation stage; retain stored hashes as the immutable evidence.
    const [existing] = await db.select().from(acctDigitalAssetEvent).where(and(
      eq(acctDigitalAssetEvent.eventType, "SUPPLIER_TOPUP"),
      eq(acctDigitalAssetEvent.supplierKey, "moogold"),
      eq(acctDigitalAssetEvent.supplierReference, reload.moogoldOrderId),
    )).limit(1);
    let event: Awaited<ReturnType<typeof createDigitalAssetEvent>>;
    if (existing?.journalEntryId) {
      if (existing.sourceAccountId !== assetAccount.accountId
        || existing.quantity !== String(reload.depositAmount)
        || existing.outputAssetSymbol !== "USDT"
        || existing.outputNetwork !== "TRON"
        || existing.outputQuantity !== String(reload.settleAmount)
        || existing.externalRef !== reload.shiftId
        || existing.txHash !== reload.walletTransferHash) throw new Error("SIDESHIFT_ACCOUNTING_EVENT_CONFLICT");
      // Legacy versions could post Supplier Prepaid from the chain estimate
      // before the supplier wallet showed its MYR credit. Never auto-release
      // those rows if the already-posted journal differs from the verified delta.
      if (Math.abs(Number(existing.outputValueMyr) - actualMyr) > 0.01) {
        throw new Error("SIDESHIFT_EXISTING_PREPAYMENT_DIFFERS_FROM_ACTUAL_CREDIT_MANUAL_REVIEW");
      }
      event = {
        eventId: existing.eventId,
        journalEntryId: existing.journalEntryId,
        eventType: "SUPPLIER_TOPUP",
        inputCostMyr: Number(existing.inputCostMyr),
        outputValueMyr: Number(existing.outputValueMyr),
        counterValueMyr: Number(existing.counterValueMyr),
        realisedGainLossMyr: Number(existing.realisedGainLossMyr),
        alreadyRecorded: true,
      };
    } else {
      event = await createDigitalAssetEvent(database, {
        eventDate: now,
        eventType: "SUPPLIER_TOPUP",
        sourceAccountId: assetAccount.accountId,
        quantity: String(reload.depositAmount),
        outputQuantity: String(reload.settleAmount),
        outputAssetSymbol: "USDT",
        outputNetwork: "TRON",
        outputValueMyr: actualMyr,
        supplierKey: "moogold",
        supplierReference: reload.moogoldOrderId,
        externalRef: reload.shiftId,
        txHash: reload.walletTransferHash,
        counterpartyAddress: reload.moogoldPaymentAddress,
        exchangeRateSource: "MooGold MYR balance before/after; actual credited amount",
        evidenceRef: reload.supplierCreditTxHash ?? reload.settleHash,
        notes: `SideShift reload ${reload.depositAmount} ${reload.depositCoin}/${reload.depositNetwork} → ${reload.settleAmount} USDT/TRON; confirmed MooGold balance increase RM${actualMyr.toFixed(2)}.`,
        createdBy: "SIDESHIFT_AUTOMATIC_BALANCE_RECONCILIATION",
      });
    }

    await db.update(supplierAccount).set({
      balanceMinor: String(afterMinor),
      balanceSyncedAt: now,
      healthStatus: "healthy",
      consecutiveFailures: 0,
      lastErrorCode: null,
      lastErrorAt: null,
      updatedAt: now,
    }).where(eq(supplierAccount.id, account.id));
    await db.update(sideShiftSupplierReload).set({
      status: "COMPLETED",
      supplierCreditStatus: "BALANCE_CONFIRMED",
      supplierCreditConfirmedAt: reload.supplierCreditConfirmedAt ?? now,
      supplierCreditTxHash: reload.supplierCreditTxHash ?? reload.settleHash,
      sourceAssetCostMyr: event.inputCostMyr,
      supplierBalanceAfterMinor: afterMinor,
      lastCheckedAt: now,
      updatedAt: now,
      completedAt: now,
      errorCode: null,
      notes: [reload.notes, `Automatic balance delta confirmed: RM${actualMyr.toFixed(2)}.`].filter(Boolean).join(" "),
    }).where(eq(sideShiftSupplierReload.reloadId, reloadId));
    await db.update(sideShiftAutoReloadClaim).set({ status: "COMPLETED", updatedAt: now })
      .where(eq(sideShiftAutoReloadClaim.reloadId, reloadId));
    // Release only after MooGold's actual MYR balance delta and the Supplier
    // Prepayment ledger event have both been reconciled successfully.
    await releaseSideShiftSourceAccountLock(database, reload.depositAssetAccountId, "SUPPLIER_RELOAD", reloadId);
    return { status: "COMPLETED" as const, eventId: event.eventId, journalEntryId: event.journalEntryId, creditedMyr: actualMyr };
  } catch (cause) {
    const failureCode = cause instanceof Error ? cause.message.slice(0, 240) : "SIDESHIFT_MOOGOLD_BALANCE_RECONCILIATION_FAILED";
    if (isSideShiftCreditManualReviewError(failureCode)) {
      await db.update(sideShiftSupplierReload).set({
        status: "MANUAL_REVIEW",
        supplierCreditStatus: "PAYMENT_CONFIRMED",
        errorCode: failureCode,
        updatedAt: now,
      }).where(eq(sideShiftSupplierReload.reloadId, reloadId));
      await db.update(sideShiftAutoReloadClaim).set({
        status: "MANUAL_REQUIRED",
        errorCode: failureCode,
        updatedAt: now,
      }).where(eq(sideShiftAutoReloadClaim.reloadId, reloadId));
    } else {
      // Transient provider/API failures remain eligible for the next scheduled poll.
      await db.update(sideShiftSupplierReload).set({
        status: "SETTLED_PENDING_CONFIRMATION",
        supplierCreditStatus: "PAYMENT_CONFIRMED",
        errorCode: failureCode,
        updatedAt: now,
      }).where(eq(sideShiftSupplierReload.reloadId, reloadId));
    }
    throw cause;
  }
}
