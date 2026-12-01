-- Allow merchants to disable pre-checkout supplier account validation per SKU.
-- Existing rows keep the previous behaviour (validation enabled).

ALTER TABLE `productSku`
  ADD COLUMN `supplierValidationEnabled` integer NOT NULL DEFAULT 1;
