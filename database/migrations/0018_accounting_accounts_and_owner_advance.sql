-- Multi-gateway / multi-bank accounting, order-linked owner advances and discounts.
CREATE TABLE `acctFinancialAccount` (
  `accountId` text PRIMARY KEY NOT NULL,
  `accountType` text NOT NULL,
  `name` text NOT NULL,
  `providerKey` text,
  `currency` text NOT NULL DEFAULT 'MYR',
  `openingBalanceMyr` real NOT NULL DEFAULT 0,
  `openingBalanceDate` integer NOT NULL DEFAULT 0,
  `isActive` integer NOT NULL DEFAULT 1,
  `createdAt` integer NOT NULL,
  `updatedAt` integer NOT NULL
);
CREATE INDEX `acctFinancialAccount_type_active_idx` ON `acctFinancialAccount` (`accountType`, `isActive`);
CREATE UNIQUE INDEX `acctFinancialAccount_providerKey_unique` ON `acctFinancialAccount` (`providerKey`);

ALTER TABLE `acctSale` ADD `paymentMethodKind` text NOT NULL DEFAULT 'GATEWAY';
ALTER TABLE `acctSale` ADD `discountAmountOriginal` real NOT NULL DEFAULT 0;
ALTER TABLE `acctSale` ADD `discountMyr` real NOT NULL DEFAULT 0;

ALTER TABLE `acctSettlement` ADD `gatewayAccountId` text REFERENCES `acctFinancialAccount`(`accountId`) ON DELETE RESTRICT;
ALTER TABLE `acctSettlement` ADD `bankAccountId` text REFERENCES `acctFinancialAccount`(`accountId`) ON DELETE RESTRICT;
ALTER TABLE `acctSettlement` ADD `payoutReference` text;

ALTER TABLE `acctGeneralLedger` ADD `relatedOrderPk` integer;
ALTER TABLE `acctGeneralLedger` ADD `externalRef` text;
ALTER TABLE `acctGeneralLedger` ADD `originalCurrency` text;
ALTER TABLE `acctGeneralLedger` ADD `originalAmount` real;
ALTER TABLE `acctGeneralLedger` ADD `exchangeRate` real;
ALTER TABLE `acctGeneralLedger` ADD `paymentChannel` text;
ALTER TABLE `acctGeneralLedger` ADD `cashAccountId` text REFERENCES `acctFinancialAccount`(`accountId`) ON DELETE RESTRICT;
CREATE INDEX `acctGeneralLedger_relatedOrderPk_idx` ON `acctGeneralLedger` (`relatedOrderPk`);
CREATE INDEX `acctGeneralLedger_cashAccountId_entryDate_idx` ON `acctGeneralLedger` (`cashAccountId`, `entryDate`);

CREATE TABLE `acctAccountTransfer` (
  `transferId` text PRIMARY KEY NOT NULL,
  `transferDate` integer NOT NULL,
  `fromAccountId` text NOT NULL,
  `toAccountId` text NOT NULL,
  `amountMyr` real NOT NULL,
  `reference` text,
  `notes` text,
  `createdAt` integer NOT NULL,
  `createdBy` text,
  FOREIGN KEY (`fromAccountId`) REFERENCES `acctFinancialAccount`(`accountId`) ON DELETE RESTRICT,
  FOREIGN KEY (`toAccountId`) REFERENCES `acctFinancialAccount`(`accountId`) ON DELETE RESTRICT
);
CREATE INDEX `acctAccountTransfer_date_idx` ON `acctAccountTransfer` (`transferDate`);
CREATE INDEX `acctAccountTransfer_from_idx` ON `acctAccountTransfer` (`fromAccountId`, `transferDate`);
CREATE INDEX `acctAccountTransfer_to_idx` ON `acctAccountTransfer` (`toAccountId`, `transferDate`);
