import { and, asc, eq, inArray, lt } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { sideShiftGasTopup } from "@/database/drizzle/schema-sideshift";
import { reconcileSideShiftGasTopupSettlement, reconcileSideShiftGasTopupSource, submitSideShiftGasTopupDeposit } from "./evm-transfer";
import { transitionGasTopup } from "./gas-topup-lifecycle";

/**
 * Advances only already-persisted gas top-ups. It never creates a new quote or
 * chooses a source account. Signing remains explicitly gated by the global
 * auto-transfer switch; reconciliation is read-only except idempotent ledger
 * postings already guarded by external references.
 */
export async function processPendingSideShiftGasTopups(
  database: D1Database,
  runtime: Record<string, unknown>,
  now = new Date(),
) {
  const db = createDrizzleDb(database);
  const rows = await db.select().from(sideShiftGasTopup)
    .where(inArray(sideShiftGasTopup.status, [
      "PLANNED", "QUOTED", "SIGNING", "BROADCAST", "SOURCE_CONFIRMED", "SETTLING", "RECONCILING",
    ]))
    .orderBy(asc(sideShiftGasTopup.updatedAt))
    .limit(20);

  let submitted = 0;
  let sourceConfirmed = 0;
  let completed = 0;
  let pending = 0;
  let failed = 0;
  let paused = 0;
  const autoSigningEnabled = runtime.SIDESHIFT_AUTO_TRANSFER_ENABLED === true
    || String(runtime.SIDESHIFT_AUTO_TRANSFER_ENABLED ?? "").trim().toLowerCase() === "true";
  const signerPreflightAcknowledged = String(runtime.SIDESHIFT_GAS_SIGNER_PREFLIGHT_ACK ?? "")
    === "TURNKEY_ALL_NETWORK_SIGNER_PREFLIGHT_PASSED";

  for (const row of rows) {
    try {
      if (row.status === "PLANNED") {
        if (row.updatedAt.getTime() < now.getTime() - 2 * 60_000) {
          await transitionGasTopup(database, row.topupId, "PAUSED_MANUAL_REVIEW", {
            failureCode: "GAS_TOPUP_INTENT_STALE_CHECK_SIDESHIFT_ACTIVITY",
            operatorNote: "The planned intent did not bind a verified SideShift quote. Check SideShift for an orphaned shift before any retry; the scheduler will not create another shift.",
          }, now);
          paused += 1;
        } else {
          pending += 1;
        }
        continue;
      }

      if (row.status === "SIGNING") {
        if (row.updatedAt.getTime() < now.getTime() - 2 * 60_000) {
          await transitionGasTopup(database, row.topupId, "PAUSED_MANUAL_REVIEW", {
            failureCode: "GAS_TOPUP_SIGNING_STALE_CHECK_TURNKEY_ACTIVITY",
            operatorNote: "Signing state is stale. Check Turnkey activity and the chain before any retry; the scheduler will not sign again.",
          }, now);
          paused += 1;
        }
        continue;
      }

      if (row.status === "QUOTED") {
        if (row.quoteExpiresAt && row.quoteExpiresAt.getTime() <= now.getTime() + 30_000) {
          await transitionGasTopup(database, row.topupId, "EXPIRED", {
            failureCode: "GAS_TOPUP_QUOTE_EXPIRED",
            operatorNote: "The fixed quote expired before signing. A new top-up requires a fresh administrator-authorized intent.",
          }, now);
          pending += 1;
          continue;
        }
        if (!autoSigningEnabled || !signerPreflightAcknowledged) continue;
        await submitSideShiftGasTopupDeposit(database, runtime, row.topupId, now);
        submitted += 1;
        continue;
      }

      if (row.status === "BROADCAST") {
        const result = await reconcileSideShiftGasTopupSource(database, runtime, row.topupId, now);
        if (result.status === "SOURCE_CONFIRMED") sourceConfirmed += 1;
        else if (result.status === "PAUSED_MANUAL_REVIEW") paused += 1;
        else pending += 1;
        if (result.status !== "SOURCE_CONFIRMED") continue;
      }

      const [current] = await db.select().from(sideShiftGasTopup)
        .where(eq(sideShiftGasTopup.topupId, row.topupId)).limit(1);
      if (current && ["SOURCE_CONFIRMED", "SETTLING", "RECONCILING"].includes(current.status)) {
        const result = await reconcileSideShiftGasTopupSettlement(database, runtime, row.topupId, now);
        if (result.status === "COMPLETED") completed += 1;
        else if (result.status === "PAUSED_MANUAL_REVIEW") paused += 1;
        else pending += 1;
      }
    } catch (cause) {
      failed += 1;
      console.error("scheduled-sideshift-gas-topup", {
        topupId: row.topupId,
        status: row.status,
        error: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }

  return {
    checked: rows.length,
    submitted,
    sourceConfirmed,
    completed,
    pending,
    paused,
    failed,
    autoSigningEnabled,
  };
}
