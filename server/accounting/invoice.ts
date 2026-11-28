import { eq } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { order } from "@/database/drizzle/schema";

const INVOICE_SEQ_DIGITS = 6;
const INVOICE_TIME_ZONE = "Asia/Kuala_Lumpur";

function invoiceYear(at: Date) {
  return Number(new Intl.DateTimeFormat("en", {
    timeZone: INVOICE_TIME_ZONE,
    year: "numeric",
  }).format(at));
}

/**
 * Assign a number to an already-paid order.
 *
 * Incrementing the sequence and attaching the number to the order happen in
 * the same D1 batch transaction. Concurrent retries for the same order will
 * only advance the sequence once, and a failed order update rolls back the
 * sequence increment.
 */
export async function ensureOrderInvoiceNo(
  database: D1Database,
  orderId: number,
  issuedAt = new Date(),
): Promise<string | null> {
  const db = createDrizzleDb(database);
  const [record] = await db
    .select({
      invoiceNo: order.invoiceNo,
      paymentStatus: order.paymentStatus,
    })
    .from(order)
    .where(eq(order.id, orderId))
    .limit(1);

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
        FROM "invoiceSequence"
        WHERE "id" = 1
      ),
      "updatedAt" = ?
      WHERE "id" = ? AND "paymentStatus" = 'PAID' AND "invoiceNo" IS NULL
    `).bind(issuedAt.getTime(), orderId),
  ]);

  const [latest] = await db
    .select({ invoiceNo: order.invoiceNo })
    .from(order)
    .where(eq(order.id, orderId))
    .limit(1);
  return latest?.invoiceNo ?? null;
}
