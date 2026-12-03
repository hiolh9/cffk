-- Guarded, opt-in MooGold auto-reload policy and idempotent execution claims.
CREATE TABLE sideShiftAutoReloadPolicy (
  policyId TEXT PRIMARY KEY NOT NULL DEFAULT 'moogold',
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  minimumBalanceMinor INTEGER NOT NULL DEFAULT 0 CHECK (minimumBalanceMinor >= 0),
  targetBalanceMinor INTEGER NOT NULL DEFAULT 0 CHECK (targetBalanceMinor >= 0),
  maxReloadMinor INTEGER NOT NULL DEFAULT 0 CHECK (maxReloadMinor >= 0),
  maxDailyReloadMinor INTEGER NOT NULL DEFAULT 0 CHECK (maxDailyReloadMinor >= 0),
  cooldownMinutes INTEGER NOT NULL DEFAULT 1440 CHECK (cooldownMinutes >= 0),
  maximumUsdtMyrRate REAL,
  updatedBy TEXT,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL,
  CHECK (targetBalanceMinor >= minimumBalanceMinor),
  CHECK (maxDailyReloadMinor >= maxReloadMinor)
);

CREATE TABLE sideShiftAutoReloadClaim (
  claimId TEXT PRIMARY KEY NOT NULL,
  supplierAccountId TEXT NOT NULL,
  businessDate TEXT NOT NULL,
  idempotencyKey TEXT NOT NULL,
  requestedMyrMinor INTEGER NOT NULL CHECK (requestedMyrMinor > 0),
  requestedUsdt TEXT,
  status TEXT NOT NULL DEFAULT 'CLAIMED',
  reloadId TEXT,
  errorCode TEXT,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL
);

CREATE UNIQUE INDEX sideShiftAutoReloadClaim_idempotency_unique
  ON sideShiftAutoReloadClaim(idempotencyKey);
CREATE INDEX sideShiftAutoReloadClaim_supplier_date_idx
  ON sideShiftAutoReloadClaim(supplierAccountId, businessDate, status);
