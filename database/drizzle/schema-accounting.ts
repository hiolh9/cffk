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


export const acctReceiptProfile = sqliteTable("acctReceiptProfile", {
  id: integer("id").primaryKey().default(1),
  businessName: text("businessName").notNull(),
  registrationNo: text("registrationNo"),
  tin: text("tin"),
  businessAddress: text("businessAddress"),
  businessEmail: text("businessEmail"),
  businessPhone: text("businessPhone"),
  sstRegistrationNo: text("sstRegistrationNo"),
  updatedAt: integer("updatedAt", { mode: "timestamp_ms" }).notNull(),
  updatedBy: text("updatedBy"),
});

export const acctReceiptSequence = sqliteTable("acctReceiptSequence", {
  year: integer("year").primaryKey(),
  nextValue: integer("nextValue").notNull().default(1),
});

export const acctReceipt = sqliteTable(
  "acctReceipt",
  {
    receiptId: text("receiptId").primaryKey(),
    receiptNo: text("receiptNo").notNull(),
    orderId: integer("orderId").notNull(),
    issuedAt: integer("issuedAt", { mode: "timestamp_ms" }).notNull(),
    amountMinor: integer("amountMinor").notNull(),
    currency: text("currency").notNull().default("MYR"),
    paymentMethod: text("paymentMethod").notNull(),
    paymentReference: text("paymentReference"),
    bankTransferReference: text("bankTransferReference"),
    status: text("status", { enum: ["ISSUED", "VOIDED"] }).notNull().default("ISSUED"),
    voidReason: text("voidReason"),
    snapshotJson: text("snapshotJson").notNull(),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
    createdBy: text("createdBy"),
  },
  (table) => [
    uniqueIndex("acctReceipt_receiptNo_unique").on(table.receiptNo),
    uniqueIndex("acctReceipt_order_unique").on(table.orderId),
    index("acctReceipt_issuedAt_idx").on(table.issuedAt),
  ],
);


export const acctInvoice = sqliteTable(
  "acctInvoice",
  {
    invoiceId: text("invoiceId").primaryKey(),
    invoiceNo: text("invoiceNo").notNull(),
    orderId: integer("orderId").notNull(),
    issuedAt: integer("issuedAt", { mode: "timestamp_ms" }).notNull(),
    amountMinor: integer("amountMinor").notNull(),
    currency: text("currency").notNull().default("MYR"),
    status: text("status", { enum: ["ISSUED", "VOIDED"] }).notNull().default("ISSUED"),
    voidReason: text("voidReason"),
    snapshotJson: text("snapshotJson").notNull(),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
    createdBy: text("createdBy"),
  },
  (table) => [
    uniqueIndex("acctInvoice_invoiceNo_unique").on(table.invoiceNo),
    uniqueIndex("acctInvoice_order_unique").on(table.orderId),
    index("acctInvoice_issuedAt_idx").on(table.issuedAt),
  ],
);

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
