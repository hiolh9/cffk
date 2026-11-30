import { and, eq, sql } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { acctGeneralLedger, acctPersonalPurchase, acctSale } from "@/database/drizzle/schema-settlement";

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
  // A Taobao purchase may be recorded through Cogs_Personal_Advance rather
  // than the order's cogsMyr field. Do not flag it as missing if the GL memo
  // explicitly references this sale's order ID.
  const personalCogs = await db
    .select({ description: acctGeneralLedger.description })
    .from(acctGeneralLedger)
    .where(
      and(
        eq(acctGeneralLedger.type, "Cogs_Personal_Advance"),
        sql`${acctGeneralLedger.entryDate} >= ${from}`,
        sql`${acctGeneralLedger.entryDate} < ${to}`,
      ),
    );
  const sourceOrderPks = rows
    .map((row) => row.sourceOrderPk)
    .filter((value): value is number => value != null);
  const structuredPurchases = sourceOrderPks.length
    ? await db.select({ sourceOrderPk: acctPersonalPurchase.sourceOrderPk })
        .from(acctPersonalPurchase)
        .where(sql`${acctPersonalPurchase.sourceOrderPk} IN (${sql.join(sourceOrderPks.map((id) => sql`${id}`), sql`, `)})`)
    : [];
  const coveredOrderIds = new Set<string>();
  const structuredOrderPks = new Set(structuredPurchases.map((item) => item.sourceOrderPk));
  for (const row of rows) {
    if (
      personalCogs.some((entry) => entry.description.includes(row.orderId)) ||
      (row.sourceOrderPk != null && structuredOrderPks.has(row.sourceOrderPk))
    ) {
      coveredOrderIds.add(row.orderId);
    }
  }
  return rows.filter((row) => !coveredOrderIds.has(row.orderId));
}
