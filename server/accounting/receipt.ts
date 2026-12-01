import { eq } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { order } from "@/database/drizzle/schema";
import { acctReceipt, acctReceiptProfile } from "@/database/drizzle/schema-accounting";

const RECEIPT_TIME_ZONE = "Asia/Kuala_Lumpur";

function receiptYear(at: Date) {
  return Number(new Intl.DateTimeFormat("en", {
    timeZone: RECEIPT_TIME_ZONE,
    year: "numeric",
  }).format(at));
}

/**
 * Issue one immutable receipt for a paid order.
 * Sequence allocation and receipt insert share one D1 batch transaction.
 * Repeated event delivery returns the existing receipt without consuming a number.
 */
export async function ensureOrderReceipt(database: D1Database, orderId: number, issuedAt = new Date()) {
  const db = createDrizzleDb(database);
  const [record] = await db.select({
    orderNo: order.orderNo,
    paymentStatus: order.paymentStatus,
    amount: order.amount,
    paymentFeeCents: order.paymentFeeCents,
    currency: order.currency,
    paymentProvider: order.paymentProvider,
    paymentChannel: order.paymentChannel,
    paymentMethodKind: order.paymentMethodKind,
    paymentReference: order.paymentReference,
    paidAt: order.paidAt,
    createdAt: order.createdAt,
    contactType: order.contactType,
    contactValue: order.contactValue,
    productName: order.productNameSnapshot,
    productSkuName: order.productSkuNameSnapshot,
    quantity: order.quantity,
    unitPrice: order.unitPrice,
    originalAmount: order.originalAmount,
    discountAmount: order.discountAmount,
    taxType: order.taxType,
    sstApplicable: order.sstApplicable,
    sstAmountMyrCents: order.sstAmountMyrCents,
    localTaxCollectedMyrCents: order.localTaxCollectedMyrCents,
    taxExemptReason: order.taxExemptReason,
  }).from(order).where(eq(order.id, orderId)).limit(1);

  if (!record || record.paymentStatus !== "PAID") return null;

  const [profile] = await db.select().from(acctReceiptProfile).where(eq(acctReceiptProfile.id, 1)).limit(1);
  const [existing] = await db.select({ receiptNo: acctReceipt.receiptNo })
    .from(acctReceipt)
    .where(eq(acctReceipt.orderId, orderId))
    .limit(1);
  if (existing) return existing.receiptNo;

  const issued = record.paidAt ?? issuedAt;
  const year = receiptYear(issued);
  const paymentMethod = record.paymentMethodKind === "DIRECT_TRANSFER"
    ? "BANK_TRANSFER"
    : [record.paymentProvider, record.paymentChannel].filter(Boolean).join(":") || "GATEWAY";
  const snapshot = {
    schemaVersion: 1,
    receiptNo: null,
    receiptDate: issued.toISOString(),
    orderNo: record.orderNo,
    seller: {
      businessName: profile?.businessName || "Sparkpay Digital Services",
      registrationNo: profile?.registrationNo ?? null,
      tin: profile?.tin ?? null,
      address: profile?.businessAddress ?? null,
      email: profile?.businessEmail ?? null,
      phone: profile?.businessPhone ?? null,
      sstRegistrationNo: profile?.sstRegistrationNo ?? null,
    },
    customer: { contactType: record.contactType, contact: record.contactValue },
    items: [{
      description: [record.productName, record.productSkuName].filter(Boolean).join(" - "),
      quantity: record.quantity,
      unitPriceMinor: record.unitPrice,
    }],
    subtotalMinor: record.originalAmount ?? record.unitPrice * record.quantity,
    discountMinor: record.discountAmount ?? 0,
    receivedAmountMinor: record.amount,
    paymentFeeMinor: record.paymentFeeCents ?? 0,
    currency: record.currency || "MYR",
    tax: {
      taxType: record.taxType,
      sstApplicable: Boolean(record.sstApplicable),
      sstAmountMyrCents: record.sstAmountMyrCents,
      localTaxCollectedMyrCents: record.localTaxCollectedMyrCents,
      exemptionReason: record.taxExemptReason ?? null,
    },
    payment: { method: paymentMethod, reference: record.paymentReference ?? null },
  };

  await database.batch([
    database.prepare(`
      INSERT INTO "acctReceiptSequence" ("year", "nextValue")
      SELECT ?, 2
      WHERE EXISTS (
        SELECT 1 FROM "order" WHERE "id" = ? AND "paymentStatus" = 'PAID'
      ) AND NOT EXISTS (SELECT 1 FROM "acctReceipt" WHERE "orderId" = ?)
      ON CONFLICT("year") DO UPDATE SET "nextValue" = "acctReceiptSequence"."nextValue" + 1
    `).bind(year, orderId, orderId),
    database.prepare(`
      INSERT INTO "acctReceipt" (
        "receiptId", "receiptNo", "orderId", "issuedAt", "amountMinor", "currency",
        "paymentMethod", "paymentReference", "status", "snapshotJson", "createdAt"
      )
      SELECT ?, 'RCP-' || ? || '-' || printf('%06d', "nextValue" - 1), ?, ?, ?, ?, ?, ?, 'ISSUED', ?, ?
      FROM "acctReceiptSequence"
      WHERE "year" = ?
        AND EXISTS (SELECT 1 FROM "order" WHERE "id" = ? AND "paymentStatus" = 'PAID')
        AND NOT EXISTS (SELECT 1 FROM "acctReceipt" WHERE "orderId" = ?)
    `).bind(
      crypto.randomUUID(), year, orderId, issued.getTime(), record.amount, record.currency || "MYR",
      paymentMethod, record.paymentReference ?? null, JSON.stringify(snapshot), issuedAt.getTime(),
      year, orderId, orderId,
    ),
  ]);

  const [receipt] = await db.select({
    receiptNo: acctReceipt.receiptNo,
    snapshotJson: acctReceipt.snapshotJson,
  }).from(acctReceipt)
    .where(eq(acctReceipt.orderId, orderId))
    .limit(1);
  if (!receipt) return null;

  // Fill the allocated number into the immutable JSON snapshot once.
  const stored = JSON.parse(receipt.snapshotJson) as Record<string, unknown>;
  stored.receiptNo = receipt.receiptNo;
  await db.update(acctReceipt)
    .set({ snapshotJson: JSON.stringify(stored) })
    .where(eq(acctReceipt.orderId, orderId));
  return receipt.receiptNo;
}
