-- Allow imported product variations to override product-level buyer form fields.
ALTER TABLE `productSku` ADD COLUMN `buyerFormJson` text;
