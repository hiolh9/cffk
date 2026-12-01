import { eq } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { order } from "@/database/drizzle/schema";
import { acctInvoice, acctReceiptProfile } from "@/database/drizzle/schema-accounting";

const INVOICE_TIME_ZONE = "Asia/Kuala_Lumpur";

function invoiceYear(at: Date) {
  return Number(new Intl.DateTimeFormat("en", {
    timeZone: INVOICE_TIME_ZONE,
    year: "numeric",
  }).format(at));
}

/** Assign a sequential number to an already-paid order. */
export async function ensureOrderInvoiceNo(
  database: D1Database,
  orderId: number,
  issuedAt = new Date(),
): Promise<string | null> {
  const db = createDrizzleDb(database);
  const [record] = await db.select({
    invoiceNo: order.invoiceNo,
    paymentStatus: order.paymentStatus,
    paidAt: order.paidAt,
  }).from(order).where(eq(order.id, orderId)).limit(1);

  if (!record || record.paymentStatus !== "PAID") return null;
  if (record.invoiceNo) return record.invoiceNo;

  const year = invoiceYear(issuedAt);
  await database.batch([
    database.prepare(`
      INSERT INTO "invoiceSequence" ("id", "year", "nextValue")
      SELECT 1, ?, 2
      WHERE EXISTS (
        SELECT 1 FROM "order"
        WHERE "id" = ? AND "paymentStatus" = 'PAID' AND "invoiceNo" IS NULL
      )
      ON CONFLICT("id") DO UPDATE SET
        "year" = excluded."year",
        "nextValue" = CASE
          WHEN "invoiceSequence"."year" = excluded."year"
            THEN "invoiceSequence"."nextValue" + 1
          ELSE 2
        END
    `).bind(year, orderId),
    database.prepare(`
      UPDATE "order"
      SET "invoiceNo" = (
        SELECT 'INV-' || "year" || '-' || printf('%06d', "nextValue" - 1)
        FROM "invoiceSequence" WHERE "id" = 1
      ), "updatedAt" = ?
      WHERE "id" = ? AND "paymentStatus" = 'PAID' AND "invoiceNo" IS NULL
    `).bind(issuedAt.getTime(), orderId),
  ]);

  const [latest] = await db.select({ invoiceNo: order.invoiceNo })
    .from(order).where(eq(order.id, orderId)).limit(1);
  return latest?.invoiceNo ?? null;
}

/**
 * Persist a point-in-time invoice document snapshot.
 * It is idempotent per order; later edits to product/seller/order data do not
 * rewrite an already-issued invoice. Keep amounts in minor units.
 */
export async function ensureOrderInvoiceSnapshot(
  database: D1Database,
  orderId: number,
  issuedAt = new Date(),
): Promise<string | null> {
  const invoiceNo = await ensureOrderInvoiceNo(database, orderId, issuedAt);
  if (!invoiceNo) return null;
  const db = createDrizzleDb(database);
  const [existing] = await db.select({ invoiceNo: acctInvoice.invoiceNo })
    .from(acctInvoice).where(eq(acctInvoice.orderId, orderId)).limit(1);
  if (existing) return existing.invoiceNo;

  const [record] = await db.select({
    orderNo: order.orderNo,
    paymentStatus: order.paymentStatus,
    amount: order.amount,
    paymentFeeCents: order.paymentFeeCents,
    currency: order.currency,
    contactType: order.contactType,
    contactValue: order.contactValue,
    productName: order.productNameSnapshot,
    productSkuName: order.productSkuNameSnapshot,
    quantity: order.quantity,
    unitPrice: order.unitPrice,
    originalAmount: order.originalAmount,
    discountAmount: order.discountAmount,
    paymentProvider: order.paymentProvider,
    paymentChannel: order.paymentChannel,
    paymentMethodKind: order.paymentMethodKind,
    paymentReference: order.paymentReference,
    paidAt: order.paidAt,
    taxType: order.taxType,
    sstApplicable: order.sstApplicable,
    sstAmountMyrCents: order.sstAmountMyrCents,
    localTaxCollectedMyrCents: order.localTaxCollectedMyrCents,
    taxExemptReason: order.taxExemptReason,
  }).from(order).where(eq(order.id, orderId)).limit(1);
  if (!record || record.paymentStatus !== "PAID") return null;

  const [profile] = await db.select().from(acctReceiptProfile)
    .where(eq(acctReceiptProfile.id, 1)).limit(1);
  const date = record.paidAt ?? issuedAt;
  const paymentMethod = record.paymentMethodKind === "DIRECT_TRANSFER"
    ? "BANK_TRANSFER"
    : [record.paymentProvider, record.paymentChannel].filter(Boolean).join(":") || "GATEWAY";
  const subtotalMinor = record.originalAmount ?? record.unitPrice * record.quantity;
  const snapshot = {
    schemaVersion: 1,
    documentType: "INVOICE",
    invoiceNo,
    invoiceDate: date.toISOString(),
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
      lineTotalMinor: subtotalMinor,
    }],
    subtotalMinor,
    discountMinor: record.discountAmount ?? 0,
    paymentFeeMinor: record.paymentFeeCents ?? 0,
    totalMinor: record.amount,
    currency: record.currency || "MYR",
    tax: {
      taxType: record.taxType,
      sstApplicable: Boolean(record.sstApplicable),
      sstAmountMyrCents: record.sstAmountMyrCents,
      localTaxCollectedMyrCents: record.localTaxCollectedMyrCents,
      exemptionReason: record.taxExemptReason ?? null,
    },
    payment: {
      status: "PAID",
      method: paymentMethod,
      provider: record.paymentProvider,
      channel: record.paymentChannel,
      reference: record.paymentReference ?? null,
      paidAt: date.toISOString(),
    },
  };

  await db.insert(acctInvoice).values({
    invoiceId: crypto.randomUUID(),
    invoiceNo,
    orderId,
    issuedAt: date,
    amountMinor: record.amount,
    currency: record.currency || "MYR",
    status: "ISSUED",
    snapshotJson: JSON.stringify(snapshot),
    createdAt: issuedAt,
  }).onConflictDoNothing();
  const [saved] = await db.select({ invoiceNo: acctInvoice.invoiceNo })
    .from(acctInvoice).where(eq(acctInvoice.orderId, orderId)).limit(1);
  return saved?.invoiceNo ?? null;
}
