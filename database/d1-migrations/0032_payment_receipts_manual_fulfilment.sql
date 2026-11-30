-- 0032: payment receipts, manual fulfilment mode, and dated opening balances.
-- Additive only. Existing orders default to AUTO to preserve current behaviour.


CREATE TABLE `acctInvoice` (
  `invoiceId` text PRIMARY KEY NOT NULL,
  `invoiceNo` text NOT NULL,
  `orderId` integer NOT NULL,
  `issuedAt` integer NOT NULL,
  `amountMinor` integer NOT NULL,
  `currency` text NOT NULL DEFAULT 'MYR',
  `status` text NOT NULL DEFAULT 'ISSUED',
  `voidReason` text,
  `snapshotJson` text NOT NULL,
  `createdAt` integer NOT NULL,
  `createdBy` text,
  FOREIGN KEY (`orderId`) REFERENCES `order`(`id`) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX `acctInvoice_invoiceNo_unique` ON `acctInvoice` (`invoiceNo`);
CREATE UNIQUE INDEX `acctInvoice_order_unique` ON `acctInvoice` (`orderId`);
CREATE INDEX `acctInvoice_issuedAt_idx` ON `acctInvoice` (`issuedAt`);

CREATE TABLE `acctReceiptProfile` (
  `id` integer PRIMARY KEY NOT NULL DEFAULT 1,
  `businessName` text NOT NULL,
  `registrationNo` text,
  `tin` text,
  `businessAddress` text,
  `businessEmail` text,
  `businessPhone` text,
  `sstRegistrationNo` text,
  `updatedAt` integer NOT NULL,
  `updatedBy` text
);

INSERT INTO `acctReceiptProfile` (
  `id`, `businessName`, `registrationNo`, `tin`, `businessAddress`,
  `businessEmail`, `businessPhone`, `sstRegistrationNo`, `updatedAt`, `updatedBy`
) VALUES (
  1,
  'Sparkpay Digital Services',
  '202603310655 (PG0596685-T)',
  NULL, NULL, NULL, NULL, NULL,
  CAST(strftime('%s', 'now') AS INTEGER) * 1000,
  NULL
)
ON CONFLICT(`id`) DO NOTHING;

CREATE TABLE `acctReceiptSequence` (
  `year` integer PRIMARY KEY NOT NULL,
  `nextValue` integer NOT NULL DEFAULT 1
);

CREATE TABLE `acctReceipt` (
  `receiptId` text PRIMARY KEY NOT NULL,
  `receiptNo` text NOT NULL,
  `orderId` integer NOT NULL,
  `issuedAt` integer NOT NULL,
  `amountMinor` integer NOT NULL,
  `currency` text NOT NULL DEFAULT 'MYR',
  `paymentMethod` text NOT NULL,
  `paymentReference` text,
  `bankTransferReference` text,
  `status` text NOT NULL DEFAULT 'ISSUED',
  `voidReason` text,
  `snapshotJson` text NOT NULL,
  `createdAt` integer NOT NULL,
  `createdBy` text,
  FOREIGN KEY (`orderId`) REFERENCES `order`(`id`) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX `acctReceipt_receiptNo_unique` ON `acctReceipt` (`receiptNo`);
CREATE UNIQUE INDEX `acctReceipt_order_unique` ON `acctReceipt` (`orderId`);
CREATE INDEX `acctReceipt_issuedAt_idx` ON `acctReceipt` (`issuedAt`);

ALTER TABLE `order` ADD COLUMN `fulfillmentModeSnapshot` text NOT NULL DEFAULT 'AUTO';
ALTER TABLE `order` ADD COLUMN `manualFulfillmentReference` text;
ALTER TABLE `order` ADD COLUMN `manualFulfillmentNote` text;
ALTER TABLE `order` ADD COLUMN `paymentReference` text;

ALTER TABLE `acctAccount` ADD COLUMN `openingBalanceDate` integer;

-- Include the receipt number in the paid-order email without overwriting custom templates.
UPDATE `emailTemplate`
SET `templateJson` = json_set(
  `templateJson`,
  '$.body',
  replace(
    replace(
      json_extract(`templateJson`, '$.body'),
      '发票号码：{{invoiceNo}}',
      '发票号码：{{invoiceNo}}' || char(10) || '收据号码：{{receiptNo}}'
    ),
    'Invoice No: {{invoiceNo}}',
    'Invoice No: {{invoiceNo}}' || char(10) || 'Receipt No: {{receiptNo}}'
  ),
  '$.variables',
  json_insert(json_extract(`templateJson`, '$.variables'), '$[#]', 'receiptNo')
)
WHERE `scene` = 'ORDER_PAID'
  AND json_valid(`templateJson`)
  AND json_type(`templateJson`, '$.variables') = 'array'
  AND instr(COALESCE(json_extract(`templateJson`, '$.body'), ''), '{{invoiceNo}}') > 0
  AND instr(COALESCE(json_extract(`templateJson`, '$.body'), ''), '{{receiptNo}}') = 0
  AND instr(COALESCE(json_extract(`templateJson`, '$.variables'), ''), 'receiptNo') = 0;
