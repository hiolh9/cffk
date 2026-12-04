-- Persist exact token precision and signer state for automated EVM transfers.
ALTER TABLE sideShiftSupplierReload ADD COLUMN depositAssetDecimals INTEGER;
--> statement-breakpoint
ALTER TABLE sideShiftSupplierReload ADD COLUMN walletTransferAttemptedAt INTEGER;
--> statement-breakpoint
ALTER TABLE sideShiftSupplierReload ADD COLUMN walletTransferErrorCode TEXT;
--> statement-breakpoint
CREATE INDEX sideShiftSupplierReload_wallet_transfer_idx ON sideShiftSupplierReload(walletTransferStatus, walletTransferAttemptedAt);
