import { and, eq, gte, lt, sql } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import {
  acctAdjustment,
  acctGeneralLedger,
  acctFinancialAccount,
  acctPnLSnapshot,
  acctSale,
  acctSettlement,
} from "@/database/drizzle/schema-settlement";
import { round2 } from "./fx";
import { malaysiaMonthBounds } from "./date";

/**
 * General Ledger entry types.
 *
 * Expense_Personal_Advance — 老板个人垫付公司费用/材料（如个人 TNG 付淘宝包装）：
 *   · 进账面 P&L 费用；isTaxDeductible 只用于税务分类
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
  return malaysiaMonthBounds(y, m);
}

export type MonthlyPnL = {
  yearMonth: string;
  grossSalesRevenueMyr: number;
  salesDiscountsMyr: number;
  salesReturnsMyr: number;
  salesRevenueMyr: number;
  cogsMyr: number;
  grossProfitMyr: number;
  gatewayFeesMyr: number;
  operatingExpensesMyr: number;
  /**
   * Total GL book expense impact magnitude for display (always >= 0).
   * Tax-deductible and non-deductible amounts are split below.
   */
  glExpensesMyr: number;
  /** Book expenses that are deductible / non-deductible for tax review. */
  taxDeductibleExpensesMyr: number;
  nonDeductibleExpensesMyr: number;
  /** Cumulative Owner Current Account balance through the end of this month. */
  ownerAdvanceBalanceMyr: number;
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
 * Monthly book P&L:
 * Gross sales from all paid acctSale rows by transaction date; refunds by adjustment date.
 * COGS from sales rows plus personal-advance costs not already linked to a sale row.
 * All operating expenses enter book P&L; tax deductibility is reported separately.
 * Other income and gateway fees are reported in their respective periods.
 * Reimburse_Owner / Owner_Drawing / Prepayment* / Capital / Asset_Transfer never enter P&L.
 */
export async function computeMonthlyPnL(database: D1Database, yearMonth: string): Promise<MonthlyPnL> {
  const db = createDrizzleDb(database);
  const { from, to } = monthBoundsKL(yearMonth);

  // Refund status must not erase the original sale from its transaction month.
  const sales = await db
    .select({ sourceOrderPk: acctSale.sourceOrderPk, revenue: acctSale.revenueMyr, discountMyr: acctSale.discountMyr, cogs: acctSale.cogsMyr })
    .from(acctSale)
    .where(and(gte(acctSale.transactionDate, from), lt(acctSale.transactionDate, to)));
  const adjustments = await db
    .select({ returns: acctAdjustment.revenueReversalMyr })
    .from(acctAdjustment)
    .where(and(gte(acctAdjustment.createdAt, from), lt(acctAdjustment.createdAt, to)));
  // Stored revenueMyr is the captured amount after coupon; add discount back
  // to present gross sales, then deduct discounts and actual refunds separately.
  const capturedSalesMyr = round2(sales.reduce((sum, row) => sum + Number(row.revenue ?? 0), 0));
  const salesDiscountsMyr = round2(sales.reduce((sum, row) => sum + Number(row.discountMyr ?? 0), 0));
  const grossSalesRevenueMyr = round2(capturedSalesMyr + salesDiscountsMyr);
  const salesReturnsMyr = round2(adjustments.reduce((sum, row) => sum + Number(row.returns ?? 0), 0));
  const salesRevenueMyr = round2(grossSalesRevenueMyr - salesDiscountsMyr - salesReturnsMyr);
  const cogsFromSalesMyr = round2(sales.reduce((sum, row) => sum + Number(row.cogs ?? 0), 0));
  const allSaleOrderRows = await db.select({ sourceOrderPk: acctSale.sourceOrderPk, cogsMyr: acctSale.cogsMyr })
    .from(acctSale).where(sql`${acctSale.sourceOrderPk} IS NOT NULL`);
  const salesOrderCogsByPk = new Map<number, number>();
  for (const row of allSaleOrderRows) {
    if (row.sourceOrderPk != null) salesOrderCogsByPk.set(row.sourceOrderPk, Number(row.cogsMyr ?? 0));
  }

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
  let deductibleExpenseSumSigned = 0;
  let nonDeductibleExpenseSumSigned = 0;
  let otherIncomeSumSigned = 0;
  let ownerDrawingsMyr = 0;
  let prepaymentsMyr = 0;
  let capitalInjectionMyr = 0;
  let assetTransferMyr = 0;
  let ownerAdvanceMyr = 0;
  let cogsPersonalAdvanceMyr = 0;
  let cogsPersonalAdvanceUnlinkedMyr = 0;
  let prepaymentRefundsMyr = 0;

  for (const row of glRows) {
    const amt = Number(row.amountMyr);
    if (!Number.isFinite(amt)) continue;
    switch (row.type) {
      case "Expense":
      case "Expense_Personal_Advance": {
        // Book P&L always includes business expenses. Tax deductibility is a
        // separate tax adjustment and must not hide non-deductible book costs.
        const expenseImpact = -Math.abs(amt);
        glExpenseSumSigned += expenseImpact;
        if (row.isTaxDeductible) deductibleExpenseSumSigned += expenseImpact;
        else nonDeductibleExpenseSumSigned += expenseImpact;
        if (row.type === "Expense_Personal_Advance") ownerAdvanceMyr += Math.abs(amt);
        break;
      }
      case "Cogs_Personal_Advance": {
        // Linked order costs are normally mirrored to acctSale.cogsMyr. Count
        // only any unreconciled difference to avoid double counting.
        cogsPersonalAdvanceMyr += Math.abs(amt);
        const linkedSaleCogs = row.relatedOrderPk == null
          ? 0
          : salesOrderCogsByPk.get(row.relatedOrderPk) ?? 0;
        cogsPersonalAdvanceUnlinkedMyr += Math.max(0, Math.abs(amt) - linkedSaleCogs);
        ownerAdvanceMyr += Math.abs(amt);
        break;
      }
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

  cogsPersonalAdvanceMyr = round2(cogsPersonalAdvanceMyr);
  const cogsMyr = round2(cogsFromSalesMyr + cogsPersonalAdvanceUnlinkedMyr);
  const grossProfitMyr = round2(salesRevenueMyr - cogsMyr);

  glExpenseSumSigned = round2(glExpenseSumSigned);
  otherIncomeSumSigned = round2(otherIncomeSumSigned);
  const glExpensesMyr = round2(Math.abs(glExpenseSumSigned));
  const taxDeductibleExpensesMyr = round2(Math.abs(deductibleExpenseSumSigned));
  const nonDeductibleExpensesMyr = round2(Math.abs(nonDeductibleExpenseSumSigned));
  const otherIncomeMyr = otherIncomeSumSigned;
  const ownerHistory = await db.select({ type: acctGeneralLedger.type, amountMyr: acctGeneralLedger.amountMyr })
    .from(acctGeneralLedger).where(lt(acctGeneralLedger.entryDate, to));
  let ownerAdvanceBalanceMyr = 0;
  for (const row of ownerHistory) {
    const amount = Math.abs(Number(row.amountMyr) || 0);
    if (row.type === "Expense_Personal_Advance" || row.type === "Cogs_Personal_Advance" || row.type === "Prepayment_Personal_Advance") ownerAdvanceBalanceMyr += amount;
    else if (row.type === "Reimburse_Owner") ownerAdvanceBalanceMyr -= amount;
  }
  ownerAdvanceBalanceMyr = round2(ownerAdvanceBalanceMyr);
  const operatingExpensesMyr = round2(glExpensesMyr + gatewayFeesMyr);

  const netProfitMyr = round2(
    grossProfitMyr + glExpenseSumSigned + otherIncomeSumSigned - gatewayFeesMyr + realisedFxGainLossMyr,
  );

  return {
    yearMonth,
    grossSalesRevenueMyr,
    salesDiscountsMyr,
    salesReturnsMyr,
    salesRevenueMyr,
    cogsMyr,
    grossProfitMyr,
    gatewayFeesMyr,
    operatingExpensesMyr,
    glExpensesMyr,
    taxDeductibleExpensesMyr,
    nonDeductibleExpensesMyr,
    ownerAdvanceBalanceMyr,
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
    `Gross Sales Revenue,${pnl.grossSalesRevenueMyr},Captured sales plus discounts by transaction date`,
    `Less: Sales Discounts,${-pnl.salesDiscountsMyr},Coupons / promotional discounts`,
    `Less: Refunds / Sales Returns,${-pnl.salesReturnsMyr},acctAdjustment by refund date`,
    `Net Sales Revenue,${pnl.salesRevenueMyr},Gross sales less discounts and refunds`,
    `Less: Cost of Goods Sold,${-pnl.cogsMyr},acctSale COGS + unlinked Cogs_Personal_Advance`,
    `  of which Personal-Advance COGS,${-pnl.cogsPersonalAdvanceMyr},acctGeneralLedger Cogs_Personal_Advance`,
    `Gross Profit,${pnl.grossProfitMyr},Revenue - COGS`,
    `Less: Gateway Fees,${-pnl.gatewayFeesMyr},acctSettlement Gateway_Fee_MYR`,
    `Less: Operating Expenses (GL),${-pnl.glExpensesMyr},All book expenses regardless of tax treatment`,
    `  Tax-deductible expenses,${-pnl.taxDeductibleExpensesMyr},For tax adjustment schedule`,
    `  Non-deductible expenses,${-pnl.nonDeductibleExpensesMyr},Book expense retained; add back for tax as applicable`,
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
    `Owner Current Account (month movement),${pnl.excluded.ownerAdvanceMyr},Owner funding less reimbursements`,
    `Owner Current Account (closing balance),${pnl.ownerAdvanceBalanceMyr},Cumulative balance through month end`,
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
    relatedOrderPk?: number | null;
    externalRef?: string | null;
    originalCurrency?: string | null;
    originalAmount?: number | null;
    exchangeRate?: number | null;
    paymentChannel?: string | null;
    cashAccountId?: string | null;
  },
) {
  const db = createDrizzleDb(database);
  const type = input.type;
  if (!GL_TYPES.includes(type)) throw new Error("GL_TYPE_INVALID");
  const desc = input.description.trim();
  if (!desc) throw new Error("GL_DESCRIPTION_REQUIRED");
  if (!Number.isFinite(input.amountMyr) || input.amountMyr === 0) throw new Error("GL_AMOUNT_INVALID");
  const positiveTypes: GlType[] = ["Other_Income", "Capital_Injection", "Prepayment_Refund"];
  const negativeTypes: GlType[] = ["Owner_Drawing", "Expense", "Prepayment", "Expense_Personal_Advance", "Cogs_Personal_Advance", "Reimburse_Owner", "Prepayment_Personal_Advance"];
  if (positiveTypes.includes(type) && input.amountMyr < 0) throw new Error("GL_SIGN_INVALID");
  if (negativeTypes.includes(type) && input.amountMyr > 0) throw new Error("GL_SIGN_INVALID");
  if (input.relatedOrderPk != null && (!Number.isSafeInteger(input.relatedOrderPk) || input.relatedOrderPk <= 0)) throw new Error("GL_ORDER_LINK_INVALID");
  if (input.originalAmount != null && (!Number.isFinite(input.originalAmount) || input.originalAmount < 0)) throw new Error("GL_ORIGINAL_AMOUNT_INVALID");
  if (input.exchangeRate != null && (!Number.isFinite(input.exchangeRate) || input.exchangeRate <= 0)) throw new Error("GL_EXCHANGE_RATE_INVALID");
  if (input.cashAccountId) {
    const [cashAccount] = await db.select().from(acctFinancialAccount).where(eq(acctFinancialAccount.accountId, input.cashAccountId)).limit(1);
    if (!cashAccount || cashAccount.accountType !== "BANK" || !cashAccount.isActive) throw new Error("GL_CASH_ACCOUNT_INVALID");
  }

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
    relatedOrderPk: input.relatedOrderPk ?? null,
    externalRef: input.externalRef?.trim() || null,
    originalCurrency: input.originalCurrency?.trim().toUpperCase() || null,
    originalAmount: input.originalAmount ?? null,
    exchangeRate: input.exchangeRate ?? null,
    paymentChannel: input.paymentChannel?.trim() || null,
    cashAccountId: input.cashAccountId ?? null,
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
  grossSalesRevenueMyr: number;
  salesDiscountsMyr: number;
  salesReturnsMyr: number;
  salesRevenueMyr: number;
  cogsMyr: number;
  grossProfitMyr: number;
  gatewayFeesMyr: number;
  operatingExpensesMyr: number;
  glExpensesMyr: number;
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
    grossSalesRevenueMyr: sum((p) => p.grossSalesRevenueMyr),
    salesDiscountsMyr: sum((p) => p.salesDiscountsMyr),
    salesReturnsMyr: sum((p) => p.salesReturnsMyr),
    salesRevenueMyr: sum((p) => p.salesRevenueMyr),
    cogsMyr: sum((p) => p.cogsMyr),
    grossProfitMyr: sum((p) => p.grossProfitMyr),
    gatewayFeesMyr: sum((p) => p.gatewayFeesMyr),
    operatingExpensesMyr: sum((p) => p.operatingExpensesMyr),
    glExpensesMyr: sum((p) => p.glExpensesMyr),
    otherIncomeMyr: sum((p) => p.otherIncomeMyr),
    realisedFxGainLossMyr: sum((p) => p.realisedFxGainLossMyr),
    netProfitMyr: sum((p) => p.netProfitMyr),
    excluded: {
      ownerDrawingsMyr: sum((p) => p.excluded.ownerDrawingsMyr),
      prepaymentsMyr: sum((p) => p.excluded.prepaymentsMyr),
      capitalInjectionMyr: sum((p) => p.excluded.capitalInjectionMyr),
      assetTransferMyr: sum((p) => p.excluded.assetTransferMyr),
      ownerAdvanceMyr: sum((p) => p.excluded.ownerAdvanceMyr),
      prepaymentRefundsMyr: sum((p) => p.excluded.prepaymentRefundsMyr),
    },
  };
}

export function annualPnlToCsv(pnl: AnnualPnL): string {
  const lines = [
    `Annual P&L,${pnl.year}`,
    `Gross Sales Revenue,${pnl.grossSalesRevenueMyr}`,
    `Sales Discounts,${pnl.salesDiscountsMyr}`,
    `Sales Returns / Refunds,${pnl.salesReturnsMyr}`,
    `Net Sales Revenue,${pnl.salesRevenueMyr}`
    `COGS,${pnl.cogsMyr}`,
    `Gross Profit,${pnl.grossProfitMyr}`,
    `Gateway Fees,${pnl.gatewayFeesMyr}`,
    `Operating Expenses (GL),${pnl.glExpensesMyr}`,
    `Other Income,${pnl.otherIncomeMyr}`,
    `Realised FX Gain/Loss,${pnl.realisedFxGainLossMyr}`,
    `Net Profit,${pnl.netProfitMyr}`,
    "",
    "Month,GrossSales,Refunds,NetSales,COGS,GrossProfit,GatewayFees,OpEx,OtherIncome,FX,Net",
    ...pnl.months.map(
      (m) =>
        `${m.yearMonth},${m.grossSalesRevenueMyr},${m.salesReturnsMyr},${m.salesRevenueMyr},${m.cogsMyr},${m.grossProfitMyr},${m.gatewayFeesMyr},${m.glExpensesMyr},${m.otherIncomeMyr},${m.realisedFxGainLossMyr},${m.netProfitMyr}`,
    ),
  ];
  return lines.join("\n");
}
