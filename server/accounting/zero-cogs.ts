import { and, eq, sql } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { acctGeneralLedger, acctSale } from "@/database/drizzle/schema-settlement";

/** Month-end: Success sales with zero COGS (possible missing cost entry). */
export async function listZeroCogsSuccessSales(database: D1Database, yearMonth: string) {
  const m = /^(\d{4})-(\d{2})$/.exec(yearMonth.trim());
  if (!m) throw new Error("YEAR_MONTH_INVALID");
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const from = new Date(Date.UTC(y, mo - 1, 1));
  const to = new Date(Date.UTC(y, mo, 1));
  const db = createDrizzleDb(database);
  const rows = await db
    .select({
      orderId: acctSale.orderId,
      sourceOrderPk: acctSale.sourceOrderPk,
      transactionDate: acctSale.transactionDate,
      productDesc: acctSale.productDesc,
      revenueMyr: acctSale.revenueMyr,
      cogsMyr: acctSale.cogsMyr,
      originalCurrency: acctSale.originalCurrency,
      originalAmount: acctSale.originalAmount,
    })
    .from(acctSale)
    .where(
      and(
        eq(acctSale.status, "Success"),
        sql`${acctSale.transactionDate} >= ${from}`,
        sql`${acctSale.transactionDate} < ${to}`,
        sql`(${acctSale.cogsMyr} IS NULL OR ${acctSale.cogsMyr} = 0)`,
      ),
    )
    .orderBy(acctSale.transactionDate);
  if (!rows.length) return rows;
  const ownerCogsRows = await db.select({
    relatedOrderPk: acctGeneralLedger.relatedOrderPk,
    description: acctGeneralLedger.description,
  }).from(acctGeneralLedger).where(eq(acctGeneralLedger.type, "Cogs_Personal_Advance"));
  const coveredOrderPks = new Set(ownerCogsRows.map((r) => r.relatedOrderPk).filter((id): id is number => id != null));
  const legacyDescriptions = ownerCogsRows.map((r) => (r.description || "").toLowerCase());
  // Older manual GL entries had no structured order link. Use the documented
  // order/invoice reference in their description as a backwards-compatible check.
  return rows.filter((row) => {
    if (row.sourceOrderPk != null && coveredOrderPks.has(row.sourceOrderPk)) return false;
    const orderKey = row.orderId.toLowerCase();
    return !legacyDescriptions.some((description) => description.includes(orderKey));
  });
}
