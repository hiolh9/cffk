-- Track independently verified TRON supplier payment and wallet-credit reconciliation.
ALTER TABLE sideShiftSupplierReload ADD COLUMN supplierCreditStatus TEXT NOT NULL DEFAULT 'PENDING';
--> statement-breakpoint
ALTER TABLE sideShiftSupplierReload ADD COLUMN supplierCreditAttemptedAt INTEGER;
--> statement-breakpoint
ALTER TABLE sideShiftSupplierReload ADD COLUMN supplierCreditConfirmedAt INTEGER;
--> statement-breakpoint
ALTER TABLE sideShiftSupplierReload ADD COLUMN supplierCreditTxHash TEXT;
--> statement-breakpoint
CREATE INDEX sideShiftSupplierReload_credit_status_idx ON sideShiftSupplierReload(supplierCreditStatus, supplierCreditAttemptedAt);
