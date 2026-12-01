import { and, desc, eq, isNull } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { order, orderDelivery, supplierBinding, supplierOrder } from "@/database/drizzle/schema";
import { acctSale } from "@/database/drizzle/schema-settlement";
import { recordSupplierWalletManualDeduction } from "@/server/accounting/supplier-wallet";

const SUPPLIER_PROVIDERS = new Set(["acg", "dujiao_next", "moogold"]);

function resolveSupplierProvider(snapshotJson: string, bindingProvider?: string | null) {
  try {
    const snapshot = JSON.parse(snapshotJson) as { provider?: unknown };
    if (typeof snapshot.provider === "string" && SUPPLIER_PROVIDERS.has(snapshot.provider)) {
      return snapshot.provider;
    }
  } catch {
    /* fall back to the current binding only when the historical snapshot cannot be read */
  }
  if (bindingProvider && SUPPLIER_PROVIDERS.has(bindingProvider)) return bindingProvider;
  throw new Error("SUPPLIER_MANUAL_PROVIDER_SNAPSHOT_INVALID");
}

/**
 * Resolve an uncertain API task after an operator has independently verified
 * and completed the top-up in the supplier portal.
 *
 * This function deliberately does not import or call a supplier adapter.
 * It records actual manual cost/delivery, switches the business order's
 * fulfilment snapshot to MANUAL (so wallet reporting excludes API COGS), and
 * closes the supplier task as supplied with no upstream API order ID.
 */
export async function confirmUncertainSupplierOrderManualFulfilment(
  database: D1Database,
  input: {
    supplierOrderId: number;
    supplierOrderReference: string;
    actualSupplierDebitMyr: number;
    supplierPurchaseDate: Date;
    deliveryContent: string;
    note?: string | null;
    createdBy?: string | null;
  },
) {
  const db = createDrizzleDb(database);
  if (!Number.isInteger(input.supplierOrderId) || input.supplierOrderId <= 0) {
    throw new Error("SUPPLIER_MANUAL_TASK_ID_INVALID");
  }
  const reference = input.supplierOrderReference.trim().replaceAll("[", "").replaceAll("]", "").slice(0, 160);
  const amount = Math.round(Number(input.actualSupplierDebitMyr) * 100) / 100;
  const deliveryContent = input.deliveryContent.trim();
  if (!reference || !Number.isFinite(amount) || amount <= 0) {
    throw new Error("SUPPLIER_MANUAL_PURCHASE_DETAILS_REQUIRED");
  }
  if (!deliveryContent || deliveryContent.length > 10_000) {
    throw new Error("SUPPLIER_MANUAL_DELIVERY_CONTENT_INVALID");
  }
  if (Number.isNaN(input.supplierPurchaseDate.getTime())) {
    throw new Error("SUPPLIER_MANUAL_PURCHASE_DATE_INVALID");
  }

  const [task] = await db.select().from(supplierOrder)
    .where(eq(supplierOrder.id, input.supplierOrderId)).limit(1);
  if (!task) throw new Error("SUPPLIER_ORDER_NOT_FOUND");

  if (task.state === "supplied" && task.lastErrorCode === "manual_supplier_fulfilled_no_api_order_id") {
    return {
      supplierOrderId: task.id,
      orderId: task.orderId,
      state: "supplied" as const,
      alreadyCompleted: true,
      deliveryRecordId: task.deliveryRecordId,
      actualSupplierDebitMyr: amount,
    };
  }

  // A manual completion is safe for any unresolved no-ID supplier task:
  // the admin explicitly verifies the supplier portal result and enters the
  // actual debit/reference. No supplier API call is made by this path.
  if (task.state !== "uncertain" || task.upstreamOrderId) {
    throw new Error("SUPPLIER_MANUAL_TASK_NOT_RESOLVABLE");
  }

  const [localOrder] = await db.select({
    id: order.id,
    orderNo: order.orderNo,
    invoiceNo: order.invoiceNo,
    paymentStatus: order.paymentStatus,
    status: order.status,
    deliveryStatus: order.deliveryStatus,
    deliveredAt: order.deliveredAt,
    fulfillmentSourceSnapshot: order.fulfillmentSourceSnapshot,
    manualFulfillmentReference: order.manualFulfillmentReference,
  }).from(order).where(eq(order.id, task.orderId)).limit(1);
  if (!localOrder || localOrder.paymentStatus !== "PAID") {
    throw new Error("SUPPLIER_MANUAL_ORDER_NOT_PAID");
  }
  if (localOrder.fulfillmentSourceSnapshot !== "SUPPLIER") {
    throw new Error("SUPPLIER_MANUAL_ORDER_SOURCE_INVALID");
  }
  if (localOrder.status === "CLOSED") {
    throw new Error("SUPPLIER_MANUAL_ORDER_CLOSED");
  }

  const [binding] = await db.select({ provider: supplierBinding.provider })
    .from(supplierBinding)
    .where(eq(supplierBinding.id, task.supplierBindingId)).limit(1);
  const provider = resolveSupplierProvider(task.bindingSnapshotJson, binding?.provider);

  const [existingManualDelivery] = await db.select({
    id: orderDelivery.id,
    contentSnapshot: orderDelivery.contentSnapshot,
    createdAt: orderDelivery.createdAt,
  }).from(orderDelivery).where(and(
    eq(orderDelivery.orderId, localOrder.id),
    eq(orderDelivery.deliveryType, "MANUAL"),
    eq(orderDelivery.status, "SUCCESS"),
  )).orderBy(desc(orderDelivery.createdAt), desc(orderDelivery.id)).limit(1);

  if (existingManualDelivery && localOrder.manualFulfillmentReference) {
    if (localOrder.manualFulfillmentReference.trim().toLowerCase() !== reference.toLowerCase()) {
      throw new Error("SUPPLIER_MANUAL_EXISTING_REFERENCE_MISMATCH");
    }
  } else if (
    !existingManualDelivery &&
    (localOrder.deliveryStatus === "DELIVERED" || localOrder.status === "DELIVERED")
  ) {
    throw new Error("SUPPLIER_MANUAL_ORDER_ALREADY_DELIVERED");
  }

  // The debit helper is idempotent by supplier + transaction reference. If
  // manual delivery was previously recorded in Orders, re-entering the same
  // reference and amount verifies it without creating a second wallet debit.
  const deduction = await recordSupplierWalletManualDeduction(database, {
    entryDate: input.supplierPurchaseDate,
    amountMyr: amount,
    supplierKey: provider,
    supplierOrderRef: reference,
    orderId: localOrder.id,
    createdBy: input.createdBy,
  });
  // The debit is already rounded to MYR cents by the wallet helper.
  // Update the order directly here to keep this safe manual-resolution path
  // independent of the FX / Cloudflare worker modules used by the generic COGS service.
  const cogsAmountMyrCents = Math.round(deduction.totalMyrForOrder * 100);
  await db.update(order).set({
    cogsSource: "LOCAL_PREPAID",
    cogsAmountMyrCents,
    cogsOriginalCurrency: null,
    cogsOriginalAmountMinor: null,
    exchangeRateUsed: null,
    fxDifferenceCents: 0,
    updatedAt: new Date(),
  }).where(eq(order.id, localOrder.id));
  const orderIdKey = (localOrder.invoiceNo || localOrder.orderNo || "").trim();
  if (orderIdKey) {
    await db.update(acctSale).set({
      cogsMyr: cogsAmountMyrCents / 100,
      updatedAt: new Date(),
    }).where(eq(acctSale.orderId, orderIdKey));
  }

  let deliveryRecordId = existingManualDelivery?.id ?? null;
  let createdDelivery = false;
  if (!deliveryRecordId) {
    const attemptToken = "manual-supplier-task-" + task.id;
    const [existingAttempt] = await db.select({
      id: orderDelivery.id,
      status: orderDelivery.status,
    }).from(orderDelivery).where(eq(orderDelivery.attemptToken, attemptToken)).limit(1);

    if (existingAttempt?.status === "SUCCESS") {
      deliveryRecordId = existingAttempt.id;
      createdDelivery = true;
    } else if (existingAttempt) {
      await db.update(orderDelivery).set({
        contentSnapshot: deliveryContent,
        errorCode: null,
        status: "SUCCESS",
      }).where(eq(orderDelivery.id, existingAttempt.id));
      deliveryRecordId = existingAttempt.id;
      createdDelivery = true;
    } else {
      const [created] = await db.insert(orderDelivery).values({
        orderId: localOrder.id,
        deliveryType: "MANUAL",
        attemptToken,
        contentSnapshot: deliveryContent,
        errorCode: null,
        status: "SUCCESS",
        createdAt: new Date(),
      }).returning({ id: orderDelivery.id });
      if (!created) throw new Error("SUPPLIER_MANUAL_DELIVERY_RECORD_FAILED");
      deliveryRecordId = created.id;
      createdDelivery = true;
    }
  }

  const now = new Date();
  await db.update(order).set({
    fulfillmentModeSnapshot: "MANUAL",
    status: "DELIVERED",
    deliveryStatus: "DELIVERED",
    deliveredAt: localOrder.deliveredAt ?? existingManualDelivery?.createdAt ?? now,
    manualFulfillmentReference: reference,
    manualFulfillmentNote: input.note?.trim().slice(0, 2000) || "Confirmed completed manually in supplier portal; no API retry.",
    updatedAt: now,
  }).where(eq(order.id, localOrder.id));

  const [closed] = await db.update(supplierOrder).set({
    state: "supplied",
    deliveryRecordId,
    suppliedAt: task.suppliedAt ?? now,
    nextRetryAt: null,
    lastErrorCode: "manual_supplier_fulfilled_no_api_order_id",
    lastErrorMessage: (
      "Manually verified and fulfilled through supplier portal. No API order ID was returned; automatic submission/retry is permanently closed. " +
      (input.note?.trim() || "")
    ).slice(0, 500),
    updatedAt: now,
  }).where(and(
    eq(supplierOrder.id, task.id),
    eq(supplierOrder.state, "uncertain"),
    isNull(supplierOrder.upstreamOrderId),
  )).returning({ id: supplierOrder.id });

  if (!closed) {
    const [latest] = await db.select({ state: supplierOrder.state, lastErrorCode: supplierOrder.lastErrorCode })
      .from(supplierOrder).where(eq(supplierOrder.id, task.id)).limit(1);
    if (latest?.state !== "supplied" || latest.lastErrorCode !== "manual_supplier_fulfilled_no_api_order_id") {
      throw new Error("SUPPLIER_MANUAL_TASK_STATE_CHANGED");
    }
  }

  return {
    supplierOrderId: task.id,
    orderId: localOrder.id,
    orderNo: localOrder.invoiceNo || localOrder.orderNo,
    state: "supplied" as const,
    alreadyCompleted: false,
    createdDelivery,
    deliveryRecordId,
    supplierKey: provider,
    supplierOrderReference: reference,
    actualSupplierDebitMyr: amount,
    cumulativeManualSupplierCostMyr: deduction.totalMyrForOrder,
    debitAlreadyRecorded: deduction.alreadyRecorded,
  };
}
