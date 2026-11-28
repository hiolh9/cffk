import { eq } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { order } from "@/database/drizzle/schema";

/** Fixed width for the sequential part: INV-2026-000001 … INV-2026-999999 */
const INVOICE_SEQ_DIGITS = 6;
const INVOICE_TIME_ZONE = "Asia/Kuala_Lumpur";

function invoiceYear(at: Date) {
  return Number(new Intl.DateTimeFormat("en", {
    timeZone: INVOICE_TIME_ZONE,
    year: "numeric",
  }).format(at));
}

/**
 * Assign an invoice number to a paid order without leaving a sequence gap.
 *
 * Sequence advancement and order update run in one D1 batch transaction.
 * The sequence row is keyed by year, so late callbacks for a prior year do
 * not reset or reuse another year's sequence.
 */
export async function ensureOrderInvoiceNo(database: D1Database, orderId: number): Promise<string | null> {
  const db = createDrizzleDb(database);
  const [record] = await db
    .select({
      invoiceNo: order.invoiceNo,
      paymentStatus: order.paymentStatus,
      paidAt: order.paidAt,
    })
    .from(order)
    .where(eq(order.id, orderId))
    .limit(1);

  if (!record || record.paymentStatus !== "PAID") return null;
  if (record.invoiceNo) return record.invoiceNo;

  const year = invoiceYear(record.paidAt ?? new Date());
  const updatedAt = Date.now();

  await database.batch([
    database.prepare(`
      INSERT INTO "invoiceSequence" ("id", "year", "nextValue")
      SELECT ?, ?, 2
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
    `).bind(year, year, orderId),
    database.prepare(`
      UPDATE "order"
      SET "invoiceNo" = (
        SELECT 'INV-' || "year" || '-' || printf('%06d', "nextValue" - 1)
        FROM "invoiceSequence"
        WHERE "id" = ?
      ),
      "updatedAt" = ?
      WHERE "id" = ? AND "paymentStatus" = 'PAID' AND "invoiceNo" IS NULL
    `).bind(year, updatedAt, orderId),
  ]);

  const [latest] = await db
    .select({ invoiceNo: order.invoiceNo })
    .from(order)
    .where(eq(order.id, orderId))
    .limit(1);
  return latest?.invoiceNo ?? null;
}
