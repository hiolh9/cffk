import { sql } from "drizzle-orm";
import { check, index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

/**
 * User-configured asset/liability accounts and system chart-of-account entries.
 * Opening balances are MYR and are maintained separately from journal movements.
 */
export const acctAccount = sqliteTable(
  "acctAccount",
  {
    accountId: text("accountId").primaryKey(),
    accountType: text("accountType", {
      enum: [
        "BANK", "GATEWAY_CLEARING", "SUPPLIER_PREPAID", "OWNER_CURRENT", "OWNER_CLEARING", "OWNER_CAPITAL",
        "SALES_REVENUE", "SALES_DISCOUNT", "COGS", "GATEWAY_FEE",
        "OPERATING_EXPENSE", "OTHER_INCOME", "FX_GAIN", "FX_LOSS", "DIGITAL_ASSET",
      ],
    }).notNull(),
    accountName: text("accountName").notNull(),
    providerKey: text("providerKey"),
    /** Wallet/key custodian, distinct from the inbound channel in providerKey. */
    custodianKey: text("custodianKey"),
    assetSymbol: text("assetSymbol"),
    network: text("network"),
    walletAddress: text("walletAddress"),
    tokenContractAddress: text("tokenContractAddress"),
    currency: text("currency").notNull().default("MYR"),
    openingBalanceMyr: real("openingBalanceMyr").notNull().default(0),
    openingBalanceDate: integer("openingBalanceDate", { mode: "timestamp_ms" }),
    isSystem: integer("isSystem", { mode: "boolean" }).notNull().default(false),
    isActive: integer("isActive", { mode: "boolean" }).notNull().default(true),
    notes: text("notes"),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updatedAt", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("acctAccount_type_active_idx").on(table.accountType, table.isActive),
    index("acctAccount_providerKey_idx").on(table.providerKey),
    uniqueIndex("acctAccount_gateway_provider_unique").on(table.providerKey)
      .where(sql`${table.accountType} = 'GATEWAY_CLEARING' AND ${table.providerKey} IS NOT NULL AND ${table.isActive} = 1`),
  ],
);

export const acctJournalEntry = sqliteTable(
  "acctJournalEntry",
  {
    entryId: text("entryId").primaryKey(),
    entryDate: integer("entryDate", { mode: "timestamp_ms" }).notNull(),
    sourceType: text("sourceType").notNull(),
    sourceId: text("sourceId").notNull(),
    description: text("description").notNull(),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
    createdBy: text("createdBy"),
  },
  (table) => [
    uniqueIndex("acctJournalEntry_source_unique").on(table.sourceType, table.sourceId),
    index("acctJournalEntry_entryDate_idx").on(table.entryDate),
  ],
);

export const acctJournalLine = sqliteTable(
  "acctJournalLine",
  {
    lineId: integer("lineId").primaryKey({ autoIncrement: true }),
    entryId: text("entryId").notNull().references(() => acctJournalEntry.entryId, { onDelete: "cascade" }),
    accountId: text("accountId").notNull().references(() => acctAccount.accountId, { onDelete: "restrict" }),
    debitMyr: real("debitMyr").notNull().default(0),
    creditMyr: real("creditMyr").notNull().default(0),
    memo: text("memo"),
  },
  (table) => [
    index("acctJournalLine_entryId_idx").on(table.entryId),
    index("acctJournalLine_accountId_idx").on(table.accountId),
    check("acctJournalLine_one_side_check", sql`((${table.debitMyr} > 0 AND ${table.creditMyr} = 0) OR (${table.creditMyr} > 0 AND ${table.debitMyr} = 0))`),
  ],
);

export const acctPersonalPurchase = sqliteTable(
  "acctPersonalPurchase",
  {
    purchaseId: text("purchaseId").primaryKey(),
    sourceOrderPk: integer("sourceOrderPk").notNull(),
    orderNo: text("orderNo").notNull(),
    supplierName: text("supplierName").notNull(),
    supplierOrderRef: text("supplierOrderRef"),
    purchaseDate: integer("purchaseDate", { mode: "timestamp_ms" }).notNull(),
    currency: text("currency").notNull().default("CNY"),
    originalAmount: real("originalAmount").notNull(),
    exchangeRateToMyr: real("exchangeRateToMyr"),
    /** Actual MYR amount paid, including any separately tracked payment fee. */
    amountMyr: real("amountMyr").notNull(),
    /** MYR-only payment / conversion fee included in amountMyr; defaults to zero for legacy rows. */
    paymentFeeMyr: real("paymentFeeMyr").notNull().default(0),
    paidBy: text("paidBy", { enum: ["OWNER", "OWNER_CLEARING", "BUSINESS"] }).notNull(),
    paymentChannel: text("paymentChannel"),
    bankAccountId: text("bankAccountId").references(() => acctAccount.accountId, { onDelete: "restrict" }),
    invoiceRef: text("invoiceRef"),
    receiptUrl: text("receiptUrl"),
    notes: text("notes"),
    isTaxDeductible: integer("isTaxDeductible", { mode: "boolean" }).notNull().default(true),
    reimbursementMyr: real("reimbursementMyr").notNull().default(0),
    reimbursedAt: integer("reimbursedAt", { mode: "timestamp_ms" }),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
    createdBy: text("createdBy"),
    updatedAt: integer("updatedAt", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("acctPersonalPurchase_order_idx").on(table.sourceOrderPk),
    index("acctPersonalPurchase_date_idx").on(table.purchaseDate),
    uniqueIndex("acctPersonalPurchase_supplier_ref_unique").on(table.supplierName, table.supplierOrderRef)
      .where(sql`${table.supplierOrderRef} IS NOT NULL AND ${table.supplierOrderRef} <> ''`),
  ],
);

/** BNM (or manual) monthly average: 1 unit of currency → MYR */
export const fxMonthlyRate = sqliteTable(
  "fxMonthlyRate",
  {
    yearMonth: text("yearMonth").notNull(),
    currency: text("currency").notNull(),
    rateToMyr: real("rateToMyr").notNull(),
    source: text("source").notNull().default("BNM"),
    fetchedAt: integer("fetchedAt", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.yearMonth, table.currency] })],
);

/** Accounting sale line — revenue locked on transaction date */
export const acctSale = sqliteTable(
  "acctSale",
  {
    orderId: text("orderId").primaryKey(),
    sourceOrderPk: integer("sourceOrderPk"),
    transactionDate: integer("transactionDate", { mode: "timestamp_ms" }).notNull(),
    customerId: text("customerId"),
    productDesc: text("productDesc").notNull(),
    originalCurrency: text("originalCurrency").notNull(),
    originalAmount: real("originalAmount").notNull(),
    transactionFxRate: real("transactionFxRate").notNull(),
    revenueMyr: real("revenueMyr").notNull(),
    cogsMyr: real("cogsMyr").notNull().default(0),
    status: text("status", { enum: ["Success", "Refunded", "Voided"] })
      .notNull()
      .default("Success"),
    gatewayProvider: text("gatewayProvider"),
    gatewayRef: text("gatewayRef"),
    refundedAt: integer("refundedAt", { mode: "timestamp_ms" }),
    refundMyr: real("refundMyr").default(0),
    refundNote: text("refundNote"),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updatedAt", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("acctSale_transactionDate_idx").on(table.transactionDate),
    index("acctSale_status_transactionDate_idx").on(table.status, table.transactionDate),
    index("acctSale_sourceOrderPk_idx").on(table.sourceOrderPk),
  ],
);

export const acctSettlement = sqliteTable(
  "acctSettlement",
  {
    settlementId: text("settlementId").primaryKey(),
    settlementDate: integer("settlementDate", { mode: "timestamp_ms" }).notNull(),
    gatewayAccountId: text("gatewayAccountId").references(() => acctAccount.accountId, { onDelete: "restrict" }),
    bankAccountId: text("bankAccountId").references(() => acctAccount.accountId, { onDelete: "restrict" }),
    payoutReference: text("payoutReference"),
    grossOrdersMyrTotal: real("grossOrdersMyrTotal").notNull().default(0),
    gatewayFeeMyr: real("gatewayFeeMyr").notNull().default(0),
    bankReceivedMyr: real("bankReceivedMyr").notNull(),
    realisedFxGainLoss: real("realisedFxGainLoss").notNull().default(0),
    notes: text("notes"),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updatedAt", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("acctSettlement_settlementDate_idx").on(table.settlementDate)],
);

export const acctSettlementOrder = sqliteTable(
  "acctSettlementOrder",
  {
    settlementId: text("settlementId")
      .notNull()
      .references(() => acctSettlement.settlementId, { onDelete: "cascade" }),
    orderId: text("orderId")
      .notNull()
      .references(() => acctSale.orderId, { onDelete: "restrict" }),
  },
  (table) => [
    primaryKey({ columns: [table.settlementId, table.orderId] }),
    uniqueIndex("acctSettlementOrder_order_once").on(table.orderId),
    index("acctSettlementOrder_settlementId_idx").on(table.settlementId),
  ],
);

/** Post-settlement refund / void / FX correction lines */
export const acctAdjustment = sqliteTable(
  "acctAdjustment",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orderId: text("orderId").notNull(),
    settlementId: text("settlementId"),
    type: text("type", { enum: ["REFUND", "VOID", "FX_CORRECTION"] }).notNull(),
    revenueReversalMyr: real("revenueReversalMyr").notNull().default(0),
    bankImpactMyr: real("bankImpactMyr").notNull().default(0),
    note: text("note"),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
    createdBy: text("createdBy"),
  },
  (table) => [
    index("acctAdjustment_orderId_idx").on(table.orderId),
    index("acctAdjustment_settlementId_idx").on(table.settlementId),
    index("acctAdjustment_createdAt_idx").on(table.createdAt),
  ],
);

/**
 * Non-order cash movements (drawings, expenses, prepayments, owner advances, etc.)
 *
 * Expense_Personal_Advance     — personal pay for opex → P&L expense + Owner Advance
 * Cogs_Personal_Advance        — personal pay for inventory/COGS → P&L COGS + Owner Advance
 * Prepayment                   — company funds supplier prepaid wallet (asset only, never P&L)
 * Prepayment_Personal_Advance  — owner funds supplier prepaid → asset + Owner Advance (never P&L)
 * Prepayment_Owner_Capital     — owner permanently contributes personal funds for supplier prepaid → asset + equity (never P&L)
 * Prepayment_Refund            — supplier credits prepaid wallet (asset ↑, never P&L)
 * Reimburse_Owner              — company repays owner → clear liability only (never P&L)
 */
export const acctGeneralLedger = sqliteTable(
  "acctGeneralLedger",
  {
    entryId: text("entryId").primaryKey(),
    entryDate: integer("entryDate", { mode: "timestamp_ms" }).notNull(),
    type: text("type", {
      enum: [
        "Owner_Drawing",
        "Capital_Injection",
        "Expense",
        "Other_Income",
        "Prepayment",
        "Asset_Transfer",
        "Expense_Personal_Advance",
        "Cogs_Personal_Advance",
        "Reimburse_Owner",
        "Prepayment_Personal_Advance",
        "Prepayment_Owner_Capital",
        "Prepayment_Refund",
        "Prepayment_Consumption",
      ],
    }).notNull(),
    description: text("description").notNull(),
    bankAccountId: text("bankAccountId").references(() => acctAccount.accountId, { onDelete: "restrict" }),
    journalEntryId: text("journalEntryId").references(() => acctJournalEntry.entryId, { onDelete: "restrict" }),
    /** Positive = inflow, negative = outflow */
    amountMyr: real("amountMyr").notNull(),
    isTaxDeductible: integer("isTaxDeductible", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
    createdBy: text("createdBy"),
    updatedAt: integer("updatedAt", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("acctGeneralLedger_entryDate_idx").on(table.entryDate),
    index("acctGeneralLedger_type_entryDate_idx").on(table.type, table.entryDate),
    uniqueIndex("acctGeneralLedger_journalEntry_unique").on(table.journalEntryId).where(sql`${table.journalEntryId} IS NOT NULL`),
  ],
);

/** Saved monthly P&L runs */
export const acctPnLSnapshot = sqliteTable("acctPnLSnapshot", {
  yearMonth: text("yearMonth").primaryKey(),
  salesRevenueMyr: real("salesRevenueMyr").notNull().default(0),
  cogsMyr: real("cogsMyr").notNull().default(0),
  grossProfitMyr: real("grossProfitMyr").notNull().default(0),
  gatewayFeesMyr: real("gatewayFeesMyr").notNull().default(0),
  operatingExpensesMyr: real("operatingExpensesMyr").notNull().default(0),
  realisedFxGainLossMyr: real("realisedFxGainLossMyr").notNull().default(0),
  netProfitMyr: real("netProfitMyr").notNull().default(0),
  detailJson: text("detailJson"),
  generatedAt: integer("generatedAt", { mode: "timestamp_ms" }).notNull(),
});
