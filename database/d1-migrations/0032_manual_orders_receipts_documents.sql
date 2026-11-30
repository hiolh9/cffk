-- Manual admin order source, independent receipt numbering, immutable document snapshots and account opening dates.

ALTER TABLE "order" ADD COLUMN "orderOrigin" TEXT NOT NULL DEFAULT 'ONLINE_CHECKOUT';
ALTER TABLE "order" ADD COLUMN "paymentReference" TEXT;
ALTER TABLE "order" ADD COLUMN "receiptNo" TEXT;
ALTER TABLE "order" ADD COLUMN "receiptIssuedAt" INTEGER;
CREATE UNIQUE INDEX "order_receiptNo_unique" ON "order" ("receiptNo") WHERE "receiptNo" IS NOT NULL;

ALTER TABLE "acctAccount" ADD COLUMN "openingBalanceDate" INTEGER;
ALTER TABLE "acctAccount" ADD COLUMN "openingBalanceReference" TEXT;
UPDATE "acctAccount" SET "openingBalanceDate" = "createdAt" WHERE "openingBalanceDate" IS NULL;

CREATE TABLE "receiptSequence" (
  "id" INTEGER PRIMARY KEY DEFAULT 1 NOT NULL,
  "year" INTEGER NOT NULL,
  "nextValue" INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE "acctDocument" (
  "documentId" TEXT PRIMARY KEY NOT NULL,
  "documentType" TEXT NOT NULL,
  "documentNo" TEXT NOT NULL,
  "sourceOrderPk" INTEGER NOT NULL REFERENCES "order"("id") ON DELETE RESTRICT,
  "orderNo" TEXT NOT NULL,
  "issuedAt" INTEGER NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'MYR',
  "totalAmountMinor" INTEGER NOT NULL,
  "paymentReference" TEXT,
  "contentJson" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ISSUED',
  "voidedAt" INTEGER,
  "voidReason" TEXT,
  "createdAt" INTEGER NOT NULL
);
CREATE UNIQUE INDEX "acctDocument_documentNo_unique" ON "acctDocument" ("documentNo");
CREATE UNIQUE INDEX "acctDocument_type_order_unique" ON "acctDocument" ("documentType", "sourceOrderPk");
CREATE INDEX "acctDocument_issuedAt_idx" ON "acctDocument" ("issuedAt");
CREATE INDEX "acctDocument_orderNo_idx" ON "acctDocument" ("orderNo");

CREATE TABLE "acctBusinessProfile" (
  "id" INTEGER PRIMARY KEY DEFAULT 1 NOT NULL,
  "businessName" TEXT NOT NULL DEFAULT '',
  "registrationNumber" TEXT,
  "tin" TEXT,
  "sstRegistrationNumber" TEXT,
  "businessAddress" TEXT,
  "businessEmail" TEXT,
  "businessPhone" TEXT,
  "website" TEXT,
  "updatedAt" INTEGER NOT NULL,
  "updatedBy" TEXT
);
INSERT INTO "acctBusinessProfile" ("id", "businessName", "updatedAt")
SELECT 1, COALESCE((SELECT "siteName" FROM "siteSetting" WHERE "id" = 1), 'Sparkpay Digital Services'), CAST(strftime('%s','now') AS INTEGER) * 1000
WHERE NOT EXISTS (SELECT 1 FROM "acctBusinessProfile" WHERE "id" = 1);

CREATE TABLE "acctDocumentArchive" (
  "period" TEXT PRIMARY KEY NOT NULL,
  "rowCount" INTEGER NOT NULL DEFAULT 0,
  "jsonObjectKey" TEXT,
  "csvObjectKey" TEXT,
  "htmlObjectKey" TEXT,
  "createdAt" INTEGER NOT NULL
);

-- New paid-order emails include both documents; existing custom text is retained and appended once.
UPDATE "emailTemplate"
SET "templateJson" = json_set(
  "templateJson",
  '$.variables',
  json_insert(
    COALESCE(json_extract("templateJson", '$.variables'), '[]'),
    '$[#]', 'receiptNo',
    '$[#]', 'receiptDate',
    '$[#]', 'paymentReference',
    '$[#]', 'invoiceDetails',
    '$[#]', 'receiptDetails'
  ),
  '$.body',
  COALESCE(json_extract("templateJson", '$.body'), '') || char(10) || char(10) ||
  'INVOICE DETAILS' || char(10) || '{{invoiceDetails}}' || char(10) || char(10) ||
  'RECEIPT DETAILS' || char(10) || '{{receiptDetails}}'
)
WHERE "scene" = 'ORDER_PAID'
  AND json_valid("templateJson")
  AND json_type("templateJson", '$.variables') = 'array'
  AND instr(COALESCE(json_extract("templateJson", '$.body'), ''), '{{receiptDetails}}') = 0;

-- Delivery-success email is now fulfillment-only; financial documents were already sent when payment was received.
UPDATE "emailTemplate"
SET "name" = '订单履约完成通知',
    "templateJson" = json_set(
      "templateJson",
      '$.subject', '[{{sellerName}}] Order {{orderNo}} fulfilled',
      '$.body', 'Your order fulfillment is complete.\n\nOrder Number: {{orderNo}}\nProduct: {{productName}}\nQuantity: {{quantity}}\n\nFULFILLMENT\n{{fulfillmentSummary}}\n\nOrder Query URL: {{queryUrl}}\nCustomer Support: {{supportContact}}\n{{footerText}}'
    )
WHERE "scene" = 'DELIVERY_SUCCESS'
  AND json_valid("templateJson")
  AND json_extract("templateJson", '$.subject') = '[{{sellerName}}] Order {{orderNo}} completed — {{invoiceNo}}';
