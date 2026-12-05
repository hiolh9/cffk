-- One shared lock namespace for all workflows that can spend a Turnkey EVM asset account.
-- Deliberately no lease expiry: ambiguous signing/broadcast outcomes require operator reconciliation.
CREATE TABLE sideShiftSourceAccountLock (
  sourceAccountId TEXT PRIMARY KEY NOT NULL,
  ownerType TEXT NOT NULL CHECK (ownerType IN ('SUPPLIER_RELOAD', 'GAS_TOPUP')),
  ownerId TEXT NOT NULL,
  acquiredAt INTEGER NOT NULL
);
CREATE UNIQUE INDEX sideShiftSourceAccountLock_owner_unique
ON sideShiftSourceAccountLock(ownerType, ownerId);
