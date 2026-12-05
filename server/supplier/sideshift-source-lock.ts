/**
 * Atomic cross-workflow lock for EVM asset accounts used by SideShift.
 * No TTL is intentional: an ambiguous signer/broadcast outcome must not
 * silently release funds for another workflow to spend.
 */
export type SideShiftSourceLockOwnerType = "SUPPLIER_RELOAD" | "GAS_TOPUP";

export async function acquireSideShiftSourceAccountLock(
  database: D1Database,
  sourceAccountId: string,
  ownerType: SideShiftSourceLockOwnerType,
  ownerId: string,
  now = new Date(),
) {
  if (!sourceAccountId || !ownerId) throw new Error("SIDESHIFT_SOURCE_LOCK_INPUT_INVALID");
  const result = await database.prepare(
    "INSERT OR IGNORE INTO sideShiftSourceAccountLock (sourceAccountId, ownerType, ownerId, acquiredAt) VALUES (?, ?, ?, ?)",
  ).bind(sourceAccountId, ownerType, ownerId, now.getTime()).run();
  if ((result.meta?.changes ?? 0) !== 1) {
    throw new Error("SIDESHIFT_SOURCE_ACCOUNT_LOCKED");
  }
  return true;
}

/** Release only the exact workflow's lock; never delete another workflow's lock. */
export async function releaseSideShiftSourceAccountLock(
  database: D1Database,
  sourceAccountId: string,
  ownerType: SideShiftSourceLockOwnerType,
  ownerId: string,
) {
  if (!sourceAccountId || !ownerId) return false;
  const result = await database.prepare(
    "DELETE FROM sideShiftSourceAccountLock WHERE sourceAccountId = ? AND ownerType = ? AND ownerId = ?",
  ).bind(sourceAccountId, ownerType, ownerId).run();
  return (result.meta?.changes ?? 0) === 1;
}
