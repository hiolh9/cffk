-- Persist product-level tax classification and the order snapshot used for accounting.
-- Existing products are classified as digital goods; new paid orders snapshot this value.
ALTER TABLE `product_v2` ADD COLUMN `taxCategory` text DEFAULT 'Digital_Goods' NOT NULL;
ALTER TABLE `order` ADD COLUMN `productTaxCategory` text;
ALTER TABLE `order` ADD COLUMN `customerIpCountry` text;
ALTER TABLE `order` ADD COLUMN `cardIssuingCountry` text;
ALTER TABLE `order` ADD COLUMN `taxResidencyRegion` text;
ALTER TABLE `order` ADD COLUMN `localTaxCollectedMyrCents` integer DEFAULT 0 NOT NULL;
ALTER TABLE `order` ADD COLUMN `taxType` text DEFAULT 'None' NOT NULL;
ALTER TABLE `order` ADD COLUMN `grossAmountMyrCents` integer;
ALTER TABLE `order` ADD COLUMN `taxExemptReason` text;
ALTER TABLE `order` ADD COLUMN `sstApplicable` integer DEFAULT 0 NOT NULL;
ALTER TABLE `order` ADD COLUMN `sstAmountMyrCents` integer DEFAULT 0 NOT NULL;
