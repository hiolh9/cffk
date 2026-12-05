/**
 * Atomic cross-workflow locks for EVM asset accounts used by SideShift.
 * No TTL is intentional: ambiguous signer/broadcast outcomes must not
 * silently release funds for another workflow to spend.
 */
export type SideShiftSourceLockOwnerType = "SUPPLIER_RELOAD" | "GAS_TOPUP";

/**
 * Claim all accounts in stable sorted order. This also serializes the native
 * gas account shared by different ERC-20 assets on the same EVM network.
 */
export async function acquireSideShiftSourceAccountLocks(
  database: D1Database,
  sourceAccountIds: string[],
  ownerType: SideShiftSourceLockOwnerType,
  ownerId: string,
  now = new Date(),
) {
  const accountIds = [...new Set(sourceAccountIds.filter(Boolean))].sort();
  if (!accountIds.length || !ownerId) throw new Error("SIDESHIFT_SOURCE_LOCK_INPUT_INVALID");
  const acquired: string[] = [];
  try {
    for (const sourceAccountId of accountIds) {
      const result = await database.prepare(
        "INSERT OR IGNORE INTO sideShiftSourceAccountLock (sourceAccountId, ownerType, ownerId, acquiredAt) VALUES (?, ?, ?, ?)",
      ).bind(sourceAccountId, ownerType, ownerId, now.getTime()).run();
      if ((result.meta?.changes ?? 0) !== 1) {
        throw new Error("SIDESHIFT_SOURCE_ACCOUNT_LOCKED");
      }
      acquired.push(sourceAccountId);
    }
    return true;
  } catch (cause) {
    // Roll back only locks this invocation definitely acquired. If a D1 write
    // response was ambiguous, leave the row in place for manual reconciliation.
    for (const sourceAccountId of acquired.reverse()) {
      await database.prepare(
        "DELETE FROM sideShiftSourceAccountLock WHERE sourceAccountId = ? AND ownerType = ? AND ownerId = ?",
      ).bind(sourceAccountId, ownerType, ownerId).run();
    }
    throw cause;
  }
}

/** Release every lock owned by this completed/known-safe workflow. */
export async function releaseSideShiftSourceAccountLocks(
  database: D1Database,
  ownerType: SideShiftSourceLockOwnerType,
  ownerId: string,
) {
  if (!ownerId) return false;
  const result = await database.prepare(
    "DELETE FROM sideShiftSourceAccountLock WHERE ownerType = ? AND ownerId = ?",
  ).bind(ownerType, ownerId).run();
  return (result.meta?.changes ?? 0) > 0;
}
