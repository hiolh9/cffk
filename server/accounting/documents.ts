import { and, eq } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { order, siteSetting } from "@/database/drizzle/schema";
import { acctBusinessProfile, acctDocument, receiptSequence } from "@/database/drizzle/schema-accounting";
import { acctAccount } from "@/database/drizzle/schema-settlement";
import { ensureOrderInvoiceNo } from "./invoice";

const DOCUMENT_TIME_ZONE = "Asia/Kuala_Lumpur";

function documentYear(date: Date) {
  return Number(new Intl.DateTimeFormat("en", { timeZone: DOCUMENT_TIME_ZONE, year: "numeric" }).format(date));
}

export function formatReceiptNumber(year: number, sequence: number) {
  if (!Number.isInteger(year) || year < 2000 || !Number.isInteger(sequence) || sequence < 1) {
    throw new Error("RECEIPT_SEQUENCE_INVALID");
  }
  return `RCP-${year}-${String(sequence).padStart(6, "0")}`;
}

export async function ensureOrderReceiptNo(database: D1Database, orderId: number, issuedAt = new Date()) {
  const db = createDrizzleDb(database);
  const [record] = await db.select({
    receiptNo: order.receiptNo,
    paymentStatus: order.paymentStatus,
  }).from(order).where(eq(order.id, orderId)).limit(1);
  if (!record || record.paymentStatus !== "PAID") return null;
  if (record.receiptNo) return record.receiptNo;

  const year = documentYear(issuedAt);
  await database.batch([
    database.prepare(`
      INSERT INTO "receiptSequence" ("id", "year", "nextValue")
      SELECT 1, ?, 2
      WHERE EXISTS (
        SELECT 1 FROM "order"
        WHERE "id" = ? AND "paymentStatus" = 'PAID' AND "receiptNo" IS NULL
      )
      ON CONFLICT("id") DO UPDATE SET
        "year" = excluded."year",
        "nextValue" = CASE
          WHEN "receiptSequence"."year" = excluded."year"
            THEN "receiptSequence"."nextValue" + 1
          ELSE 2
        END
    `).bind(year, orderId),
    database.prepare(`
      UPDATE "order"
      SET "receiptNo" = (
        SELECT 'RCP-' || "year" || '-' || printf('%06d', "nextValue" - 1)
        FROM "receiptSequence" WHERE "id" = 1
      ),
      "receiptIssuedAt" = ?,
      "updatedAt" = ?
      WHERE "id" = ? AND "paymentStatus" = 'PAID' AND "receiptNo" IS NULL
    `).bind(issuedAt.getTime(), issuedAt.getTime(), orderId),
  ]);

  const [latest] = await db.select({ receiptNo: order.receiptNo })
    .from(order).where(eq(order.id, orderId)).limit(1);
  return latest?.receiptNo ?? null;
}

function moneyMinor(amount: number, currency: string) {
  const decimals = currency.toUpperCase() === "JPY" ? 0 : 2;
  const divisor = decimals === 0 ? 1 : 100;
  return new Intl.NumberFormat("en-MY", {
    style: "currency",
    currency: currency.toUpperCase(),
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(Number(amount || 0) / divisor);
}

function paymentMethodLabel(provider: string, channel: string | null, methodKind: string) {
  if (methodKind === "DIRECT_TRANSFER") return "Bank transfer";
  return [provider, channel].filter(Boolean).join(" / ") || "Online payment";
}

export async function ensureOrderDocuments(database: D1Database, orderId: number) {
  const db = createDrizzleDb(database);
  const [record] = await db.select().from(order).where(eq(order.id, orderId)).limit(1);
  if (!record || record.paymentStatus !== "PAID") return { invoiceNo: null, receiptNo: null, documents: [] };

  const issuedAt = record.paidAt ?? record.createdAt;
  const invoiceNo = record.invoiceNo || await ensureOrderInvoiceNo(database, orderId, issuedAt);
  const receiptNo = record.receiptNo || await ensureOrderReceiptNo(database, orderId, issuedAt);
  if (!invoiceNo || !receiptNo) throw new Error("ORDER_DOCUMENT_NUMBER_UNAVAILABLE");

  const [[profile], [site], [bank]] = await Promise.all([
    db.select().from(acctBusinessProfile).where(eq(acctBusinessProfile.id, 1)).limit(1),
    db.select({ siteName: siteSetting.siteName, siteUrl: siteSetting.siteUrl, supportContact: siteSetting.supportContact })
      .from(siteSetting).where(eq(siteSetting.id, 1)).limit(1),
    record.depositBankAccountId
      ? db.select({ accountName: acctAccount.accountName }).from(acctAccount).where(eq(acctAccount.accountId, record.depositBankAccountId)).limit(1)
      : Promise.resolve([]),
  ]);

  const currency = (record.currency || "MYR").toUpperCase();
  const issueDate = issuedAt.toISOString();
  const seller = {
    businessName: profile?.businessName?.trim() || site?.siteName || "Sparkpay Digital Services",
    registrationNumber: profile?.registrationNumber || "",
    tin: profile?.tin || "",
    sstRegistrationNumber: profile?.sstRegistrationNumber || "",
    address: profile?.businessAddress || "",
    email: profile?.businessEmail || site?.supportContact || "",
    phone: profile?.businessPhone || "",
    website: profile?.website || site?.siteUrl || "",
  };
  const buyer = {
    name: record.contactValue || "",
    email: record.contactType === "EMAIL" ? (record.contactValue || "") : "",
    contactType: record.contactType,
  };
  const subtotalMinor = Number(record.originalAmount ?? (record.unitPrice * record.quantity));
  const discountMinor = Number(record.discountAmount ?? Math.max(0, subtotalMinor - record.amount));
  const sstAmountMyrMinor = record.sstApplicable ? Number(record.sstAmountMyrCents || 0) : 0;
  const sstLabel = record.sstApplicable && sstAmountMyrMinor > 0
    ? `SST: ${moneyMinor(sstAmountMyrMinor, "MYR")}`
    : "No SST charged on this document";
  const item = {
    description: [record.productNameSnapshot, record.productSkuNameSnapshot].filter(Boolean).join(" / "),
    quantity: record.quantity,
    unitPriceMinor: record.unitPrice,
    lineTotalMinor: record.unitPrice * record.quantity,
  };
  const common = {
    seller,
    buyer,
    orderNo: record.orderNo,
    invoiceNo,
    receiptNo,
    issueDate,
    currency,
    items: [item],
    subtotalMinor,
    discountMinor,
    totalMinor: record.amount,
    sstApplicable: Boolean(record.sstApplicable),
    sstAmountMyrMinor,
    sstLabel,
    paymentMethod: paymentMethodLabel(record.paymentProvider, record.paymentChannel, record.paymentMethodKind),
    paymentReference: record.paymentReference || "",
    receivingBank: bank[0]?.accountName || "",
    buyerNote: record.buyerNote || "",
    footer: site?.supportContact ? `Support: ${site.supportContact}` : "",
    documentNote: "Commercial invoice / payment receipt. This document is not a MyInvois-validated e-Invoice.",
  };

  const invoiceContent = {
    ...common,
    documentType: "INVOICE",
    documentTitle: "INVOICE",
    documentNo: invoiceNo,
    dueStatus: "Paid",
    totalText: moneyMinor(record.amount, currency),
  };
  const receiptContent = {
    ...common,
    documentType: "RECEIPT",
    documentTitle: "OFFICIAL RECEIPT",
    documentNo: receiptNo,
    receivedAt: issueDate,
    amountReceivedMinor: record.amount,
    amountReceivedText: moneyMinor(record.amount, currency),
    totalText: moneyMinor(record.amount, currency),
  };

  const now = new Date();
  await db.insert(acctDocument).values([
    {
      documentId: `DOC-INV-${orderId}`,
      documentType: "INVOICE",
      documentNo: invoiceNo,
      sourceOrderPk: orderId,
      orderNo: record.orderNo,
      issuedAt,
      currency,
      totalAmountMinor: record.amount,
      paymentReference: record.paymentReference || null,
      contentJson: JSON.stringify(invoiceContent),
      status: "ISSUED",
      createdAt: now,
    },
    {
      documentId: `DOC-RCP-${orderId}`,
      documentType: "RECEIPT",
      documentNo: receiptNo,
      sourceOrderPk: orderId,
      orderNo: record.orderNo,
      issuedAt,
      currency,
      totalAmountMinor: record.amount,
      paymentReference: record.paymentReference || null,
      contentJson: JSON.stringify(receiptContent),
      status: "ISSUED",
      createdAt: now,
    },
  ]).onConflictDoNothing();

  const documents = await db.select().from(acctDocument)
    .where(and(eq(acctDocument.sourceOrderPk, orderId), eq(acctDocument.status, "ISSUED")));
  return { invoiceNo, receiptNo, documents };
}

export async function getOrderDocuments(database: D1Database, orderId: number) {
  const db = createDrizzleDb(database);
  return db.select().from(acctDocument)
    .where(eq(acctDocument.sourceOrderPk, orderId))
    .orderBy(acctDocument.issuedAt, acctDocument.documentType);
}
