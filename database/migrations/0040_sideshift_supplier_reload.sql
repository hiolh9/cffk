-- Persist SideShift fixed-rate conversions to MooGold dynamic TRON reload requests.
CREATE TABLE sideShiftSupplierReload (
  reloadId TEXT PRIMARY KEY NOT NULL,
  supplierAccountId TEXT NOT NULL,
  moogoldOrderId TEXT NOT NULL UNIQUE,
  moogoldPaymentAddress TEXT NOT NULL,
  moogoldAmount TEXT NOT NULL,
  walletCurrency TEXT NOT NULL,
  shiftId TEXT UNIQUE,
  quoteId TEXT,
  status TEXT NOT NULL,
  sideShiftStatus TEXT,
  depositAddress TEXT,
  depositAmount TEXT,
  settleAmount TEXT,
  rate TEXT,
  expiresAt INTEGER,
  depositHash TEXT,
  settleHash TEXT,
  refundAddress TEXT,
  supplierBalanceBeforeMinor INTEGER,
  supplierBalanceAfterMinor INTEGER,
  estimatedCreditMyr REAL,
  fxRateToMyr REAL,
  lastCheckedAt INTEGER,
  errorCode TEXT,
  notes TEXT,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL,
  completedAt INTEGER
);
--> statement-breakpoint
CREATE INDEX sideShiftSupplierReload_status_created_idx ON sideShiftSupplierReload(status, createdAt);
--> statement-breakpoint
CREATE INDEX sideShiftSupplierReload_supplier_idx ON sideShiftSupplierReload(supplierAccountId, createdAt);
--> statement-breakpoint
CREATE UNIQUE INDEX sideShiftSupplierReload_shift_unique ON sideShiftSupplierReload(shiftId);
