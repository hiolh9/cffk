import { sql } from "drizzle-orm";
import { PUSH_MAX_ATTEMPTS } from "@/lib/push-utils";
import { check, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { user, order, productV2, productSku, createdAt, updatedAt } from "./schema-tables-a";

export const card = sqliteTable(
  "card",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    productId: integer("productId").notNull().references(() => productV2.id),
    productSkuId: integer("productSkuId").references(() => productSku.id),
    content: text("content").notNull(),
    status: text("status", { enum: ["UNUSED", "SOLD", "DISABLED"] }).notNull().default("UNUSED"),
    batchNo: text("batchNo"),
    orderId: integer("orderId").references(() => order.id, { onDelete: "set null" }),
    soldAt: integer("soldAt", { mode: "timestamp_ms" }),
    createdAt,
    updatedAt,
  },
  (table) => [index("card_product_status_idx").on(table.productId, table.status), index("card_orderId_idx").on(table.orderId)],
);

export const orderDelivery = sqliteTable(
  "orderDelivery",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orderId: integer("orderId").notNull().references(() => order.id),
    deliveryType: text("deliveryType").notNull(),
    attemptToken: text("attemptToken").notNull(),
    contentSnapshot: text("contentSnapshot"),
    errorCode: text("errorCode"),
    status: text("status", { enum: ["SUCCESS", "FAILED"] }).notNull().default("SUCCESS"),
    createdAt,
  },
  (table) => [
    uniqueIndex("orderDelivery_attemptToken_unique").on(table.attemptToken),
    index("orderDelivery_orderId_createdAt_idx").on(table.orderId, table.createdAt),
  ],
);

export const paymentAttempt = sqliteTable(
  "paymentAttempt",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orderId: integer("orderId").notNull().references(() => order.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    channel: text("channel"),
    paymentOrderNo: text("paymentOrderNo"),
    status: text("status", { enum: ["CREATING", "PENDING", "PAID", "FAILED"] }).notNull().default("CREATING"),
    createdAt,
    updatedAt,
  },
  (table) => [
    index("paymentAttempt_orderId_createdAt_idx").on(table.orderId, table.createdAt),
    index("paymentAttempt_provider_paymentOrderNo_idx").on(table.provider, table.paymentOrderNo),
  ],
);

export const automaticDeliveryJob = sqliteTable(
  "automaticDeliveryJob",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orderId: integer("orderId").notNull().references(() => order.id, { onDelete: "cascade" }),
    status: text("status", { enum: ["PENDING", "PROCESSING", "SUCCESS", "FAILED"] }).notNull().default("PENDING"),
    leaseUntil: integer("leaseUntil", { mode: "timestamp_ms" }),
    attemptCount: integer("attemptCount").notNull().default(0),
    lastError: text("lastError"),
    createdAt,
    updatedAt,
  },
  (table) => [
    uniqueIndex("automaticDeliveryJob_orderId_unique").on(table.orderId),
    index("automaticDeliveryJob_status_id_idx").on(table.status, table.id),
  ],
);

export const orderEvent = sqliteTable(
  "orderEvent",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    eventKey: text("eventKey").notNull(),
    orderId: integer("orderId").notNull().references(() => order.id, { onDelete: "cascade" }),
    scene: text("scene", {
      enum: ["ORDER_PAID", "DELIVERY_SUCCESS", "DELIVERY_FAILED", "PAYMENT_EXCEPTION"],
    }).notNull(),
    errorMessage: text("errorMessage"),
    status: text("status", { enum: ["PENDING", "PROCESSING", "PROCESSED"] }).notNull().default("PENDING"),
    attemptCount: integer("attemptCount").notNull().default(0),
    availableAt: integer("availableAt", { mode: "timestamp_ms" }).notNull(),
    leaseUntil: integer("leaseUntil", { mode: "timestamp_ms" }),
    createdAt,
    updatedAt,
  },
  (table) => [
    uniqueIndex("orderEvent_eventKey_unique").on(table.eventKey),
    index("orderEvent_status_availableAt_idx").on(table.status, table.availableAt),
  ],
);

export const transactionGuard = sqliteTable("transactionGuard", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  key: text("key").notNull().unique(),
  createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
});

export const paymentProvider = sqliteTable(
  "paymentProvider",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    provider: text("provider").notNull(),
    name: text("name").notNull(),
    isEnabled: integer("isEnabled", { mode: "boolean" }).notNull().default(false),
    sort: integer("sort").notNull().default(0),
    configJson: text("configJson").notNull(),
    createdAt,
    updatedAt,
  },
  (table) => [
    uniqueIndex("paymentProvider_provider_unique").on(table.provider),
    index("paymentProvider_enabled_sort_idx").on(table.isEnabled, table.sort),
  ],
);

export const paymentLog = sqliteTable(
  "paymentLog",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orderId: integer("orderId").references(() => order.id, { onDelete: "set null" }),
    provider: text("provider").notNull(),
    orderNo: text("orderNo"),
    paymentOrderNo: text("paymentOrderNo"),
    eventType: text("eventType").notNull(),
    rawPayload: text("rawPayload").notNull(),
    verifyStatus: text("verifyStatus", { enum: ["PENDING", "VERIFIED", "FAILED"] }).notNull().default("PENDING"),
    message: text("message"),
    createdAt,
  },
  (table) => [
    index("paymentLog_provider_createdAt_idx").on(table.provider, table.createdAt),
    index("paymentLog_orderNo_idx").on(table.orderNo),
    index("paymentLog_orderId_idx").on(table.orderId),
  ],
);

export const pushChannelConfig = sqliteTable(
  "pushChannelConfig",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    channel: text("channel", { enum: ["EMAIL", "WECHAT", "TELEGRAM"] }).notNull(),
    provider: text("provider").notNull(),
    name: text("name").notNull(),
    isEnabled: integer("isEnabled", { mode: "boolean" }).notNull().default(false),
    configJson: text("configJson").notNull(),
    createdAt,
    updatedAt,
  },
  (table) => [
    index("pushChannelConfig_channel_provider_idx").on(table.channel, table.provider),
    index("pushChannelConfig_channel_enabled_idx").on(table.channel, table.isEnabled),
  ],
);

export const orderRequestRateLimit = sqliteTable("orderRequestRateLimit", {
  keyHash: text("keyHash").primaryKey(),
  requestCount: integer("requestCount").notNull(),
  expiresAt: integer("expiresAt").notNull(),
  createdAt: integer("createdAt").notNull(),
  updatedAt: integer("updatedAt").notNull(),
});

export const guestOrderRecoveryChallenge = sqliteTable(
  "guestOrderRecoveryChallenge",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    email: text("email").notNull(),
    codeHash: text("codeHash").notNull(),
    expiresAt: integer("expiresAt", { mode: "timestamp_ms" }).notNull(),
    attemptCount: integer("attemptCount").notNull().default(0),
    createdAt: integer("createdAt", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("guestOrderRecoveryChallenge_email_idx").on(table.email)],
);

export const emailTemplate = sqliteTable(
  "emailTemplate",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    scene: text("scene", {
      enum: [
        "TEST",
        "EMAIL_VERIFICATION",
        "PASSWORD_RESET",
        "GUEST_ORDER_RECOVERY",
        "ORDER_PAID",
        "DELIVERY_SUCCESS",
        "DELIVERY_FAILED",
        "PAYMENT_EXCEPTION",
      ],
    }).notNull(),
    name: text("name").notNull(),
    templateJson: text("templateJson").notNull(),
    createdAt,
    updatedAt,
  },
  (table) => [uniqueIndex("emailTemplate_scene_unique").on(table.scene)],
);

export const pushPolicy = sqliteTable(
  "pushPolicy",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    messageType: text("messageType", { enum: ["NORMAL", "ADMIN"] }).notNull(),
    scene: text("scene", {
      enum: ["ORDER_PAID", "DELIVERY_SUCCESS", "DELIVERY_FAILED", "PAYMENT_EXCEPTION"],
    }).notNull(),
    channelsJson: text("channelsJson").notNull().default("[]"),
    isEnabled: integer("isEnabled", { mode: "boolean" }).notNull().default(true),
    createdAt,
    updatedAt,
  },
  (table) => [uniqueIndex("pushPolicy_messageType_scene_unique").on(table.messageType, table.scene)],
);

export const pushLog = sqliteTable(
  "pushLog",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orderId: integer("orderId").references(() => order.id, { onDelete: "set null" }),
    channelConfigId: integer("channelConfigId").references(() => pushChannelConfig.id, { onDelete: "set null" }),
    idempotencyKey: text("idempotencyKey"),
    messageType: text("messageType", { enum: ["NORMAL", "ADMIN"] }).notNull().default("NORMAL"),
    channel: text("channel", { enum: ["EMAIL", "WECHAT", "TELEGRAM"] }).notNull(),
    provider: text("provider").notNull(),
    scene: text("scene", {
      enum: [
        "TEST",
        "EMAIL_VERIFICATION",
        "PASSWORD_RESET",
        "GUEST_ORDER_RECOVERY",
        "ORDER_PAID",
        "DELIVERY_SUCCESS",
        "DELIVERY_FAILED",
        "PAYMENT_EXCEPTION",
      ],
    }).notNull(),
    recipient: text("recipient").notNull(),
    subject: text("subject"),
    status: text("status", {
      enum: ["PENDING", "PROCESSING", "SUCCESS", "FAILED", "SKIPPED", "EXHAUSTED"],
    }).notNull(),
    attemptCount: integer("attemptCount").notNull().default(0),
    messageId: text("messageId"),
    error: text("error"),
    triggeredBy: text("triggeredBy"),
    createdAt,
    updatedAt: integer("updatedAt", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("pushLog_idempotencyKey_unique").on(table.idempotencyKey),
    index("pushLog_channel_createdAt_idx").on(table.channel, table.createdAt),
    index("pushLog_status_createdAt_idx").on(table.status, table.createdAt),
    index("pushLog_orderId_idx").on(table.orderId),
  ],
);

export const pushRetry = sqliteTable(
  "pushRetry",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    pushLogId: integer("pushLogId").notNull().references(() => pushLog.id, { onDelete: "cascade" }),
    payloadJson: text("payloadJson").notNull(),
    status: text("status", { enum: ["PENDING", "PROCESSING", "EXHAUSTED"] }).notNull().default("PENDING"),
    attemptCount: integer("attemptCount").notNull().default(0),
    maxAttempts: integer("maxAttempts").notNull().default(PUSH_MAX_ATTEMPTS),
    nextAttemptAt: integer("nextAttemptAt", { mode: "timestamp_ms" }).notNull(),
    lastError: text("lastError"),
    createdAt,
    updatedAt,
  },
  (table) => [
    index("pushRetry_status_nextAttemptAt_idx").on(table.status, table.nextAttemptAt),
    uniqueIndex("pushRetry_pushLogId_unique").on(table.pushLogId),
  ],
);

/** Client-supplied order create idempotency (TTL ~5 min). */
export const orderIdempotency = sqliteTable(
  "orderIdempotency",
  {
    keyHash: text("keyHash").primaryKey(),
    userId: text("userId").notNull(),
    orderNo: text("orderNo"),
    orderId: integer("orderId"),
    status: text("status", { enum: ["PENDING", "COMPLETE"] }).notNull().default("PENDING"),
    expiresAt: integer("expiresAt", { mode: "timestamp_ms" }).notNull(),
    createdAt,
  },
  (table) => [
    index("orderIdempotency_userId_idx").on(table.userId),
    index("orderIdempotency_expiresAt_idx").on(table.expiresAt),
  ],
);

/** Payment webhook / notify event-level dedupe. */
export const paymentWebhookEvent = sqliteTable(
  "paymentWebhookEvent",
  {
    eventKey: text("eventKey").primaryKey(),
    provider: text("provider").notNull(),
    orderNo: text("orderNo"),
    orderId: integer("orderId"),
    paymentStatus: text("paymentStatus"),
    createdAt,
  },
  (table) => [
    index("paymentWebhookEvent_provider_createdAt_idx").on(table.provider, table.createdAt),
    index("paymentWebhookEvent_orderNo_idx").on(table.orderNo),
  ],
);
