CREATE TABLE `tax_type` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `code` text NOT NULL,
  `name` text NOT NULL,
  `description` text,
  `defaultRatePercent` real DEFAULT 0 NOT NULL,
  `calcBasis` text DEFAULT 'GROSS_REVENUE' NOT NULL,
  `cycleDays` integer DEFAULT 60 NOT NULL,
  `dueDaysAfterPeriodEnd` integer DEFAULT 30 NOT NULL,
  `reminderDaysBefore` text DEFAULT '14,7,3,1' NOT NULL,
  `isActive` integer DEFAULT 1 NOT NULL,
  `sort` integer DEFAULT 0 NOT NULL,
  `createdAt` integer NOT NULL,
  `updatedAt` integer NOT NULL,
  CONSTRAINT `tax_type_code_unique` UNIQUE(`code`)
);
--> statement-breakpoint
CREATE INDEX `tax_type_active_sort_idx` ON `tax_type` (`isActive`, `sort`);
--> statement-breakpoint
CREATE TABLE `product_tax` (
  `productId` integer NOT NULL,
  `taxTypeId` integer NOT NULL,
  `ratePercentOverride` real,
  `isRequired` integer DEFAULT 1 NOT NULL,
  PRIMARY KEY(`productId`, `taxTypeId`)
);
--> statement-breakpoint
CREATE INDEX `product_tax_taxTypeId_idx` ON `product_tax` (`taxTypeId`);
--> statement-breakpoint
CREATE TABLE `tax_return_batch` (
  `id` text PRIMARY KEY NOT NULL,
  `taxTypeId` integer NOT NULL,
  `periodFrom` integer NOT NULL,
  `periodTo` integer NOT NULL,
  `status` text DEFAULT 'Draft' NOT NULL,
  `ratePercentUsed` real DEFAULT 0 NOT NULL,
  `taxableBaseMyr` real DEFAULT 0 NOT NULL,
  `taxAmountMyr` real DEFAULT 0 NOT NULL,
  `dueDate` integer,
  `filedAt` integer,
  `paidAt` integer,
  `glEntryId` text,
  `receiptRef` text,
  `note` text,
  `createdAt` integer NOT NULL,
  `updatedAt` integer NOT NULL,
  `createdBy` text
);
--> statement-breakpoint
CREATE INDEX `tax_return_batch_type_status_idx` ON `tax_return_batch` (`taxTypeId`, `status`);
--> statement-breakpoint
CREATE INDEX `tax_return_batch_dueDate_idx` ON `tax_return_batch` (`dueDate`);
--> statement-breakpoint
CREATE TABLE `tax_return_batch_order` (
  `batchId` text NOT NULL,
  `orderId` text NOT NULL,
  `revenueMyr` real DEFAULT 0 NOT NULL,
  `cogsMyr` real DEFAULT 0 NOT NULL,
  `taxShareMyr` real DEFAULT 0 NOT NULL,
  PRIMARY KEY(`batchId`, `orderId`)
);
--> statement-breakpoint
CREATE INDEX `tax_return_batch_order_orderId_idx` ON `tax_return_batch_order` (`orderId`);
--> statement-breakpoint
CREATE TABLE `tax_obligation` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `orderId` text NOT NULL,
  `productId` integer,
  `taxTypeId` integer NOT NULL,
  `transactionDate` integer NOT NULL,
  `revenueMyr` real DEFAULT 0 NOT NULL,
  `ratePercent` real DEFAULT 0 NOT NULL,
  `taxAmountMyr` real DEFAULT 0 NOT NULL,
  `status` text DEFAULT 'Open' NOT NULL,
  `batchId` text,
  `createdAt` integer NOT NULL,
  `updatedAt` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `tax_obligation_status_type_date_idx` ON `tax_obligation` (`status`, `taxTypeId`, `transactionDate`);
--> statement-breakpoint
CREATE INDEX `tax_obligation_orderId_idx` ON `tax_obligation` (`orderId`);
--> statement-breakpoint
CREATE INDEX `tax_obligation_batchId_idx` ON `tax_obligation` (`batchId`);
