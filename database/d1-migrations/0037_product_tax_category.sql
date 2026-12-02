-- Persist product-level tax classification and the order snapshot used for accounting.
-- Existing products are classified as digital goods; new paid orders snapshot this value.
ALTER TABLE `product_v2` ADD COLUMN `taxCategory` text DEFAULT 'Digital_Goods' NOT NULL;
ALTER TABLE `order` ADD COLUMN `productTaxCategory` text;
