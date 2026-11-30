-- Accounting accounts, balanced journals, and structured personal purchases.
-- Existing settlement rows remain valid with NULL account references.

CREATE TABLE `acctAccount` (
  `accountId` text PRIMARY KEY NOT NULL,
  `accountType` text NOT NULL,
  `accountName` text NOT NULL,
  `providerKey` text,
  `currency` text NOT NULL DEFAULT 'MYR',
  `openingBalanceMyr` real NOT NULL DEFAULT 0,
  `isSystem` integer NOT NULL DEFAULT 0,
  `isActive` integer NOT NULL DEFAULT 1,
  `notes` text,
  `createdAt` integer NOT NULL,
  `updatedAt` integer NOT NULL
);
CREATE INDEX `acctAccount_type_active_idx` ON `acctAccount` (`accountType`, `isActive`);
CREATE INDEX `acctAccount_providerKey_idx` ON `acctAccount` (`providerKey`);
CREATE UNIQUE INDEX `acctAccount_gateway_provider_unique` ON `acctAccount` (`providerKey`) WHERE `accountType` = 'GATEWAY_CLEARING' AND `providerKey` IS NOT NULL AND `isActive` = 1;

CREATE TABLE `acctJournalEntry` (
  `entryId` text PRIMARY KEY NOT NULL,
  `entryDate` integer NOT NULL,
  `sourceType` text NOT NULL,
  `sourceId` text NOT NULL,
  `description` text NOT NULL,
  `createdAt` integer NOT NULL,
  `createdBy` text
);
CREATE UNIQUE INDEX `acctJournalEntry_source_unique` ON `acctJournalEntry` (`sourceType`, `sourceId`);
CREATE INDEX `acctJournalEntry_entryDate_idx` ON `acctJournalEntry` (`entryDate`);

CREATE TABLE `acctJournalLine` (
  `lineId` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `entryId` text NOT NULL,
  `accountId` text NOT NULL,
  `debitMyr` real NOT NULL DEFAULT 0,
  `creditMyr` real NOT NULL DEFAULT 0,
  `memo` text,
  FOREIGN KEY (`entryId`) REFERENCES `acctJournalEntry`(`entryId`) ON DELETE CASCADE,
  FOREIGN KEY (`accountId`) REFERENCES `acctAccount`(`accountId`) ON DELETE RESTRICT,
  CHECK ((`debitMyr` > 0 AND `creditMyr` = 0) OR (`creditMyr` > 0 AND `debitMyr` = 0))
);
CREATE INDEX `acctJournalLine_entryId_idx` ON `acctJournalLine` (`entryId`);
CREATE INDEX `acctJournalLine_accountId_idx` ON `acctJournalLine` (`accountId`);

CREATE TABLE `acctPersonalPurchase` (
  `purchaseId` text PRIMARY KEY NOT NULL,
  `sourceOrderPk` integer NOT NULL,
  `orderNo` text NOT NULL,
  `supplierName` text NOT NULL,
  `supplierOrderRef` text,
  `purchaseDate` integer NOT NULL,
  `currency` text NOT NULL DEFAULT 'CNY',
  `originalAmount` real NOT NULL,
  `exchangeRateToMyr` real,
  `amountMyr` real NOT NULL,
  `paidBy` text NOT NULL,
  `paymentChannel` text,
  `bankAccountId` text,
  `invoiceRef` text,
  `receiptUrl` text,
  `notes` text,
  `isTaxDeductible` integer NOT NULL DEFAULT 1,
  `reimbursementMyr` real NOT NULL DEFAULT 0,
  `reimbursedAt` integer,
  `createdAt` integer NOT NULL,
  `createdBy` text,
  `updatedAt` integer NOT NULL,
  FOREIGN KEY (`bankAccountId`) REFERENCES `acctAccount`(`accountId`) ON DELETE RESTRICT
);
CREATE INDEX `acctPersonalPurchase_order_idx` ON `acctPersonalPurchase` (`sourceOrderPk`);
CREATE INDEX `acctPersonalPurchase_date_idx` ON `acctPersonalPurchase` (`purchaseDate`);

ALTER TABLE `acctSettlement` ADD COLUMN `gatewayAccountId` text REFERENCES `acctAccount`(`accountId`) ON DELETE RESTRICT;
ALTER TABLE `acctSettlement` ADD COLUMN `bankAccountId` text REFERENCES `acctAccount`(`accountId`) ON DELETE RESTRICT;
ALTER TABLE `acctSettlement` ADD COLUMN `payoutReference` text;

CREATE UNIQUE INDEX `acctPersonalPurchase_supplier_ref_unique` ON `acctPersonalPurchase` (`supplierName`, `supplierOrderRef`) WHERE `supplierOrderRef` IS NOT NULL AND `supplierOrderRef` <> '';

ALTER TABLE "order" ADD COLUMN "depositBankAccountId" text REFERENCES "acctAccount"("accountId") ON DELETE RESTRICT;

ALTER TABLE "acctGeneralLedger" ADD COLUMN "bankAccountId" text REFERENCES "acctAccount"("accountId") ON DELETE RESTRICT;

ALTER TABLE "acctGeneralLedger" ADD COLUMN "journalEntryId" text REFERENCES "acctJournalEntry"("entryId") ON DELETE RESTRICT;
CREATE UNIQUE INDEX "acctGeneralLedger_journalEntry_unique" ON "acctGeneralLedger" ("journalEntryId") WHERE "journalEntryId" IS NOT NULL;
