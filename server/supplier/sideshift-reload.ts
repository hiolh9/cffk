import { and, desc, eq, inArray, isNull, lt, ne, or } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { sideShiftAutoReloadClaim, sideShiftSupplierReload } from "@/database/drizzle/schema-sideshift";
import { getSideShiftShift, isSideShiftConfigured } from "./sideshift";
import { canAutoFundSideShift, reconcileSideShiftEvmWalletTransfer, submitSideShiftEvmDeposit } from "./evm-transfer";
import { reconcileSideShiftMooGoldBalanceDelta, reconcileSideShiftMooGoldOnchainCredit } from "./sideshift-credit";

const POLLABLE = ["WAITING_DEPOSIT", "PENDING", "PROCESSING", "REVIEW", "SETTLING", "REFUNDING", "SETTLED_PENDING_CONFIRMATION"] as const;

export function canRetryUnattemptedSideShiftFunding(input: {
  status: string;
  walletTransferStatus: string;
  walletTransferHash: string | null;
  walletTransferAttemptedAt: Date | null;
  expiresAt: Date | null;
}, now = new Date()) {
  return input.status === "WAITING_DEPOSIT"
    && input.walletTransferStatus === "MANUAL_REQUIRED"
    && !input.walletTransferHash
    && input.walletTransferAttemptedAt === null
    && input.expiresAt !== null
    && input.expiresAt.getTime() > now.getTime() + 30_000;
}

function mapStatus(status: string) {
  switch (status.toLowerCase()) {
    case "waiting": return "WAITING_DEPOSIT";
    case "pending": return "PENDING";
    case "processing": return "PROCESSING";
    case "review": return "REVIEW";
    case "settling": return "SETTLING";
    case "settled": return "SETTLED_PENDING_CONFIRMATION";
    case "refund":
    case "refunding": return "REFUNDING";
    case "refunded": return "REFUNDED";
    case "expired": return "EXPIRED";
    case "multiple": return "MANUAL_REVIEW";
    default: return "MANUAL_REVIEW";
  }
}

/** SideShift does not offer webhooks for shifts; poll active fixed-rate reloads from the Worker cron. */
export async function processPendingSideShiftReloads(
  database: D1Database,
  runtime: Record<string, unknown>,
  now = new Date(),
) {
  if (!isSideShiftConfigured(runtime)) return { checked: 0, updated: 0, failed: 0, skipped: true as const };
  const db = createDrizzleDb(database);
  // Recover a Worker interruption during the balance-delta claim. A stale
  // claim is safe to retry because no supplier order can consume the balance
  // while the reload remains in an active reconciliation status.
  await db.update(sideShiftSupplierReload).set({
    status: "SETTLED_PENDING_CONFIRMATION",
    supplierCreditStatus: "PAYMENT_CONFIRMED",
    errorCode: "SIDESHIFT_BALANCE_RECONCILIATION_STALE_CLAIM_RECOVERED",
    updatedAt: now,
  }).where(and(
    eq(sideShiftSupplierReload.status, "RECONCILING"),
    eq(sideShiftSupplierReload.supplierCreditStatus, "VERIFYING"),
    lt(sideShiftSupplierReload.updatedAt, new Date(now.getTime() - 10 * 60_000)),
  ));
  // A Worker can be terminated after Turnkey has accepted a signing activity but
  // before its signed transaction is returned. Never re-sign that reload; mark
  // stale claims as unknown so an administrator can attach the already-broadcast hash.
  await db.update(sideShiftSupplierReload).set({
    walletTransferStatus: "BROADCAST_UNKNOWN",
    walletTransferErrorCode: "TURNKEY_SIGNING_STALE_CHECK_WALLET_ACTIVITY_BEFORE_RESEND",
    updatedAt: now,
  }).where(and(
    eq(sideShiftSupplierReload.walletTransferStatus, "SIGNING"),
    isNull(sideShiftSupplierReload.walletTransferHash),
    lt(sideShiftSupplierReload.walletTransferAttemptedAt, new Date(now.getTime() - 2 * 60_000)),
  ));
  const rows = await db.select().from(sideShiftSupplierReload)
    .where(or(
      and(
        inArray(sideShiftSupplierReload.status, [...POLLABLE]),
        or(
          ne(sideShiftSupplierReload.status, "SETTLED_PENDING_CONFIRMATION"),
          inArray(sideShiftSupplierReload.supplierCreditStatus, ["PENDING", "VERIFYING", "PAYMENT_CONFIRMED"]),
        ),
      ),
      eq(sideShiftSupplierReload.walletTransferStatus, "BROADCAST"),
    ))
    .orderBy(desc(sideShiftSupplierReload.createdAt))
    .limit(20);
  let updated = 0;
  let failed = 0;
  let transfersConfirmed = 0;
  let transfersSubmitted = 0;
  let transferFeesRecorded = 0;
  let supplierPaymentsConfirmed = 0;
  for (const row of rows) {
    if (!row.shiftId) continue;
    try {
      if ((POLLABLE as readonly string[]).includes(row.status)) {
        const shift = await getSideShiftShift(runtime, row.shiftId);
        const status = mapStatus(shift.status);
        await db.update(sideShiftSupplierReload).set({
          status,
          sideShiftStatus: shift.status,
          depositHash: shift.depositHash ?? row.depositHash,
          settleHash: shift.settleHash ?? row.settleHash,
          depositAmount: shift.depositAmount ?? row.depositAmount,
          settleAmount: shift.settleAmount ?? row.settleAmount,
          lastCheckedAt: now,
          updatedAt: now,
          errorCode: status === "MANUAL_REVIEW" ? `SIDESHIFT_STATUS_${String(shift.status).toUpperCase()}` : null,
        }).where(eq(sideShiftSupplierReload.reloadId, row.reloadId));
        updated += 1;
        if (status === "REFUNDED" || status === "EXPIRED") {
          await db.update(sideShiftAutoReloadClaim).set({ status: "CANCELLED", updatedAt: now })
            .where(eq(sideShiftAutoReloadClaim.reloadId, row.reloadId));
        } else if (status === "MANUAL_REVIEW") {
          await db.update(sideShiftAutoReloadClaim).set({ status: "MANUAL_REQUIRED", updatedAt: now })
            .where(eq(sideShiftAutoReloadClaim.reloadId, row.reloadId));
        }

        if (status === "SETTLED_PENDING_CONFIRMATION" && ["PENDING", "VERIFYING", "PAYMENT_CONFIRMED"].includes(row.supplierCreditStatus)) {
          try {
            const credit = await reconcileSideShiftMooGoldOnchainCredit(database, runtime, row.reloadId, now);
            if (credit.status === "PAYMENT_CONFIRMED" && !("alreadyConfirmed" in credit && credit.alreadyConfirmed)) supplierPaymentsConfirmed += 1;
            if (credit.status === "PAYMENT_CONFIRMED" || row.supplierCreditStatus === "PAYMENT_CONFIRMED") {
              await reconcileSideShiftMooGoldBalanceDelta(database, row.reloadId, now);
            }
          } catch (cause) {
            failed += 1;
            console.error("sideshift-moogold-onchain-credit-reconciliation", {
              reloadId: row.reloadId,
              error: cause instanceof Error ? cause.message : String(cause),
            });
          }
        }

        // A reload created while Turnkey was not configured remains MANUAL_REQUIRED.
        // Once the restricted signer is enabled, safely retry only this never-attempted
        // state. submitSideShiftEvmDeposit atomically claims MANUAL_REQUIRED and refuses
        // any row with a transaction hash or a prior signing/broadcast attempt.
        if (canRetryUnattemptedSideShiftFunding({
          status,
          walletTransferStatus: row.walletTransferStatus,
          walletTransferHash: row.walletTransferHash,
          walletTransferAttemptedAt: row.walletTransferAttemptedAt,
          expiresAt: row.expiresAt,
        }, now)) {
          const payoutWallet = String(runtime.PAYMEGATE_EVM_PAYOUT_ADDRESS ?? runtime.SIDESHIFT_REFUND_ADDRESS ?? "").trim();
          const readiness = await canAutoFundSideShift(runtime, payoutWallet);
          if (readiness.enabled) {
            try {
              await submitSideShiftEvmDeposit(database, runtime, row.reloadId, now);
              transfersSubmitted += 1;
            } catch (cause) {
              failed += 1;
              console.error("sideshift-wallet-transfer-auto-retry", {
                reloadId: row.reloadId,
                error: cause instanceof Error ? cause.message : String(cause),
              });
              const [current] = await db.select({ walletTransferStatus: sideShiftSupplierReload.walletTransferStatus })
                .from(sideShiftSupplierReload)
                .where(eq(sideShiftSupplierReload.reloadId, row.reloadId)).limit(1);
              if (current?.walletTransferStatus === "MANUAL_REQUIRED") {
                await db.update(sideShiftSupplierReload).set({
                  walletTransferErrorCode: cause instanceof Error ? cause.message.slice(0, 240) : "SIDESHIFT_AUTO_RETRY_FAILED",
                  updatedAt: now,
                }).where(eq(sideShiftSupplierReload.reloadId, row.reloadId));
              }
            }
          }
        }
      }
      if (row.walletTransferStatus === "BROADCAST") {
        try {
          const transfer = await reconcileSideShiftEvmWalletTransfer(database, runtime, row.reloadId, now);
          if (transfer.status === "CONFIRMED") {
            transfersConfirmed += 1;
            transferFeesRecorded += 1;
          }
        } catch (cause) {
          failed += 1;
          console.error("sideshift-wallet-transfer-reconciliation", {
            reloadId: row.reloadId,
            error: cause instanceof Error ? cause.message : String(cause),
          });
          await db.update(sideShiftSupplierReload).set({
            walletTransferErrorCode: cause instanceof Error ? cause.message.slice(0, 240) : "SIDESHIFT_TRANSFER_RECONCILIATION_FAILED",
            updatedAt: now,
          }).where(eq(sideShiftSupplierReload.reloadId, row.reloadId));
        }
      }
    } catch (cause) {
      failed += 1;
      await db.update(sideShiftSupplierReload).set({
        lastCheckedAt: now,
        errorCode: cause instanceof Error ? cause.message.slice(0, 240) : "SIDESHIFT_POLL_FAILED",
        updatedAt: now,
      }).where(eq(sideShiftSupplierReload.reloadId, row.reloadId));
    }
  }
  return { checked: rows.length, updated, failed, transfersSubmitted, transfersConfirmed, transferFeesRecorded, supplierPaymentsConfirmed, skipped: false as const };
}
