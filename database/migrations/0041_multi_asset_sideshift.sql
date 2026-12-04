-- Track exact EVM token contracts and generalise SideShift source assets.
ALTER TABLE acctAccount ADD COLUMN tokenContractAddress TEXT;
--> statement-breakpoint
ALTER TABLE sideShiftSupplierReload ADD COLUMN depositAssetAccountId TEXT;
--> statement-breakpoint
ALTER TABLE sideShiftSupplierReload ADD COLUMN depositCoin TEXT;
--> statement-breakpoint
ALTER TABLE sideShiftSupplierReload ADD COLUMN depositNetwork TEXT;
--> statement-breakpoint
ALTER TABLE sideShiftSupplierReload ADD COLUMN depositTokenContractAddress TEXT;
--> statement-breakpoint
ALTER TABLE sideShiftSupplierReload ADD COLUMN walletTransferHash TEXT;
--> statement-breakpoint
ALTER TABLE sideShiftSupplierReload ADD COLUMN walletTransferStatus TEXT NOT NULL DEFAULT 'NOT_SENT';
--> statement-breakpoint
ALTER TABLE sideShiftSupplierReload ADD COLUMN walletTransferFeeQuantity TEXT;
--> statement-breakpoint
ALTER TABLE sideShiftSupplierReload ADD COLUMN walletTransferFeeAsset TEXT;
--> statement-breakpoint
ALTER TABLE sideShiftSupplierReload ADD COLUMN walletTransferFeeMyr REAL;
--> statement-breakpoint
ALTER TABLE sideShiftSupplierReload ADD COLUMN sourceAssetCostMyr REAL;
--> statement-breakpoint
CREATE INDEX sideShiftSupplierReload_asset_status_idx ON sideShiftSupplierReload(depositAssetAccountId, status);
