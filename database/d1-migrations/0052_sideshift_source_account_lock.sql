-- Shared locks for both the source token and the native gas account.
-- No lease expiry: ambiguous signing/broadcast outcomes require reconciliation.
CREATE TABLE sideShiftSourceAccountLock (
  sourceAccountId TEXT PRIMARY KEY NOT NULL,
  ownerType TEXT NOT NULL CHECK (ownerType IN ('SUPPLIER_RELOAD', 'GAS_TOPUP')),
  ownerId TEXT NOT NULL,
  acquiredAt INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX sideShiftSourceAccountLock_owner_idx
ON sideShiftSourceAccountLock(ownerType, ownerId);
