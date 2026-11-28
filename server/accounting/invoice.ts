import { and, eq, isNull } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { order } from "@/database/drizzle/schema";

/** Fixed width for the sequential part: INV-2026-000001 … INV-2026-999999 */
const INVOICE_SEQ_DIGITS = 6;
const INVOICE_TIME_ZONE = "Asia/Kuala_Lumpur";

function formatInvoiceNo(year: number, seq: number) {
  return `INV-${year}-${String(seq).padStart(INVOICE_SEQ_DIGITS, "0")}`;
}

function invoiceYear(at: Date) {
  return Number(new Intl.DateTimeFormat("en", {
    timeZone: INVOICE_TIME_ZONE,
    year: "numeric",
  }).format(at));
}

/**
 * Allocate a sequential invoice number atomically.
 *
 * D1 serializes the SQLite UPSERT, so concurrent paid-order callbacks cannot
 * receive the same sequence number. The invoice year follows Malaysia time.
 */
export async function allocateInvoiceNo(database: D1Database, at = new Date()): Promise<string> {
  const year = invoiceYear(at);
  const row = await database
    .prepare(`
      INSERT INTO `invoiceSequence` (`id`, `year`, `nextValue`)
      VALUES (1, ?, 2)
      ON CONFLICT(`id`) DO UPDATE SET
        `year` = excluded.`year`,
        `nextValue` = CASE
          WHEN `invoiceSequence`.`year` = excluded.`year`
            THEN CASE
              WHEN `invoiceSequence`.`nextValue` <= 1 THEN 2
              ELSE `invoiceSequence`.`nextValue` + 1
            END
          ELSE 2
        END
      RETURNING `year`, `nextValue` - 1 AS `sequence`
    `)
    .bind(year)
    .first<{ year: number; sequence: number }>();

  if (!row || !Number.isInteger(row.sequence) || row.sequence < 1) {
    throw new Error("INVOICE_SEQUENCE_ALLOCATION_FAILED");
  }
  return formatInvoiceNo(row.year, row.sequence);
}

/**
 * Ensure an invoice number exists for a paid order.
 *
 * The conditional update makes this safe to call from payment callbacks and
 * email retries. A racing caller may consume an unused sequence number, but
 * it always returns the one actually stored on the order.
 */
export async function ensureOrderInvoiceNo(database: D1Database, orderId: number): Promise<string | null> {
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

  const allocated = await allocateInvoiceNo(database);
  await db
    .update(order)
    .set({ invoiceNo: allocated, updatedAt: new Date() })
    .where(and(
      eq(order.id, orderId),
      eq(order.paymentStatus, "PAID"),
      isNull(order.invoiceNo),
    ));

  const [latest] = await db
    .select({ invoiceNo: order.invoiceNo })
    .from(order)
    .where(eq(order.id, orderId))
    .limit(1);
  return latest?.invoiceNo ?? null;
}
