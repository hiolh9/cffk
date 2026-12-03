import { and, desc, eq, inArray, or } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { sideShiftSupplierReload } from "@/database/drizzle/schema-sideshift";
import { getSideShiftShift, isSideShiftConfigured } from "./sideshift";
import { reconcileSideShiftEvmWalletTransfer } from "./evm-transfer";

const POLLABLE = ["WAITING_DEPOSIT", "PENDING", "PROCESSING", "REVIEW", "SETTLING", "REFUNDING"] as const;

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
  const rows = await db.select().from(sideShiftSupplierReload)
    .where(or(
      inArray(sideShiftSupplierReload.status, [...POLLABLE]),
      eq(sideShiftSupplierReload.walletTransferStatus, "BROADCAST"),
    ))
    .orderBy(desc(sideShiftSupplierReload.createdAt))
    .limit(20);
  let updated = 0;
  let failed = 0;
  let transfersConfirmed = 0;
  let transferFeesRecorded = 0;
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
  return { checked: rows.length, updated, failed, transfersConfirmed, transferFeesRecorded, skipped: false as const };
}
