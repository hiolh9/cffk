import { and, eq, isNull } from "drizzle-orm";
import { order, supplierOrder } from "@/database/drizzle/schema";
import { acctSale } from "@/database/drizzle/schema-settlement";
import { createDrizzleDb } from "@/database/drizzle";
import { appError } from "@/lib/app-error";
import { computeRefundRevenueReversalMyr, markAcctSaleRefundOrVoid } from "@/server/accounting/settlement";
import { writeAuditLog } from "@/server/accounting/audit";

export async function refundAdminOrder(
  database: D1Database,
  input: {
    orderId: number;
    type?: "REFUND" | "VOID";
    refundAmountMajor?: number;
    bankImpactMyr?: number;
    reason?: string;
    skipAccounting?: boolean;
    adminUserId: string;
  },
) {
  const db = createDrizzleDb(database);
  if (!Number.isInteger(input.orderId) || input.orderId <= 0) appError("ORDER_ID_INVALID");
  const [record] = await db.select().from(order).where(eq(order.id, input.orderId)).limit(1);
  if (!record) appError("ORDER_NOT_FOUND");
  if (record.paymentStatus !== "PAID" && record.paymentStatus !== "PARTIAL_REFUNDED") {
    appError("ORDER_NOT_PAID");
  }

  let supplierTask: { state: string; upstreamOrderId: string | null } | undefined;
  if (record.fulfillmentSourceSnapshot === "SUPPLIER") {
    const [task] = await db.select({
      state: supplierOrder.state,
      upstreamOrderId: supplierOrder.upstreamOrderId,
    }).from(supplierOrder).where(eq(supplierOrder.orderId, record.id)).limit(1);
    supplierTask = task;
    if (
      task
      && (
        ["submitting", "processing", "uncertain"].includes(task.state)
        || (Boolean(task.upstreamOrderId) && !["supplied", "failed", "refunded"].includes(task.state))
      )
    ) {
      appError("SUPPLIER_ORDER_RECONCILIATION_REQUIRED");
    }
  }

  const currency = (record.currency || "MYR").toUpperCase();
  const totalMajor = currency === "JPY" ? Number(record.amount) : Number(record.amount) / 100;
  const alreadyMajor =
    currency === "JPY" ? Number(record.refundAmountCents ?? 0) : Number(record.refundAmountCents ?? 0) / 100;
  const remaining = Math.max(0, totalMajor - alreadyMajor);
  const refundMajor =
    input.refundAmountMajor != null && Number.isFinite(Number(input.refundAmountMajor))
      ? Number(input.refundAmountMajor)
      : remaining;
  if (refundMajor <= 0 || refundMajor > remaining + 1e-6) appError("ACCT_REFUND_AMOUNT_INVALID");

  const isFull = refundMajor >= remaining - 1e-6;
  if (supplierTask?.state === "pending" && !isFull) {
    appError("SUPPLIER_ORDER_FULL_REFUND_REQUIRED");
  }
  const type = input.type === "VOID" ? "VOID" : "REFUND";
  if (type === "VOID" && (!isFull || alreadyMajor > 0)) appError("ACCT_REFUND_AMOUNT_INVALID");
  const orderIdKey = (record.invoiceNo || record.orderNo || "").trim();
  const [accountingSale] = orderIdKey
    ? await db.select({
        revenueMyr: acctSale.revenueMyr,
        originalAmount: acctSale.originalAmount,
        refundMyr: acctSale.refundMyr,
      }).from(acctSale).where(eq(acctSale.orderId, orderIdKey)).limit(1)
    : [];
  const revenueReversalMyr = accountingSale
    ? computeRefundRevenueReversalMyr({
        saleRevenueMyr: Number(accountingSale.revenueMyr),
        originalAmount: Number(accountingSale.originalAmount),
        alreadyRefundedMyr: Number(accountingSale.refundMyr ?? 0),
        refundAmountMajor: refundMajor,
        isFull,
      })
    : null;
  const refundCents = currency === "JPY" ? Math.round(refundMajor) : Math.round(refundMajor * 100);
  const newRefundCents = Number(record.refundAmountCents ?? 0) + refundCents;
  const now = new Date();
  const paymentStatus = isFull ? "REFUNDED" : "PARTIAL_REFUNDED";

  // Atomically cancel a not-yet-submitted task before refunding its payment.
  // The supplier worker claims pending tasks with the same state predicate.
  if (isFull && supplierTask?.state === "pending") {
    const [cancelled] = await db.update(supplierOrder).set({
      state: "refunded",
      nextRetryAt: null,
      updatedAt: now,
    }).where(and(
      eq(supplierOrder.orderId, record.id),
      eq(supplierOrder.state, "pending"),
      isNull(supplierOrder.upstreamOrderId),
    )).returning({ id: supplierOrder.id });
    if (!cancelled) appError("SUPPLIER_ORDER_RECONCILIATION_REQUIRED");
  }

  await db
    .update(order)
    .set({
      paymentStatus,
      status: isFull ? "CLOSED" : record.status,
      refundedAt: now,
      refundAmountCents: newRefundCents,
      refundReason: (input.reason || "").trim() || record.refundReason || null,
      updatedAt: now,
    })
    .where(eq(order.id, record.id));

  if (
    isFull
    && supplierTask
    && ["supplied", "failed"].includes(supplierTask.state)
  ) {
    await db.update(supplierOrder).set({ state: "refunded", nextRetryAt: null, updatedAt: now })
      .where(and(eq(supplierOrder.orderId, record.id), eq(supplierOrder.state, supplierTask.state)));
  }

  let accounting: unknown = null;
  // Record each partial refund immediately; keep the sale open until fully refunded.
  if (!input.skipAccounting && revenueReversalMyr !== null && orderIdKey) {
      try {
        accounting = await markAcctSaleRefundOrVoid(database, {
          orderId: orderIdKey,
          type,
          revenueReversalMyr,
          bankImpactMyr: input.bankImpactMyr,
          note: input.reason || `order#${record.id}`,
          actorUserId: input.adminUserId,
        });
      } catch (cause) {
        const msg = cause instanceof Error ? cause.message : "";
        if (msg !== "ACCT_SALE_NOT_FOUND" && msg !== "ACCT_SALE_ALREADY_CLOSED") {
          console.error("order refund accounting link", msg);
        }
      }
  }

  await writeAuditLog(database, {
    actorUserId: input.adminUserId,
    action: isFull ? (type === "VOID" ? "ORDER_VOID" : "ORDER_REFUND") : "ORDER_PARTIAL_REFUND",
    entityType: "order",
    entityId: String(record.id),
    after: { paymentStatus, refundAmountCents: newRefundCents, accounting },
  });

  return {
    id: record.id,
    orderNo: record.orderNo,
    paymentStatus,
    refundAmountCents: newRefundCents,
    isFull,
  };
}
