import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const auditLog = sqliteTable(
  "auditLog",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    actorUserId: text("actorUserId"),
    actorEmail: text("actorEmail"),
    action: text("action").notNull(),
    entityType: text("entityType").notNull(),
    entityId: text("entityId").notNull(),
    beforeJson: text("beforeJson"),
    afterJson: text("afterJson"),
    note: text("note"),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("auditLog_entity_idx").on(table.entityType, table.entityId),
    index("auditLog_createdAt_idx").on(table.createdAt),
  ],
);

export const invoiceSequence = sqliteTable("invoiceSequence", {
  id: integer("id").primaryKey().default(1),
  year: integer("year").notNull(),
  nextValue: integer("nextValue").notNull().default(1),
});

export const accountingArchive = sqliteTable(
  "accountingArchive",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    period: text("period").notNull(),
    rowCount: integer("rowCount").notNull(),
    objectKey: text("objectKey"),
    status: text("status").notNull().default("SUCCESS"),
    errorMessage: text("errorMessage"),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [uniqueIndex("accountingArchive_period_unique").on(table.period)],
);


export const receiptSequence = sqliteTable("receiptSequence", {
  id: integer("id").primaryKey().default(1),
  year: integer("year").notNull(),
  nextValue: integer("nextValue").notNull().default(1),
});

export const acctDocument = sqliteTable(
  "acctDocument",
  {
    documentId: text("documentId").primaryKey(),
    documentType: text("documentType", { enum: ["INVOICE", "RECEIPT"] }).notNull(),
    documentNo: text("documentNo").notNull(),
    sourceOrderPk: integer("sourceOrderPk").notNull(),
    orderNo: text("orderNo").notNull(),
    issuedAt: integer("issuedAt", { mode: "timestamp_ms" }).notNull(),
    currency: text("currency").notNull().default("MYR"),
    totalAmountMinor: integer("totalAmountMinor").notNull(),
    paymentReference: text("paymentReference"),
    contentJson: text("contentJson").notNull(),
    status: text("status", { enum: ["ISSUED", "VOIDED"] }).notNull().default("ISSUED"),
    voidedAt: integer("voidedAt", { mode: "timestamp_ms" }),
    voidReason: text("voidReason"),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    uniqueIndex("acctDocument_documentNo_unique").on(table.documentNo),
    uniqueIndex("acctDocument_type_order_unique").on(table.documentType, table.sourceOrderPk),
    index("acctDocument_issuedAt_idx").on(table.issuedAt),
    index("acctDocument_orderNo_idx").on(table.orderNo),
  ],
);

export const acctBusinessProfile = sqliteTable("acctBusinessProfile", {
  id: integer("id").primaryKey().default(1),
  businessName: text("businessName").notNull().default(""),
  registrationNumber: text("registrationNumber"),
  tin: text("tin"),
  sstRegistrationNumber: text("sstRegistrationNumber"),
  businessAddress: text("businessAddress"),
  businessEmail: text("businessEmail"),
  businessPhone: text("businessPhone"),
  website: text("website"),
  updatedAt: integer("updatedAt", { mode: "timestamp_ms" }).notNull(),
  updatedBy: text("updatedBy"),
});

export const acctDocumentArchive = sqliteTable(
  "acctDocumentArchive",
  {
    period: text("period").primaryKey(),
    rowCount: integer("rowCount").notNull().default(0),
    jsonObjectKey: text("jsonObjectKey"),
    csvObjectKey: text("csvObjectKey"),
    htmlObjectKey: text("htmlObjectKey"),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
  },
);
