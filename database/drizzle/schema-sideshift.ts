import { sql } from "drizzle-orm";
import { index, integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const sideShiftSupplierReload = sqliteTable(
  "sideShiftSupplierReload",
  {
    reloadId: text("reloadId").primaryKey(),
    supplierAccountId: text("supplierAccountId").notNull(),
    moogoldOrderId: text("moogoldOrderId").notNull(),
    moogoldPaymentAddress: text("moogoldPaymentAddress").notNull(),
    moogoldAmount: text("moogoldAmount").notNull(),
    walletCurrency: text("walletCurrency").notNull(),
    depositAssetAccountId: text("depositAssetAccountId"),
    depositCoin: text("depositCoin"),
    depositNetwork: text("depositNetwork"),
    depositTokenContractAddress: text("depositTokenContractAddress"),
    depositAssetDecimals: integer("depositAssetDecimals"),
    walletTransferHash: text("walletTransferHash"),
    walletTransferAttemptedAt: integer("walletTransferAttemptedAt", { mode: "timestamp_ms" }),
    walletTransferErrorCode: text("walletTransferErrorCode"),
    walletTransferStatus: text("walletTransferStatus").notNull().default("NOT_SENT"),
    walletTransferFeeQuantity: text("walletTransferFeeQuantity"),
    walletTransferFeeAsset: text("walletTransferFeeAsset"),
    walletTransferFeeMyr: real("walletTransferFeeMyr"),
    sourceAssetCostMyr: real("sourceAssetCostMyr"),
    shiftId: text("shiftId"),
    quoteId: text("quoteId"),
    status: text("status").notNull(),
    sideShiftStatus: text("sideShiftStatus"),
    depositAddress: text("depositAddress"),
    depositAmount: text("depositAmount"),
    settleAmount: text("settleAmount"),
    rate: text("rate"),
    expiresAt: integer("expiresAt", { mode: "timestamp_ms" }),
    depositHash: text("depositHash"),
    settleHash: text("settleHash"),
    refundAddress: text("refundAddress"),
    supplierBalanceBeforeMinor: integer("supplierBalanceBeforeMinor"),
    supplierBalanceAfterMinor: integer("supplierBalanceAfterMinor"),
    estimatedCreditMyr: real("estimatedCreditMyr"),
    fxRateToMyr: real("fxRateToMyr"),
    supplierCreditStatus: text("supplierCreditStatus").notNull().default("PENDING"),
    supplierCreditAttemptedAt: integer("supplierCreditAttemptedAt", { mode: "timestamp_ms" }),
    supplierCreditConfirmedAt: integer("supplierCreditConfirmedAt", { mode: "timestamp_ms" }),
    supplierCreditTxHash: text("supplierCreditTxHash"),
    lastCheckedAt: integer("lastCheckedAt", { mode: "timestamp_ms" }),
    errorCode: text("errorCode"),
    notes: text("notes"),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updatedAt", { mode: "timestamp_ms" }).notNull(),
    completedAt: integer("completedAt", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("sideShiftSupplierReload_shift_unique").on(table.shiftId),
    uniqueIndex("sideShiftSupplierReload_moogold_order_unique").on(table.moogoldOrderId),
    index("sideShiftSupplierReload_status_created_idx").on(table.status, table.createdAt),
    index("sideShiftSupplierReload_supplier_idx").on(table.supplierAccountId, table.createdAt),
    index("sideShiftSupplierReload_asset_status_idx").on(table.depositAssetAccountId, table.status),
    index("sideShiftSupplierReload_credit_status_idx").on(table.supplierCreditStatus, table.supplierCreditAttemptedAt),
  ],
);


export const sideShiftAutoReloadPolicy = sqliteTable("sideShiftAutoReloadPolicy", {
  policyId: text("policyId").primaryKey().default("moogold"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
  minimumBalanceMinor: integer("minimumBalanceMinor").notNull().default(0),
  targetBalanceMinor: integer("targetBalanceMinor").notNull().default(0),
  maxReloadMinor: integer("maxReloadMinor").notNull().default(0),
  maxDailyReloadMinor: integer("maxDailyReloadMinor").notNull().default(0),
  cooldownMinutes: integer("cooldownMinutes").notNull().default(1440),
  maximumUsdtMyrRate: real("maximumUsdtMyrRate"),
  updatedBy: text("updatedBy"),
  createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updatedAt", { mode: "timestamp_ms" }).notNull(),
});

export const sideShiftAutoReloadClaim = sqliteTable("sideShiftAutoReloadClaim", {
  claimId: text("claimId").primaryKey(),
  supplierAccountId: text("supplierAccountId").notNull(),
  businessDate: text("businessDate").notNull(),
  idempotencyKey: text("idempotencyKey").notNull(),
  requestedMyrMinor: integer("requestedMyrMinor").notNull(),
  requestedUsdt: text("requestedUsdt"),
  status: text("status").notNull().default("CLAIMED"),
  reloadId: text("reloadId"),
  errorCode: text("errorCode"),
  createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updatedAt", { mode: "timestamp_ms" }).notNull(),
}, (table) => [
  uniqueIndex("sideShiftAutoReloadClaim_idempotency_unique").on(table.idempotencyKey),
  index("sideShiftAutoReloadClaim_supplier_date_idx").on(table.supplierAccountId, table.businessDate, table.status),
]);


/**
 * Per-network native gas reserve policy. A gas wallet is never treated as
 * spendable SideShift source balance below the configured reserve.
 */
export const sideShiftGasReservePolicy = sqliteTable("sideShiftGasReservePolicy", {
  network: text("network").primaryKey(),
  gasAssetSymbol: text("gasAssetSymbol").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
  minimumReserveQuantity: text("minimumReserveQuantity").notNull(),
  targetReserveQuantity: text("targetReserveQuantity").notNull(),
  maxTopupMyrMinor: integer("maxTopupMyrMinor").notNull().default(0),
  maxDailyTopupMyrMinor: integer("maxDailyTopupMyrMinor").notNull().default(0),
  cooldownMinutes: integer("cooldownMinutes").notNull().default(360),
  maximumGasFeeMyr: real("maximumGasFeeMyr"),
  updatedBy: text("updatedBy"),
  createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updatedAt", { mode: "timestamp_ms" }).notNull(),
});


/**
 * Durable SideShift conversion lifecycle for native EVM gas refills.
 * This is an audit/state table, not an execution switch; automation remains disabled
 * until quote, signing, chain confirmation and accounting reconciliation are implemented.
 */
export const sideShiftGasTopup = sqliteTable("sideShiftGasTopup", {
  topupId: text("topupId").primaryKey(),
  idempotencyKey: text("idempotencyKey").notNull(),
  network: text("network").notNull(),
  gasAssetSymbol: text("gasAssetSymbol").notNull(),
  gasAccountId: text("gasAccountId").notNull(),
  walletAddress: text("walletAddress").notNull(),
  sourceAssetSymbol: text("sourceAssetSymbol").notNull(),
  sourceTokenContractAddress: text("sourceTokenContractAddress").notNull(),
  sourceAccountId: text("sourceAccountId").notNull(),
  sourceAmount: text("sourceAmount").notNull(),
  sourceDecimals: integer("sourceDecimals").notNull(),
  expectedGasAmount: text("expectedGasAmount").notNull(),
  expectedGasDecimals: integer("expectedGasDecimals").notNull().default(18),
  maximumSourceCostMyrMinor: integer("maximumSourceCostMyrMinor").notNull(),
  quotedSourceCostMyrMinor: integer("quotedSourceCostMyrMinor"),
  quoteId: text("quoteId"),
  quoteExpiresAt: integer("quoteExpiresAt", { mode: "timestamp_ms" }),
  shiftId: text("shiftId"),
  depositAddress: text("depositAddress"),
  depositAmount: text("depositAmount"),
  sourceTxHash: text("sourceTxHash"),
  sourceTxNonce: text("sourceTxNonce"),
  sourceTxBlockNumber: integer("sourceTxBlockNumber"),
  settlementTxHash: text("settlementTxHash"),
  destinationBalanceBefore: text("destinationBalanceBefore"),
  destinationBalanceAfter: text("destinationBalanceAfter"),
  observedGasAmount: text("observedGasAmount"),
  ledgerEventId: text("ledgerEventId"),
  status: text("status").notNull().default("PLANNED"),
  failureCode: text("failureCode"),
  operatorNote: text("operatorNote"),
  createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updatedAt", { mode: "timestamp_ms" }).notNull(),
  completedAt: integer("completedAt", { mode: "timestamp_ms" }),
}, (table) => [
  uniqueIndex("sideShiftGasTopup_idempotency_unique").on(table.idempotencyKey),
  uniqueIndex("sideShiftGasTopup_shift_unique").on(table.shiftId),
  uniqueIndex("sideShiftGasTopup_source_tx_unique").on(table.network, table.sourceTxHash),
  index("sideShiftGasTopup_network_status_idx").on(table.network, table.status, table.createdAt),
  index("sideShiftGasTopup_created_idx").on(table.createdAt, table.status),
  uniqueIndex("sideShiftGasTopup_one_active_network_unique").on(table.network)
    .where(sql`status IN ('PLANNED','QUOTED','SIGNING','BROADCAST','SOURCE_CONFIRMED','SETTLING','SETTLED','RECONCILING','PAUSED_MANUAL_REVIEW')`),
]);
