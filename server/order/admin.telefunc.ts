import { telefuncAction } from "@/server/telefunc-action";
import { and, count, desc, eq, gte, isNull, like, lt } from "drizzle-orm";
import { acctPersonalPurchase, order, orderDelivery, paymentLog, supplierBinding, supplierOrder } from "@/database/drizzle/schema";
import { appError } from "@/lib/app-error";
import { formatCentsAsYuan } from "@/lib/payment-utils";
import { dateBoundaryInTimezone } from "@/lib/site-timezone";
import { notifyOrderEmailEvents } from "@/server/email/order-events";
import { getSiteSettings } from "@/server/site/public-settings";
import { requireAdminSecure } from "@/server/telefunc-context";
import { assertStepUp } from "@/server/security/step-up";
import type { AddressSnapshot } from "@/server/payment/types";
import { closePendingOrder, deliverPaidOrder } from "./service";
import { PaymentFlowService } from "@/server/payment/flow-service";
import { paymentRepository } from "@/server/payment/repository";
import { createSupplierOrder } from "@/server/supplier/purchase";
import { processSupplierOrder } from "@/server/supplier/process";
import { setOrderCogs } from "@/server/order/cogs";
import { recordSupplierWalletManualDeduction } from "@/server/accounting/supplier-wallet";
import { createPersonalPurchase, reimbursePersonalPurchase } from "@/server/accounting/personal-purchases";
import { writeAuditLog } from "@/server/accounting/audit";
import { canSafelyStopSupplierOrderForManualFulfilment } from "./fulfillment-mode";

type OrderStatus = "PENDING" | "PAID" | "DELIVERED" | "CLOSED" | "FAILED";
type DeliveryStatus = "NOT_DELIVERED" | "DELIVERING" | "DELIVERED" | "FAILED";

function parseAddressSnapshot(value: string | null): AddressSnapshot | null {
  if (!value) return null;
  try {
    const snapshot = JSON.parse(value) as Partial<AddressSnapshot>;
    const fields: Array<keyof Omit<AddressSnapshot, "version" | "postalCode">> = ["recipientName", "phone", "country", "province", "city", "district", "addressLine"];
    if (snapshot.version !== 1 || fields.some((field) => typeof snapshot[field] !== "string")) return null;
    if (snapshot.postalCode !== null && typeof snapshot.postalCode !== "string") return null;
    return snapshot as AddressSnapshot;
  } catch {
    return null;
  }
}

async function internalOnGetAdminOrders(input?: { query?: string; status?: OrderStatus; deliveryStatus?: DeliveryStatus; startDate?: string; endDate?: string; page?: number; pageSize?: number }) {
  const { database, db } = await requireAdminSecure();
  const page = Math.max(1, Math.floor(input?.page ?? 1));
  const pageSize = Math.min(100, Math.max(10, Math.floor(input?.pageSize ?? 20)));
  const conditions = [];
  if (input?.query?.trim()) conditions.push(like(order.orderNo, `%${input.query.trim()}%`));
  if (input?.status) conditions.push(eq(order.status, input.status));
  if (input?.deliveryStatus) conditions.push(eq(order.deliveryStatus, input.deliveryStatus));
  if (input?.startDate || input?.endDate) {
    const timezone = (await getSiteSettings(database)).timezone;
    if (input.startDate) conditions.push(gte(order.createdAt, dateBoundaryInTimezone(input.startDate, timezone)));
    if (input.endDate) conditions.push(lt(order.createdAt, dateBoundaryInTimezone(input.endDate, timezone, true)));
  }
  const where = conditions.length ? and(...conditions) : undefined;
  const [orders, totalRows] = await Promise.all([
    db.select({ id: order.id, orderNo: order.orderNo, productName: order.productNameSnapshot, quantity: order.quantity, amount: order.amount, contactType: order.contactType, contactValue: order.contactValue, paymentProvider: order.paymentProvider, paymentChannel: order.paymentChannel, status: order.status, paymentStatus: order.paymentStatus, deliveryType: order.deliveryTypeSnapshot, fulfillmentMode: order.fulfillmentModeSnapshot, fulfillmentSource: order.fulfillmentSourceSnapshot, deliveryStatus: order.deliveryStatus, createdAt: order.createdAt, paidAt: order.paidAt, deliveredAt: order.deliveredAt }).from(order).where(where).orderBy(desc(order.createdAt), desc(order.id)).limit(pageSize).offset((page - 1) * pageSize),
    db.select({ value: count() }).from(order).where(where),
  ]);
  return { orders: orders.map((record) => ({ ...record, amount: formatCentsAsYuan(record.amount) })), total: totalRows[0]?.value ?? 0, page, pageSize };
}

async function internalOnGetAdminOrderDetail(input: { orderId: number }) {
  const { db } = await requireAdminSecure();
  const [record] = await db.select().from(order).where(eq(order.id, input.orderId)).limit(1);
  if (!record) appError("ORDER_NOT_FOUND");
  const [deliveries, payments, personalPurchases] = await Promise.all([
    db.select().from(orderDelivery).where(eq(orderDelivery.orderId, record.id)).orderBy(desc(orderDelivery.createdAt)),
    db.select({ id: paymentLog.id, eventType: paymentLog.eventType, verifyStatus: paymentLog.verifyStatus, message: paymentLog.message, createdAt: paymentLog.createdAt }).from(paymentLog).where(eq(paymentLog.orderId, record.id)).orderBy(desc(paymentLog.createdAt)),
    db.select().from(acctPersonalPurchase).where(eq(acctPersonalPurchase.sourceOrderPk, record.id)).orderBy(desc(acctPersonalPurchase.purchaseDate), desc(acctPersonalPurchase.createdAt)),
  ]);
  const { addressSnapshotJson, ...orderRecord } = record;
  return { order: { ...orderRecord, amount: formatCentsAsYuan(record.amount), addressSnapshot: parseAddressSnapshot(addressSnapshotJson) }, deliveries, payments, personalPurchases };
}

async function internalOnCloseAdminOrder(input: { orderId: number }) {
  const { database, db } = await requireAdminSecure();
  await closePendingOrder(database, input.orderId);
  const [record] = await db.select({ id: order.id, status: order.status }).from(order).where(eq(order.id, input.orderId)).limit(1);
  if (!record) appError("ORDER_NOT_FOUND");
  if (record.status !== "CLOSED") appError("ORDER_CANNOT_CLOSE");
  return record;
}

/** Manual mark-paid / replenish triggers supplier debit — require fresh step-up. */
async function internalOnReplenishAdminOrder(input: { orderId: number }) {
  const { database, runtime, db, adminUserId } = await requireAdminSecure();
  await assertStepUp(database, adminUserId);
  if (!input || typeof input !== "object" || !Number.isInteger(input.orderId) || input.orderId <= 0) appError("ORDER_ID_INVALID");
  const [record] = await db.select({ id: order.id, orderNo: order.orderNo, status: order.status, paymentStatus: order.paymentStatus }).from(order).where(eq(order.id, input.orderId)).limit(1);
  if (!record) appError("ORDER_NOT_FOUND");
  if (record.status !== "PENDING" || record.paymentStatus !== "UNPAID") appError("ORDER_NOT_PAYABLE");
  const attempt = await paymentRepository(database).latestAttempt(record.id);
  const outcome = await new PaymentFlowService(database, runtime).confirm(record.orderNo, "ADMIN_MANUAL", undefined, attempt?.id);
  if (outcome === "NOT_PAYABLE") appError("ORDER_NOT_PAYABLE");
  if (outcome === "PAYMENT_EXCEPTION") appError("ORDER_PAYMENT_EXCEPTION");
  return { id: record.id, outcome };
}

async function internalOnRetryAutomaticDelivery(input: { orderId: number }) {
  const { database, runtime, db, adminUserId } = await requireAdminSecure();
  await assertStepUp(database, adminUserId);
  const [snapshot] = await db.select({ fulfillmentSource: order.fulfillmentSourceSnapshot, fulfillmentMode: order.fulfillmentModeSnapshot }).from(order).where(eq(order.id, input.orderId)).limit(1);
  if (!snapshot) appError("ORDER_NOT_FOUND");
  if (snapshot.fulfillmentMode === "MANUAL") appError("ORDER_MANUAL_FULFILMENT_ONLY");
  if (snapshot.fulfillmentSource === "SUPPLIER") {
    const supplierTask = await createSupplierOrder(database, input.orderId);
    if (!supplierTask?.id) appError("SUPPLIER_ORDER_CREATE_FAILED");
    const result = await processSupplierOrder(database, supplierTask.id, runtime);
    if (result.status !== "supplied") appError("ORDER_DELIVERY_NOT_COMPLETED");
  } else {
    await deliverPaidOrder(database, input.orderId);
  }
  await notifyOrderEmailEvents(database, runtime);
  return { ok: true };
}


async function internalOnSetOrderFulfillmentMode(input: { orderId: number; mode: "AUTO" | "MANUAL" }) {
  const { database, db, adminUserId } = await requireAdminSecure();
  await assertStepUp(database, adminUserId);
  if (!input || !Number.isInteger(input.orderId) || input.orderId <= 0) appError("ORDER_ID_INVALID");
  if (input.mode !== "AUTO" && input.mode !== "MANUAL") appError("ORDER_FULFILMENT_MODE_INVALID");
  const [record] = await db.select({
    paymentStatus: order.paymentStatus,
    status: order.status,
    deliveryStatus: order.deliveryStatus,
    fulfillmentMode: order.fulfillmentModeSnapshot,
  }).from(order).where(eq(order.id, input.orderId)).limit(1);
  if (!record) appError("ORDER_NOT_FOUND");
  if (record.deliveryStatus === "DELIVERED") appError("ORDER_ALREADY_DELIVERED");
  let stoppedSupplierTask = false;
  if (input.mode === "MANUAL") {
    if (record.paymentStatus !== "PAID") appError("ORDER_NOT_PAID");

    const [task] = await db.select({
      id: supplierOrder.id,
      state: supplierOrder.state,
      upstreamOrderId: supplierOrder.upstreamOrderId,
      submittedAt: supplierOrder.submittedAt,
      lastErrorCode: supplierOrder.lastErrorCode,
    }).from(supplierOrder).where(eq(supplierOrder.orderId, input.orderId)).limit(1);

    if (task && !canSafelyStopSupplierOrderForManualFulfilment(task)) {
      // A submitting / processing / uncertain task may already have reached the
      // supplier. Do not pretend it was cancelled: that could cause a duplicate top-up.
      appError("SUPPLIER_FULFILMENT_ALREADY_PROCESSING");
    }

    if (task?.state === "pending") {
      // Compare-and-set prevents a worker that has already claimed the task from
      // being overwritten. Only an untouched pending task can be stopped safely.
      const stopped = await db.update(supplierOrder).set({
        state: "failed",
        lastErrorCode: "manual_fulfilment_override",
        lastErrorMessage: "Stopped before upstream submission because the order was switched to manual fulfilment.",
        nextRetryAt: null,
        updatedAt: new Date(),
      }).where(and(
        eq(supplierOrder.id, task.id),
        eq(supplierOrder.state, "pending"),
        isNull(supplierOrder.upstreamOrderId),
        isNull(supplierOrder.submittedAt),
      )).returning({ id: supplierOrder.id });
      if (!stopped.length) appError("SUPPLIER_FULFILMENT_ALREADY_PROCESSING");
      stoppedSupplierTask = true;
    }
  }

  const now = new Date();
  await db.update(order).set({
    fulfillmentModeSnapshot: input.mode,
    ...(input.mode === "MANUAL" ? {
      deliveryStatus: "NOT_DELIVERED",
      deliveryToken: null,
      deliveryLeaseUntil: null,
      ...(record.status === "FAILED" ? { status: "PAID" as const } : {}),
    } : {}),
    updatedAt: now,
  }).where(eq(order.id, input.orderId));
  await writeAuditLog(database, {
    actorUserId: adminUserId,
    action: "ORDER_FULFILMENT_MODE_CHANGE",
    entityType: "order",
    entityId: String(input.orderId),
    before: { fulfillmentMode: record.fulfillmentMode },
    after: {
      fulfillmentMode: input.mode,
      stoppedUnsubmittedSupplierTask: stoppedSupplierTask,
    },
  });
  return { ok: true, mode: input.mode };
}

async function internalOnRecordManualDelivery(input: {
  orderId: number;
  content: string;
  failed?: boolean;
  supplierReference?: string;
  supplierOrderReference?: string;
  actualSupplierDebitMyr?: number;
  supplierPurchaseDate?: string;
  note?: string;
}) {
  const { database, runtime, db, adminUserId } = await requireAdminSecure();
  await assertStepUp(database, adminUserId);
  if (!input || !Number.isInteger(input.orderId) || input.orderId <= 0) appError("ORDER_ID_INVALID");
  const content = String(input.content ?? "").trim();
  if (!content || content.length > 10000) appError("DELIVERY_CONTENT_INVALID");
  const [record] = await db.select().from(order).where(eq(order.id, input.orderId)).limit(1);
  if (!record) appError("ORDER_NOT_FOUND");
  if (record.paymentStatus !== "PAID") appError("ORDER_NOT_PAID");
  if (record.deliveryStatus === "DELIVERED") appError("ORDER_ALREADY_DELIVERED");

  const isSupplierOrder = record.fulfillmentSourceSnapshot === "SUPPLIER";
  const hasSupplierPurchaseData =
    input.actualSupplierDebitMyr !== undefined ||
    Boolean(input.supplierOrderReference?.trim());

  if (isSupplierOrder && record.fulfillmentModeSnapshot !== "MANUAL") {
    appError("ORDER_MANUAL_FULFILMENT_ONLY");
  }

  if (isSupplierOrder) {
    // A successful manual supplier fulfilment must include the actual wallet
    // debit and upstream reference. For a failed customer delivery, these are
    // optional because the supplier may not have charged; when supplied, they
    // are still booked even though the customer delivery failed.
    if (!input.failed || hasSupplierPurchaseData) {
      const amountMyr = Number(input.actualSupplierDebitMyr);
      const supplierOrderReference = input.supplierOrderReference?.trim() ?? "";
      if (!Number.isFinite(amountMyr) || amountMyr <= 0 || !supplierOrderReference) {
        appError("VALIDATION_FAILED");
      }
      if (!record.productSkuId) appError("SUPPLIER_BINDING_NOT_FOUND");

      const [binding] = await db.select({
        provider: supplierBinding.provider,
      }).from(supplierBinding)
        .where(eq(supplierBinding.productSkuId, record.productSkuId))
        .orderBy(desc(supplierBinding.enabled), desc(supplierBinding.updatedAt))
        .limit(1);
      if (!binding) appError("SUPPLIER_BINDING_NOT_FOUND");

      const purchaseDateText = input.supplierPurchaseDate?.trim();
      let purchaseDate = new Date();
      if (purchaseDateText) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(purchaseDateText)) appError("DATE_INVALID");
        purchaseDate = new Date(`${purchaseDateText}T12:00:00.000Z`);
        if (Number.isNaN(purchaseDate.getTime()) || purchaseDate.toISOString().slice(0, 10) !== purchaseDateText) {
          appError("DATE_INVALID");
        }
      }

      try {
        const deduction = await recordSupplierWalletManualDeduction(database, {
          entryDate: purchaseDate,
          amountMyr,
          supplierKey: binding.provider,
          supplierOrderRef: supplierOrderReference,
          orderId: record.id,
          createdBy: adminUserId,
        });
        await setOrderCogs(database, {
          orderId: record.id,
          cogsAmountMyr: deduction.totalMyrForOrder,
          cogsSource: "LOCAL_PREPAID",
          note: `Manual supplier portal wallet debit: ${binding.provider} / ${supplierOrderReference}`,
          actorUserId: adminUserId,
        });
        await writeAuditLog(database, {
          actorUserId: adminUserId,
          action: "MANUAL_SUPPLIER_WALLET_DEDUCTION",
          entityType: "order",
          entityId: String(record.id),
          after: {
            supplierKey: binding.provider,
            supplierOrderReference,
            actualSupplierDebitMyr: amountMyr,
            cumulativeManualSupplierCostMyr: deduction.totalMyrForOrder,
            alreadyRecorded: deduction.alreadyRecorded,
          },
        });
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : "";
        if (message === "SUPPLIER_MANUAL_REF_ALREADY_USED" || message === "SUPPLIER_MANUAL_DEDUCTION_INVALID") {
          appError("VALIDATION_FAILED");
        }
        throw cause;
      }
    }
  } else if (hasSupplierPurchaseData) {
    // LOCAL/manual-logistics products must never create supplier-wallet entries.
    appError("VALIDATION_FAILED");
  }

  await db.insert(orderDelivery).values({
    orderId: record.id,
    deliveryType: "MANUAL",
    attemptToken: `manual-${record.id}-${Date.now()}`,
    contentSnapshot: content,
    errorCode: input.failed ? "MANUAL_FAILED" : null,
    status: input.failed ? "FAILED" : "SUCCESS",
    createdAt: new Date(),
  });
  await db.update(order).set({
    manualFulfillmentReference:
      input.supplierOrderReference?.trim().slice(0, 200) ||
      input.supplierReference?.trim().slice(0, 200) ||
      null,
    manualFulfillmentNote: input.note?.trim().slice(0, 2000) || null,
    updatedAt: new Date(),
  }).where(eq(order.id, record.id));
  if (!input.failed) {
    await db.update(order).set({
      status: "DELIVERED",
      deliveryStatus: "DELIVERED",
      deliveredAt: new Date(),
      updatedAt: new Date(),
    }).where(eq(order.id, record.id));
  }
  try {
    await notifyOrderEmailEvents(database, runtime);
  } catch (cause) {
    console.error("manual-delivery-notification", cause);
  }
  return { ok: true };
}

/** Manual COGS for Taobao / variable cost â€” actual MYR required; CNY optional. */
async function internalOnSetOrderCogs(input: {
  orderId: number;
  cogsAmountMyr: number;
  cogsSource?: "LOCAL_PREPAID" | "CROSS_BORDER" | "LOCAL_STOCK";
  cogsOriginalCny?: number | null;
  exchangeRateUsed?: number | null;
  note?: string | null;
}) {
  const { database, adminUserId } = await requireAdminSecure();
  await assertStepUp(database, adminUserId);
  if (!input || !Number.isInteger(input.orderId) || input.orderId <= 0) appError("ORDER_ID_INVALID");
  try {
    return await setOrderCogs(database, {
      orderId: input.orderId,
      cogsAmountMyr: input.cogsAmountMyr,
      cogsSource: input.cogsSource,
      cogsOriginalCny: input.cogsOriginalCny,
      exchangeRateUsed: input.exchangeRateUsed,
      note: input.note,
      actorUserId: adminUserId,
    });
  } catch (e) {
    if (e instanceof Error && e.message === "ORDER_NOT_FOUND") appError("ORDER_NOT_FOUND");
    if (e instanceof Error && e.message === "COGS_MYR_INVALID") appError("VALIDATION_FAILED");
    throw e;
  }
}

export const onSetOrderCogs = telefuncAction(internalOnSetOrderCogs);
async function internalOnCreatePersonalPurchase(input: {
  sourceOrderPk: number;
  supplierName: string;
  supplierOrderRef?: string;
  purchaseDate: string;
  currency: string;
  originalAmount: number;
  exchangeRateToMyr?: number | null;
  amountMyr: number;
  paymentFeeMyr?: number;
  paidBy: "OWNER" | "BUSINESS";
  paymentChannel?: string;
  bankAccountId?: string;
  invoiceRef?: string;
  receiptUrl?: string;
  notes?: string;
  isTaxDeductible?: boolean;
}) {
  const { database, adminUserId } = await requireAdminSecure();
  await assertStepUp(database, adminUserId);
  if (!Number.isInteger(input?.sourceOrderPk) || input.sourceOrderPk <= 0) appError("ORDER_ID_INVALID");
  const purchaseDate = new Date(input.purchaseDate);
  if (Number.isNaN(purchaseDate.getTime())) appError("DATE_INVALID");
  if (input.paidBy !== "OWNER" && input.paidBy !== "BUSINESS") appError("VALIDATION_FAILED");
  try {
    const result = await createPersonalPurchase(database, {
      ...input,
      purchaseDate,
      createdBy: adminUserId,
    });
    await writeAuditLog(database, {
      actorUserId: adminUserId,
      action: "ACCT_PERSONAL_PURCHASE_CREATE",
      entityType: "acctPersonalPurchase",
      entityId: result.purchaseId,
      after: result,
    });
    return result;
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "";
    if (message.startsWith("PERSONAL_PURCHASE_") || message === "ORDER_NOT_FOUND" || message === "ORDER_NOT_PAID" || message.startsWith("ACCOUNTING_FX_RATE_MISSING:")) {
      appError(message as never);
    }
    throw cause;
  }
}

async function internalOnReimbursePersonalPurchase(input: {
  purchaseId: string;
  bankAccountId: string;
  amountMyr: number;
  reimbursementDate: string;
  reference: string;
}) {
  const { database, adminUserId } = await requireAdminSecure();
  await assertStepUp(database, adminUserId);
  const reimbursementDate = new Date(input.reimbursementDate);
  if (Number.isNaN(reimbursementDate.getTime())) appError("DATE_INVALID");
  try {
    const result = await reimbursePersonalPurchase(database, {
      ...input,
      reimbursementDate,
      createdBy: adminUserId,
    });
    await writeAuditLog(database, {
      actorUserId: adminUserId,
      action: "ACCT_PERSONAL_PURCHASE_REIMBURSE",
      entityType: "acctPersonalPurchase",
      entityId: result.purchaseId,
      after: result,
    });
    return result;
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "";
    if (message.startsWith("PERSONAL_PURCHASE_")) appError(message as never);
    throw cause;
  }
}

export const onCreatePersonalPurchase = telefuncAction(internalOnCreatePersonalPurchase);
export const onReimbursePersonalPurchase = telefuncAction(internalOnReimbursePersonalPurchase);

export const onGetAdminOrders = telefuncAction(internalOnGetAdminOrders);
export const onGetAdminOrderDetail = telefuncAction(internalOnGetAdminOrderDetail);
export const onCloseAdminOrder = telefuncAction(internalOnCloseAdminOrder);
export const onReplenishAdminOrder = telefuncAction(internalOnReplenishAdminOrder);
export const onRetryAutomaticDelivery = telefuncAction(internalOnRetryAutomaticDelivery);
export const onRecordManualDelivery = telefuncAction(internalOnRecordManualDelivery);
export const onSetOrderFulfillmentMode = telefuncAction(internalOnSetOrderFulfillmentMode);
