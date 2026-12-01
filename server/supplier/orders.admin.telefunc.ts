import { and, count, desc, eq, like } from "drizzle-orm";
import { telefuncAction } from "@/server/telefunc-action";
import { requireAdminSecure } from "@/server/telefunc-context";
import { appError } from "@/lib/app-error";
import { supplierBinding, supplierOrder, order } from "@/database/drizzle/schema";
import { processSupplierOrder } from "./process";
import { supplierOrderActionSchema, supplierOrderListQuerySchema } from "./schema";
import { assertStepUp } from "@/server/security/step-up";
import { writeAuditLog } from "@/server/accounting/audit";
import { enqueueOrderEvent, notifyOrderEmailEvents } from "@/server/email/order-events";
import { confirmUncertainSupplierOrderManualFulfilment } from "./manual-fulfilment";

export const onListSupplierOrders = telefuncAction(async (input: unknown = {}) => {
  const { db } = await requireAdminSecure();
  const parsed = supplierOrderListQuerySchema.safeParse(input);
  if (!parsed.success) appError("SUPPLIER_ORDER_INPUT_INVALID");
  const page = parsed.data.page ?? 1;
  const pageSize = parsed.data.pageSize ?? 20;
  const conditions = [];
  if (parsed.data.query) conditions.push(like(order.orderNo, `%${parsed.data.query}%`));
  if (parsed.data.state) conditions.push(eq(supplierOrder.state, parsed.data.state));
  const where = conditions.length ? and(...conditions) : undefined;
  const [items, totalRows] = await Promise.all([
    db.select({ id: supplierOrder.id, orderId: supplierOrder.orderId, orderNo: order.orderNo, provider: supplierBinding.provider, upstreamSkuName: supplierBinding.upstreamSkuName, quantity: supplierOrder.quantity, unitCostMinor: supplierOrder.quotedUnitCostMinor, totalCostMinor: supplierOrder.totalCostMinor, state: supplierOrder.state, selectedAccountId: supplierOrder.selectedAccountId, attemptCount: supplierOrder.attemptCount, selectionCount: supplierOrder.selectionCount, upstreamOrderId: supplierOrder.upstreamOrderId, providerRequestNo: supplierOrder.providerRequestNo, lastErrorCode: supplierOrder.lastErrorCode, lastErrorMessage: supplierOrder.lastErrorMessage, nextRetryAt: supplierOrder.nextRetryAt, createdAt: supplierOrder.createdAt, updatedAt: supplierOrder.updatedAt }).from(supplierOrder).innerJoin(order, eq(order.id, supplierOrder.orderId)).innerJoin(supplierBinding, eq(supplierBinding.id, supplierOrder.supplierBindingId)).where(where).orderBy(desc(supplierOrder.createdAt), desc(supplierOrder.id)).limit(pageSize).offset((page - 1) * pageSize),
    db.select({ value: count() }).from(supplierOrder).innerJoin(order, eq(order.id, supplierOrder.orderId)).where(where),
  ]);
  return { items, total: totalRows[0]?.value ?? 0, page, pageSize };
});

async function parseAction(input: unknown) {
  const parsed = supplierOrderActionSchema.safeParse(input);
  if (!parsed.success) appError("SUPPLIER_ORDER_INPUT_INVALID");
  return parsed.data;
}

export const onRetrySupplierOrder = telefuncAction(async (input: unknown) => {
  const { id } = await parseAction(input);
  const { database, db, runtime } = await requireAdminSecure();
  const [task] = await db.select({
    id: supplierOrder.id,
    state: supplierOrder.state,
    upstreamOrderId: supplierOrder.upstreamOrderId,
  }).from(supplierOrder).where(eq(supplierOrder.id, id)).limit(1);
  if (!task) appError("SUPPLIER_ORDER_NOT_FOUND");
  if (["supplied", "refunded"].includes(task.state)) appError("SUPPLIER_ORDER_ALREADY_FINISHED");
  if (task.state === "uncertain" && !task.upstreamOrderId) appError("SUPPLIER_REQUEST_UNCERTAIN");
  if (task.upstreamOrderId) {
    await db.update(supplierOrder).set({
      state: "uncertain",
      nextRetryAt: new Date(),
      updatedAt: new Date(),
    }).where(eq(supplierOrder.id, task.id));
  } else if (task.state === "failed") {
    await db.update(supplierOrder).set({
      state: "pending",
      selectedAccountId: null,
      selectedCredentialsRevision: null,
      accountLockedAt: null,
      providerRequestNo: null,
      attemptCount: 0,
      lastErrorCode: null,
      lastErrorMessage: null,
      nextRetryAt: new Date(),
      updatedAt: new Date(),
    }).where(eq(supplierOrder.id, task.id));
  } else {
    await db.update(supplierOrder).set({ nextRetryAt: new Date(), updatedAt: new Date() }).where(eq(supplierOrder.id, task.id));
  }
  return processSupplierOrder(database, task.id, runtime);
});

export const onReconcileSupplierOrder = telefuncAction(async (input: unknown) => {
  const { id } = await parseAction(input);
  const { database, db, runtime } = await requireAdminSecure();
  const [task] = await db.select({
    id: supplierOrder.id,
    upstreamOrderId: supplierOrder.upstreamOrderId,
    providerRequestNo: supplierOrder.providerRequestNo,
    state: supplierOrder.state,
    provider: supplierBinding.provider,
  }).from(supplierOrder)
    .innerJoin(supplierBinding, eq(supplierBinding.id, supplierOrder.supplierBindingId))
    .where(eq(supplierOrder.id, id)).limit(1);
  if (!task) appError("SUPPLIER_ORDER_NOT_FOUND");
  if (["supplied", "refunded"].includes(task.state)) appError("SUPPLIER_ORDER_ALREADY_FINISHED");
  const canLookupByPartnerOrderId =
    task.provider === "moogold" &&
    !task.upstreamOrderId &&
    Boolean(task.providerRequestNo);
  if (!task.upstreamOrderId && !canLookupByPartnerOrderId) {
    appError("SUPPLIER_UPSTREAM_ORDER_MISSING");
  }
  await db.update(supplierOrder).set({ nextRetryAt: new Date(), state: "uncertain", updatedAt: new Date() }).where(eq(supplierOrder.id, task.id));
  return processSupplierOrder(database, task.id, runtime);
});

export const onReselectSupplierOrderAccount = telefuncAction(async (input: unknown) => {
  const { id } = await parseAction(input);
  const { db } = await requireAdminSecure();
  const [task] = await db.select({ id: supplierOrder.id, state: supplierOrder.state, upstreamOrderId: supplierOrder.upstreamOrderId }).from(supplierOrder).where(eq(supplierOrder.id, id)).limit(1);
  if (!task) appError("SUPPLIER_ORDER_NOT_FOUND");
  if (task.upstreamOrderId) appError("SUPPLIER_ACCOUNT_LOCKED");
  if (task.state === "uncertain") appError("SUPPLIER_REQUEST_UNCERTAIN");
  if (["supplied", "refunded"].includes(task.state)) appError("SUPPLIER_ORDER_ALREADY_FINISHED");
  await db.update(supplierOrder).set({ selectedAccountId: null, selectedCredentialsRevision: null, accountLockedAt: null, nextRetryAt: new Date(), state: "pending", updatedAt: new Date() }).where(eq(supplierOrder.id, task.id));
  return { id: task.id, state: "pending" as const };
});


/**
 * Explicitly close an uncertain supplier task after the operator has already
 * verified and completed the top-up in the supplier portal. This action never
 * calls processSupplierOrder or any supplier API adapter.
 */
export const onConfirmManualSupplierFulfilment = telefuncAction(async (input: unknown) => {
  if (!input || typeof input !== "object") appError("SUPPLIER_ORDER_INPUT_INVALID");
  const value = input as Record<string, unknown>;
  const id = Number(value.id);
  const actualSupplierDebitMyr = Number(value.actualSupplierDebitMyr);
  const supplierOrderReference = String(value.supplierOrderReference ?? "").trim();
  const deliveryContent = String(value.deliveryContent ?? "").trim();
  const purchaseDateText = String(value.supplierPurchaseDate ?? "").trim();
  const note = String(value.note ?? "").trim();
  if (
    !Number.isInteger(id) || id <= 0 ||
    !supplierOrderReference || supplierOrderReference.length > 160 ||
    !Number.isFinite(actualSupplierDebitMyr) || actualSupplierDebitMyr <= 0 ||
    !deliveryContent || deliveryContent.length > 10_000 ||
    note.length > 2_000 ||
    !/^\d{4}-\d{2}-\d{2}$/.test(purchaseDateText)
  ) appError("VALIDATION_FAILED");

  const supplierPurchaseDate = new Date(purchaseDateText + "T12:00:00.000Z");
  if (
    Number.isNaN(supplierPurchaseDate.getTime()) ||
    supplierPurchaseDate.toISOString().slice(0, 10) !== purchaseDateText
  ) appError("DATE_INVALID");

  const { database, adminUserId, runtime } = await requireAdminSecure();
  await assertStepUp(database, adminUserId);

  const result = await confirmUncertainSupplierOrderManualFulfilment(database, {
    supplierOrderId: id,
    supplierOrderReference,
    actualSupplierDebitMyr,
    supplierPurchaseDate,
    deliveryContent,
    note: note || undefined,
    createdBy: adminUserId,
  });

  await writeAuditLog(database, {
    actorUserId: adminUserId,
    action: "SUPPLIER_ORDER_MANUAL_FULFILMENT_CONFIRMED",
    entityType: "supplierOrder",
    entityId: String(id),
    after: result,
    note: note || "Confirmed manually fulfilled in supplier portal; API resubmission disabled.",
  });

  if (result.createdDelivery) {
    try {
      await enqueueOrderEvent(database, {
        eventKey: "supplier-manual-delivery:" + id,
        orderId: result.orderId,
        scene: "DELIVERY_SUCCESS",
      });
      await notifyOrderEmailEvents(database, runtime);
    } catch (cause) {
      console.error("supplier-manual-delivery-notification", cause);
    }
  }

  return result;
});
