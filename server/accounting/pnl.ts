import { and, eq, gte, lt, sql } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import {
  acctGeneralLedger,
  acctJournalEntry,
  acctJournalLine,
  acctPersonalPurchase,
  acctPnLSnapshot,
  acctSale,
  acctSettlement,
} from "@/database/drizzle/schema-settlement";
import { round2 } from "./fx";

/**
 * General Ledger entry types.
 *
 * Expense_Personal_Advance — 老板个人垫付公司费用/材料（如个人 TNG 付淘宝包装）：
 *   · 进 P&L 费用（当 isTaxDeductible=true）
 *   · 同时增加 Owner Advance 负债
 *
 * Cogs_Personal_Advance — 个人垫付的进货/COGS：
 *   · 进 P&L 的 COGS（不进 Operating Expense）
 *   · 同时增加 Owner Advance 负债
 *
 * Prepayment — 公司资金充供应商预存（资产，不进 P&L）
 *
 * Prepayment_Personal_Advance — 个人资金充供应商预存：
 *   · 预存资产 ↑ + Owner Advance 负债 ↑
 *   · 永远不进 P&L（与费用垫付区分）
 *
 * Prepayment_Refund — 供应商退款回到预存钱包（资产 ↑，不进 P&L）
 *
 * Reimburse_Owner — 公司账户还款给老板：
 *   · 清偿 Owner Advance 负债
 *   · 永远不进 P&L
 */
export type GlType =
  | "Owner_Drawing"
  | "Capital_Injection"
  | "Expense"
  | "Other_Income"
  | "Prepayment"
  | "Asset_Transfer"
  | "Expense_Personal_Advance"
  | "Cogs_Personal_Advance"
  | "Reimburse_Owner"
  | "Prepayment_Personal_Advance"
  | "Prepayment_Refund";

export const GL_TYPES: readonly GlType[] = [
  "Owner_Drawing",
  "Capital_Injection",
  "Expense",
  "Other_Income",
  "Prepayment",
  "Asset_Transfer",
  "Expense_Personal_Advance",
  "Cogs_Personal_Advance",
  "Reimburse_Owner",
  "Prepayment_Personal_Advance",
  "Prepayment_Refund",
] as const;

function monthBoundsKL(yearMonth: string): { from: Date; to: Date } {
  const [y, m] = yearMonth.split("-").map(Number);
  if (!y || !m || m < 1 || m > 12) throw new Error("YEAR_MONTH_INVALID");
  const from = new Date(Date.UTC(y, m - 1, 1, 0, 0, 0));
  const to = new Date(Date.UTC(y, m, 1, 0, 0, 0));
  return { from, to };
}

export type MonthlyPnL = {
  yearMonth: string;
  salesRevenueMyr: number;
  cogsMyr: number;
  grossProfitMyr: number;
  gatewayFeesMyr: number;
  operatingExpensesMyr: number;
  /**
   * Tax-deductible GL Expense impact magnitude for display (always >= 0).
   * Underlying SUM(amountMyr) is signed (outflows negative).
   * Includes Expense + Expense_Personal_Advance when isTaxDeductible.
   */
  glExpensesMyr: number;
  /** Operating expenses classified by tax deductibility; non-deductible amounts are tax add-backs. */
  taxDeductibleExpensesMyr: number;
  taxAddBackExpensesMyr: number;
  taxAddBackCogsMyr: number;
  /** Signed SUM of Type=Other_Income amountMyr (inflows positive). */
  otherIncomeMyr: number;
  realisedFxGainLossMyr: number;
  netProfitMyr: number;
  excluded: {
    ownerDrawingsMyr: number;
    prepaymentsMyr: number;
    capitalInjectionMyr: number;
    assetTransferMyr: number;
    /**
     * Net Owner Advance change this month (positive = company still owes owner more).
     * + from Expense_Personal_Advance / Cogs_Personal_Advance / Prepayment_Personal_Advance
     * − from Reimburse_Owner
     */
    ownerAdvanceMyr: number;
    /** Supplier wallet refunds credited this month (not P&L). */
    prepaymentRefundsMyr: number;
  };
  /** COGS from personal advance (included in cogsMyr). */
  cogsPersonalAdvanceMyr: number;
};

/**
 * Monthly P&L (LHDN-oriented):
 * Revenue / COGS from Success acctSale in month
 *   + Cogs_Personal_Advance (personal-paid inventory/materials)
 * GL Expense (tax-deductible): Expense + Expense_Personal_Advance when isTaxDeductible
 * Other_Income: SUM(amountMyr) signed
 * Gateway fees from settlements
 * Reimburse_Owner / Owner_Drawing / Prepayment* / Capital / Asset_Transfer never enter P&L
 */
export async function computeMonthlyPnL(database: D1Database, yearMonth: string): Promise<MonthlyPnL> {
  const db = createDrizzleDb(database);
  const { from, to } = monthBoundsKL(yearMonth);

  const sales = await db
    .select({
      // Partial refunds remain revenue net of the refunded amount; a void has no sales revenue.
      revenue: sql<number>`coalesce(sum(case when ${acctSale.status} = 'Voided' then 0 else max(0, ${acctSale.revenueMyr} - coalesce(${acctSale.refundMyr}, 0)) end), 0)`,
      // Fulfillment COGS remains an expense even when the customer is refunded.
      cogs: sql<number>`coalesce(sum(${acctSale.cogsMyr}), 0)`,
    })
    .from(acctSale)
    .where(
      and(
        gte(acctSale.transactionDate, from),
        lt(acctSale.transactionDate, to),
      ),
    );

  let salesRevenueMyr = round2(Number(sales[0]?.revenue ?? 0));
  let cogsFromSalesMyr = round2(Number(sales[0]?.cogs ?? 0));

  const settlements = await db
    .select({
      fees: sql<number>`coalesce(sum(${acctSettlement.gatewayFeeMyr}), 0)`,
      fx: sql<number>`coalesce(sum(${acctSettlement.realisedFxGainLoss}), 0)`,
    })
    .from(acctSettlement)
    .where(and(gte(acctSettlement.settlementDate, from), lt(acctSettlement.settlementDate, to)));

  const gatewayFeesMyr = round2(Number(settlements[0]?.fees ?? 0));
  const realisedFxGainLossMyr = round2(Number(settlements[0]?.fx ?? 0));

  const glRows = await db
    .select()
    .from(acctGeneralLedger)
    .where(and(gte(acctGeneralLedger.entryDate, from), lt(acctGeneralLedger.entryDate, to)));

  let glExpenseSumSigned = 0;
  let taxDeductibleExpenseSumSigned = 0;
  let taxAddBackExpenseSumSigned = 0;
  let taxAddBackCogsMyr = 0;
  let otherIncomeSumSigned = 0;
  let ownerDrawingsMyr = 0;
  let prepaymentsMyr = 0;
  let capitalInjectionMyr = 0;
  let assetTransferMyr = 0;
  let ownerAdvanceMyr = 0;
  let cogsPersonalAdvanceMyr = 0;
  let prepaymentRefundsMyr = 0;

  for (const row of glRows) {
    const amt = Number(row.amountMyr);
    if (!Number.isFinite(amt)) continue;
    switch (row.type) {
      case "Expense":
        // Book P&L records the real expense regardless of tax deductibility.
        // Tax deductibility is a separate tax-adjustment attribute.
        glExpenseSumSigned += amt;
        if (row.isTaxDeductible) taxDeductibleExpenseSumSigned += amt;
        else taxAddBackExpenseSumSigned += amt;
        break;
      case "Expense_Personal_Advance":
        glExpenseSumSigned += amt;
        if (row.isTaxDeductible) taxDeductibleExpenseSumSigned += amt;
        else taxAddBackExpenseSumSigned += amt;
        ownerAdvanceMyr += Math.abs(amt);
        break;
      case "Cogs_Personal_Advance":
        cogsPersonalAdvanceMyr += Math.abs(amt);
        if (!row.isTaxDeductible) taxAddBackCogsMyr += Math.abs(amt);
        ownerAdvanceMyr += Math.abs(amt);
        break;
      case "Reimburse_Owner":
        ownerAdvanceMyr -= Math.abs(amt);
        break;
      case "Other_Income":
        otherIncomeSumSigned += amt;
        break;
      case "Owner_Drawing":
        ownerDrawingsMyr += Math.abs(amt);
        break;
      case "Prepayment":
        // Company-funded prepaid asset — never P&L
        prepaymentsMyr += Math.abs(amt);
        break;
      case "Prepayment_Personal_Advance":
        // Owner-funded prepaid: asset + liability — never P&L
        prepaymentsMyr += Math.abs(amt);
        ownerAdvanceMyr += Math.abs(amt);
        break;
      case "Prepayment_Refund":
        // Supplier credits wallet — asset up, never P&L
        prepaymentRefundsMyr += Math.abs(amt);
        break;
      case "Capital_Injection":
        capitalInjectionMyr += Math.abs(amt);
        break;
      case "Asset_Transfer":
        assetTransferMyr += Math.abs(amt);
        break;
      default:
        break;
    }
  }

  // Owner current-account balance is cumulative up to this month-end,
  // not merely the movement posted during the selected month.
  const ownerRowsToDate = await db
    .select({ type: acctGeneralLedger.type, amountMyr: acctGeneralLedger.amountMyr })
    .from(acctGeneralLedger)
    .where(lt(acctGeneralLedger.entryDate, to));
  ownerAdvanceMyr = ownerRowsToDate.reduce((balance, row) => {
    const amount = Math.abs(Number(row.amountMyr) || 0);
    if (
      row.type === "Expense_Personal_Advance" ||
      row.type === "Cogs_Personal_Advance" ||
      row.type === "Prepayment_Personal_Advance"
    ) return balance + amount;
    if (row.type === "Reimburse_Owner") return balance - amount;
    return balance;
  }, 0);

  // New structured personal purchases and reimbursements use the journal
  // subledger instead of legacy free-text GL entries. Add their running balance.
  const ownerJournalRows = await db
    .select({
      debitMyr: acctJournalLine.debitMyr,
      creditMyr: acctJournalLine.creditMyr,
    })
    .from(acctJournalLine)
    .innerJoin(acctJournalEntry, eq(acctJournalEntry.entryId, acctJournalLine.entryId))
    .where(and(
      eq(acctJournalLine.accountId, "SYS-OWNER-CURRENT"),
      lt(acctJournalEntry.entryDate, to),
    ));
  ownerAdvanceMyr += ownerJournalRows.reduce(
    (balance, row) => balance + Number(row.creditMyr || 0) - Number(row.debitMyr || 0),
    0,
  );

  const structuredPurchaseCosts = await db
    .select({
      ownerPaidCogs: sql<number>`coalesce(sum(case when ${acctPersonalPurchase.paidBy} = 'OWNER' then ${acctPersonalPurchase.amountMyr} else 0 end), 0)`,
      nonDeductibleCogs: sql<number>`coalesce(sum(case when ${acctPersonalPurchase.isTaxDeductible} = 0 then ${acctPersonalPurchase.amountMyr} else 0 end), 0)`,
    })
    .from(acctPersonalPurchase)
    .innerJoin(acctSale, eq(acctSale.sourceOrderPk, acctPersonalPurchase.sourceOrderPk))
    .where(and(
      gte(acctSale.transactionDate, from),
      lt(acctSale.transactionDate, to),
    ));
  cogsPersonalAdvanceMyr += Number(structuredPurchaseCosts[0]?.ownerPaidCogs ?? 0);
  taxAddBackCogsMyr += Number(structuredPurchaseCosts[0]?.nonDeductibleCogs ?? 0);
  taxAddBackCogsMyr = round2(taxAddBackCogsMyr);

  cogsPersonalAdvanceMyr = round2(cogsPersonalAdvanceMyr);
  const cogsMyr = round2(cogsFromSalesMyr + cogsPersonalAdvanceMyr);
  const grossProfitMyr = round2(salesRevenueMyr - cogsMyr);

  glExpenseSumSigned = round2(glExpenseSumSigned);
  taxDeductibleExpenseSumSigned = round2(taxDeductibleExpenseSumSigned);
  taxAddBackExpenseSumSigned = round2(taxAddBackExpenseSumSigned);
  otherIncomeSumSigned = round2(otherIncomeSumSigned);
  const glExpensesMyr = round2(Math.abs(glExpenseSumSigned));
  const taxDeductibleExpensesMyr = round2(Math.abs(taxDeductibleExpenseSumSigned));
  const taxAddBackExpensesMyr = round2(Math.abs(taxAddBackExpenseSumSigned));
  const otherIncomeMyr = otherIncomeSumSigned;
  const operatingExpensesMyr = round2(glExpensesMyr + gatewayFeesMyr);

  const netProfitMyr = round2(
    grossProfitMyr + glExpenseSumSigned + otherIncomeSumSigned - gatewayFeesMyr + realisedFxGainLossMyr,
  );

  return {
    yearMonth,
    salesRevenueMyr,
    cogsMyr,
    grossProfitMyr,
    gatewayFeesMyr,
    operatingExpensesMyr,
    glExpensesMyr,
    taxDeductibleExpensesMyr,
    taxAddBackExpensesMyr,
    taxAddBackCogsMyr,
    otherIncomeMyr,
    realisedFxGainLossMyr,
    netProfitMyr,
    cogsPersonalAdvanceMyr,
    excluded: {
      ownerDrawingsMyr: round2(ownerDrawingsMyr),
      prepaymentsMyr: round2(prepaymentsMyr),
      capitalInjectionMyr: round2(capitalInjectionMyr),
      assetTransferMyr: round2(assetTransferMyr),
      ownerAdvanceMyr: round2(ownerAdvanceMyr),
      prepaymentRefundsMyr: round2(prepaymentRefundsMyr),
    },
  };
}

export async function savePnLSnapshot(database: D1Database, pnl: MonthlyPnL) {
  const db = createDrizzleDb(database);
  const now = new Date();
  await db
    .insert(acctPnLSnapshot)
    .values({
      yearMonth: pnl.yearMonth,
      salesRevenueMyr: pnl.salesRevenueMyr,
      cogsMyr: pnl.cogsMyr,
      grossProfitMyr: pnl.grossProfitMyr,
      gatewayFeesMyr: pnl.gatewayFeesMyr,
      operatingExpensesMyr: pnl.operatingExpensesMyr,
      realisedFxGainLossMyr: pnl.realisedFxGainLossMyr,
      netProfitMyr: pnl.netProfitMyr,
      detailJson: JSON.stringify(pnl),
      generatedAt: now,
    })
    .onConflictDoUpdate({
      target: acctPnLSnapshot.yearMonth,
      set: {
        salesRevenueMyr: pnl.salesRevenueMyr,
        cogsMyr: pnl.cogsMyr,
        grossProfitMyr: pnl.grossProfitMyr,
        gatewayFeesMyr: pnl.gatewayFeesMyr,
        operatingExpensesMyr: pnl.operatingExpensesMyr,
        realisedFxGainLossMyr: pnl.realisedFxGainLossMyr,
        netProfitMyr: pnl.netProfitMyr,
        detailJson: JSON.stringify(pnl),
        generatedAt: now,
      },
    });
  return pnl;
}

export function pnlToCsv(pnl: MonthlyPnL): string {
  const lines = [
    "P&L Item,Amount_MYR,Source",
    `Sales Revenue,${pnl.salesRevenueMyr},acctSale Success Revenue_MYR`,
    `Less: Cost of Goods Sold,${-pnl.cogsMyr},acctSale COGS + Cogs_Personal_Advance`,
    `  of which Personal-Advance COGS,${-pnl.cogsPersonalAdvanceMyr},acctGeneralLedger Cogs_Personal_Advance`,
    `Gross Profit,${pnl.grossProfitMyr},Revenue - COGS`,
    `Less: Gateway Fees,${-pnl.gatewayFeesMyr},acctSettlement Gateway_Fee_MYR`,
    `Less: Operating Expenses (GL),${-pnl.glExpensesMyr},All recorded operating expenses`,
    `  Tax-deductible Expenses,${-pnl.taxDeductibleExpensesMyr},LHDN tax computation support`,
    `  Non-deductible Expense Add-backs,${pnl.taxAddBackExpensesMyr},Add back for tax computation; not removed from book P&L`,
    `  Non-deductible COGS Add-backs,${pnl.taxAddBackCogsMyr},Add back for tax computation; still remains in book COGS`,
    `Add: Other Income (GL),${pnl.otherIncomeMyr},acctGeneralLedger Other_Income`,
    `Add/Less: Realised FX Gain/Loss,${pnl.realisedFxGainLossMyr},acctSettlement Realised_FX`,
    `Net Profit,${pnl.netProfitMyr},Gross - Expenses + Other Income + FX`,
    "",
    "Excluded from P&L,Amount_MYR,Note",
    `Owner Drawings,${-pnl.excluded.ownerDrawingsMyr},Not deductible`,
    `Prepayments (company + personal),${-pnl.excluded.prepaymentsMyr},Asset not expense`,
    `Prepayment Refunds,${pnl.excluded.prepaymentRefundsMyr},Supplier wallet credit`,
    `Capital Injection,${pnl.excluded.capitalInjectionMyr},Equity`,
    `Asset Transfer,${pnl.excluded.assetTransferMyr},Balance sheet only`,
    `Owner Advance (net change),${pnl.excluded.ownerAdvanceMyr},Liability; Reimburse_Owner never hits P&L`,
  ];
  return lines.join("\n");
}

export async function createGlEntry(
  database: D1Database,
  input: {
    entryId?: string;
    entryDateMs: number;
    type: GlType;
    description: string;
    amountMyr: number;
    isTaxDeductible?: boolean;
    actorUserId?: string | null;
  },
) {
  const db = createDrizzleDb(database);
  const type = input.type;
  if (!GL_TYPES.includes(type)) throw new Error("GL_TYPE_INVALID");
  const desc = input.description.trim();
  if (!desc) throw new Error("GL_DESCRIPTION_REQUIRED");
  if (!Number.isFinite(input.amountMyr) || input.amountMyr === 0) throw new Error("GL_AMOUNT_INVALID");
  // The GL UI uses signed cash movements: expenses/payments are negative;
  // income, capital injections and supplier wallet refunds are positive.
  const positiveOnly: GlType[] = ["Other_Income", "Capital_Injection", "Prepayment_Refund"];
  const negativeOnly: GlType[] = [
    "Owner_Drawing", "Expense", "Prepayment", "Expense_Personal_Advance",
    "Cogs_Personal_Advance", "Reimburse_Owner", "Prepayment_Personal_Advance",
  ];
  if (positiveOnly.includes(type) && input.amountMyr < 0) throw new Error("GL_AMOUNT_SIGN_INVALID");
  if (negativeOnly.includes(type) && input.amountMyr > 0) throw new Error("GL_AMOUNT_SIGN_INVALID");

  let deductible = Boolean(input.isTaxDeductible);
  if (input.isTaxDeductible === undefined) {
    deductible =
      type === "Expense" ||
      type === "Expense_Personal_Advance" ||
      type === "Cogs_Personal_Advance";
  }
  // Force non-deductible for pure balance-sheet / equity movements
  if (
    type === "Owner_Drawing" ||
    type === "Prepayment" ||
    type === "Prepayment_Personal_Advance" ||
    type === "Prepayment_Refund" ||
    type === "Other_Income" ||
    type === "Capital_Injection" ||
    type === "Asset_Transfer" ||
    type === "Reimburse_Owner"
  ) {
    deductible = false;
  }

  const d = new Date(input.entryDateMs);
  const entryId =
    input.entryId?.trim() ||
    `GL-${d.toISOString().slice(0, 7).replace("-", "")}-${String(Date.now()).slice(-4)}`;

  const now = new Date();
  await db.insert(acctGeneralLedger).values({
    entryId,
    entryDate: d,
    type,
    description: desc,
    amountMyr: round2(input.amountMyr),
    isTaxDeductible: deductible,
    createdAt: now,
    createdBy: input.actorUserId ?? null,
    updatedAt: now,
  });
  return { entryId, type, amountMyr: round2(input.amountMyr), isTaxDeductible: deductible };
}

export type AnnualPnL = {
  year: number;
  months: MonthlyPnL[];
  salesRevenueMyr: number;
  cogsMyr: number;
  grossProfitMyr: number;
  gatewayFeesMyr: number;
  operatingExpensesMyr: number;
  glExpensesMyr: number;
  taxDeductibleExpensesMyr: number;
  taxAddBackExpensesMyr: number;
  taxAddBackCogsMyr: number;
  otherIncomeMyr: number;
  realisedFxGainLossMyr: number;
  netProfitMyr: number;
  excluded: {
    ownerDrawingsMyr: number;
    prepaymentsMyr: number;
    capitalInjectionMyr: number;
    assetTransferMyr: number;
    ownerAdvanceMyr: number;
    prepaymentRefundsMyr: number;
  };
};

/** Sum of 12 monthly P&Ls for calendar year (YYYY). */
export async function computeAnnualPnL(database: D1Database, year: number): Promise<AnnualPnL> {
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new Error("YEAR_INVALID");
  const months: MonthlyPnL[] = [];
  for (let m = 1; m <= 12; m++) {
    const yearMonth = `${year}-${String(m).padStart(2, "0")}`;
    months.push(await computeMonthlyPnL(database, yearMonth));
  }
  const sum = (pick: (p: MonthlyPnL) => number) => round2(months.reduce((a, p) => a + pick(p), 0));
  return {
    year,
    months,
    salesRevenueMyr: sum((p) => p.salesRevenueMyr),
    cogsMyr: sum((p) => p.cogsMyr),
    grossProfitMyr: sum((p) => p.grossProfitMyr),
    gatewayFeesMyr: sum((p) => p.gatewayFeesMyr),
    operatingExpensesMyr: sum((p) => p.operatingExpensesMyr),
    glExpensesMyr: sum((p) => p.glExpensesMyr),
    taxDeductibleExpensesMyr: sum((p) => p.taxDeductibleExpensesMyr),
    taxAddBackExpensesMyr: sum((p) => p.taxAddBackExpensesMyr),
    taxAddBackCogsMyr: sum((p) => p.taxAddBackCogsMyr),
    otherIncomeMyr: sum((p) => p.otherIncomeMyr),
    realisedFxGainLossMyr: sum((p) => p.realisedFxGainLossMyr),
    netProfitMyr: sum((p) => p.netProfitMyr),
    excluded: {
      ownerDrawingsMyr: sum((p) => p.excluded.ownerDrawingsMyr),
      prepaymentsMyr: sum((p) => p.excluded.prepaymentsMyr),
      capitalInjectionMyr: sum((p) => p.excluded.capitalInjectionMyr),
      assetTransferMyr: sum((p) => p.excluded.assetTransferMyr),
      ownerAdvanceMyr: months.length ? months[months.length - 1].excluded.ownerAdvanceMyr : 0,
      prepaymentRefundsMyr: sum((p) => p.excluded.prepaymentRefundsMyr),
    },
  };
}

export function annualPnlToCsv(pnl: AnnualPnL): string {
  const lines = [
    `Annual P&L,${pnl.year}`,
    `Sales Revenue,${pnl.salesRevenueMyr}`,
    `COGS,${pnl.cogsMyr}`,
    `Gross Profit,${pnl.grossProfitMyr}`,
    `Gateway Fees,${pnl.gatewayFeesMyr}`,
    `Operating Expenses (GL),${pnl.glExpensesMyr}`,
    `Tax-deductible Expenses,${pnl.taxDeductibleExpensesMyr}`,
    `Non-deductible Expense Add-backs,${pnl.taxAddBackExpensesMyr}`,
    `Non-deductible COGS Add-backs,${pnl.taxAddBackCogsMyr}`,
    `Other Income,${pnl.otherIncomeMyr}`,
    `Realised FX Gain/Loss,${pnl.realisedFxGainLossMyr}`,
    `Net Profit,${pnl.netProfitMyr}`,
    "",
    "Month,Revenue,COGS,Gross,GatewayFees,OpEx,OtherIncome,FX,Net",
    ...pnl.months.map(
      (m) =>
        `${m.yearMonth},${m.salesRevenueMyr},${m.cogsMyr},${m.grossProfitMyr},${m.gatewayFeesMyr},${m.glExpensesMyr},${m.otherIncomeMyr},${m.realisedFxGainLossMyr},${m.netProfitMyr}`,
    ),
  ];
  return lines.join("\n");
}
