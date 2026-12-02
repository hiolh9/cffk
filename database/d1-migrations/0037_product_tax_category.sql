-- Persist the product tax category used when calculating Malaysian digital-goods tax treatment.
-- Existing products default to Digital_Goods; this migration is additive and safe for live data.
ALTER TABLE `product_v2` ADD COLUMN `taxCategory` text DEFAULT 'Digital_Goods' NOT NULL;
