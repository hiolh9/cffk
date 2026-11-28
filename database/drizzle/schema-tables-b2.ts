import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { user, productSku, createdAt, updatedAt } from "./schema-tables-a";

export const supplierAccount = sqliteTable(
  "supplierAccount",
  {
    id: text("id").primaryKey(),
    provider: text("provider", { enum: ["acg", "dujiao_next", "moogold"] }).notNull(),
    baseUrl: text("baseUrl").notNull(),
    normalizedApiOrigin: text("normalizedApiOrigin").notNull(),
    protocolVersion: text("protocolVersion").notNull(),
    name: text("name").notNull(),
    currency: text("currency").notNull().default("CNY"),
    currencyDecimals: integer("currencyDecimals").notNull().default(2),
    credentialsJson: text("credentialsJson").notNull(),
    credentialsRevision: integer("credentialsRevision").notNull().default(1),
    balanceMinor: text("balanceMinor"),
    balanceSyncedAt: integer("balanceSyncedAt", { mode: "timestamp_ms" }),
    reserveBalanceMinor: text("reserveBalanceMinor").notNull().default("0"),
    lowBalanceMinor: text("lowBalanceMinor").notNull().default("0"),
    maxOrderCostMinor: text("maxOrderCostMinor"),
    healthStatus: text("healthStatus", {
      enum: ["unknown", "healthy", "degraded", "unavailable"],
    }).notNull().default("unknown"),
    consecutiveFailures: integer("consecutiveFailures").notNull().default(0),
    cooldownUntil: integer("cooldownUntil", { mode: "timestamp_ms" }),
    lastSelectedAt: integer("lastSelectedAt", { mode: "timestamp_ms" }),
    lastErrorCode: text("lastErrorCode"),
    lastErrorAt: integer("lastErrorAt", { mode: "timestamp_ms" }),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
    createdAt,
    updatedAt,
  },
  (table) => [
    uniqueIndex("supplierAccount_source_name_unique").on(
      table.provider,
      table.normalizedApiOrigin,
      table.protocolVersion,
      table.name,
    ),
    index("supplierAccount_eligible_idx").on(
      table.provider,
      table.normalizedApiOrigin,
      table.enabled,
      table.healthStatus,
      table.cooldownUntil,
      table.lastSelectedAt,
    ),
    index("supplierAccount_updatedAt_idx").on(table.updatedAt),
  ],
);

export const supplierBinding = sqliteTable(
  "supplierBinding",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    productSkuId: integer("productSkuId").notNull().references(() => productSku.id, { onDelete: "cascade" }),
    provider: text("provider", { enum: ["acg", "dujiao_next", "moogold"] }).notNull(),
    normalizedApiOrigin: text("normalizedApiOrigin").notNull(),
    protocolVersion: text("protocolVersion").notNull(),
    upstreamProductId: text("upstreamProductId").notNull(),
    upstreamSkuId: text("upstreamSkuId").notNull(),
    upstreamProductName: text("upstreamProductName").notNull(),
    upstreamSkuName: text("upstreamSkuName").notNull(),
    purchaseContextJson: text("purchaseContextJson"),
    referenceCostMinor: text("referenceCostMinor").notNull(),
    maxCostMinor: text("maxCostMinor").notNull(),
    stockQuantity: integer("stockQuantity").notNull().default(0),
    remoteStatus: text("remoteStatus", {
      enum: ["active", "inactive", "deleted", "unknown"],
    }).notNull().default("unknown"),
    lastSyncedAt: integer("lastSyncedAt", { mode: "timestamp_ms" }),
    lastErrorCode: text("lastErrorCode"),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    createdAt,
    updatedAt,
  },
  (table) => [
    uniqueIndex("supplierBinding_sku_enabled_unique").on(table.productSkuId).where(sql`${table.enabled} = 1`),
    uniqueIndex("supplierBinding_source_sku_unique")
      .on(
        table.provider,
        table.normalizedApiOrigin,
        table.protocolVersion,
        table.upstreamProductId,
        table.upstreamSkuId,
      )
      .where(sql`${table.enabled} = 1`),
    index("supplierBinding_sync_idx").on(
      table.provider,
      table.normalizedApiOrigin,
      table.enabled,
      table.remoteStatus,
      table.lastSyncedAt,
    ),
  ],
);

export const supplierOrder = sqliteTable(
  "supplierOrder",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orderId: integer("orderId").notNull(),
    productSkuId: integer("productSkuId").notNull(),
    supplierBindingId: integer("supplierBindingId").notNull(),
    deliveryRecordId: integer("deliveryRecordId"),
    selectedAccountId: text("selectedAccountId"),
    selectedCredentialsRevision: integer("selectedCredentialsRevision"),
    providerRequestNo: text("providerRequestNo"),
    upstreamOrderId: text("upstreamOrderId"),
    quantity: integer("quantity").notNull(),
    quotedUnitCostMinor: text("quotedUnitCostMinor"),
    totalCostMinor: text("totalCostMinor"),
    currency: text("currency").notNull().default("CNY"),
    bindingSnapshotJson: text("bindingSnapshotJson").notNull(),
    state: text("state").notNull().default("pending"),
    attemptCount: integer("attemptCount").notNull().default(0),
    selectionCount: integer("selectionCount").notNull().default(0),
    accountLockedAt: integer("accountLockedAt", { mode: "timestamp_ms" }),
    nextRetryAt: integer("nextRetryAt", { mode: "timestamp_ms" }),
    lastErrorCode: text("lastErrorCode"),
    lastErrorMessage: text("lastErrorMessage"),
    submittedAt: integer("submittedAt", { mode: "timestamp_ms" }),
    suppliedAt: integer("suppliedAt", { mode: "timestamp_ms" }),
    createdAt,
    updatedAt,
  },
  (table) => [
    uniqueIndex("supplierOrder_order_unique").on(table.orderId),
    uniqueIndex("supplierOrder_account_request_unique").on(table.selectedAccountId, table.providerRequestNo),
    index("supplierOrder_state_retry_idx").on(table.state, table.nextRetryAt, table.id),
    index("supplierOrder_upstream_idx").on(table.selectedAccountId, table.upstreamOrderId),
  ],
);

export const supplierSyncSettings = sqliteTable("supplierSyncSettings", {
  id: integer("id").primaryKey().default(1),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  intervalMs: integer("intervalMs").notNull().default(3600000),
  lastStartedAt: integer("lastStartedAt", { mode: "timestamp_ms" }),
  lastCompletedAt: integer("lastCompletedAt", { mode: "timestamp_ms" }),
  lastStatus: text("lastStatus", {
    enum: ["idle", "running", "success", "failed"],
  }).notNull().default("idle"),
  lastError: text("lastError"),
  createdAt,
  updatedAt,
});

export const scheduledTaskRun = sqliteTable(
  "scheduledTaskRun",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    task: text("task", { enum: ["MAINTENANCE"] }).notNull(),
    status: text("status", {
      enum: ["RUNNING", "SUCCESS", "PARTIAL", "FAILED"],
    }).notNull(),
    scannedOrderCount: integer("scannedOrderCount"),
    closedOrderCount: integer("closedOrderCount"),
    pushRetryAttempted: integer("pushRetryAttempted"),
    pushRetrySent: integer("pushRetrySent"),
    pushRetryExhausted: integer("pushRetryExhausted"),
    error: text("error"),
    startedAt: integer("startedAt", { mode: "timestamp_ms" }).notNull(),
    completedAt: integer("completedAt", { mode: "timestamp_ms" }),
  },
  (table) => [index("scheduledTaskRun_task_startedAt_idx").on(table.task, table.startedAt)],
);

export const s3Config = sqliteTable("s3Config", {
  id: integer("id").primaryKey().default(1),
  configJson: text("configJson").notNull(),
  accessKeyId: text("accessKeyId"),
  secretAccessKey: text("secretAccessKey"),
  createdAt,
  updatedAt,
});

export const media = sqliteTable(
  "media",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    originalName: text("originalName").notNull(),
    storedName: text("storedName").notNull(),
    mimeType: text("mimeType").notNull(),
    fileSize: integer("fileSize").notNull(),
    fileKey: text("fileKey").notNull(),
    url: text("url").notNull(),
    path: text("path"),
    metadataJson: text("metadataJson"),
    uploadedBy: text("uploadedBy").notNull().references(() => user.id),
    uploadedAt: integer("uploadedAt", { mode: "timestamp_ms" }).notNull(),
    updatedAt,
  },
  (table) => [
    uniqueIndex("media_fileKey_unique").on(table.fileKey),
    index("media_mimeType_idx").on(table.mimeType),
    index("media_path_idx").on(table.path),
    index("media_uploadedAt_id_idx").on(table.uploadedAt, table.id),
  ],
);
