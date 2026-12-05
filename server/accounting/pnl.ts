import { and, eq, gte, lt, sql } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import {
  acctAccount,
  acctGeneralLedger,
  acctJournalEntry,
  acctJournalLine,
  acctPersonalPurchase,
  acctPnLSnapshot,
  acctSale,
  acctSettlement,
} from "@/database/drizzle/schema-settlement";
import { round2 } from "./fx";
import { ensureSystemAccount } from "./accounts";
import { acctDigitalAssetEvent } from "@/database/drizzle/schema-digital-assets";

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
  | "Prepayment_Owner_Capital"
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
  "Prepayment_Owner_Capital",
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

  const salesRevenueMyr = round2(Number(sales[0]?.revenue ?? 0));
  const cogsFromSalesMyr = round2(Number(sales[0]?.cogs ?? 0));

  const settlements = await db
    .select({
      fees: sql<number>`coalesce(sum(${acctSettlement.gatewayFeeMyr}), 0)`,
      fx: sql<number>`coalesce(sum(${acctSettlement.realisedFxGainLoss}), 0)`,
    })
    .from(acctSettlement)
    .where(and(gte(acctSettlement.settlementDate, from), lt(acctSettlement.settlementDate, to)));

  const gatewayFeesMyr = round2(Number(settlements[0]?.fees ?? 0));
  const [refundFx] = await db.select({
    gain: sql<number>`coalesce(sum(case when ${acctAccount.accountType} = 'FX_GAIN' then ${acctJournalLine.creditMyr} - ${acctJournalLine.debitMyr} else 0 end), 0)`,
    loss: sql<number>`coalesce(sum(case when ${acctAccount.accountType} = 'FX_LOSS' then ${acctJournalLine.debitMyr} - ${acctJournalLine.creditMyr} else 0 end), 0)`,
  }).from(acctJournalLine)
    .innerJoin(acctJournalEntry, eq(acctJournalEntry.entryId, acctJournalLine.entryId))
    .innerJoin(acctAccount, eq(acctAccount.accountId, acctJournalLine.accountId))
    .where(and(
      eq(acctJournalEntry.sourceType, "SALE_REFUND"),
      gte(acctJournalEntry.entryDate, from),
      lt(acctJournalEntry.entryDate, to),
    ));
  const refundFxGainLossMyr = round2(Number(refundFx?.gain ?? 0) - Number(refundFx?.loss ?? 0));
  const [digitalAssetDisposals] = await db.select({
    gainLoss: sql<number>`coalesce(sum(${acctDigitalAssetEvent.realisedGainLossMyr}), 0)`,
  }).from(acctDigitalAssetEvent).where(and(
    gte(acctDigitalAssetEvent.eventDate, from),
    lt(acctDigitalAssetEvent.eventDate, to),
    sql`${acctDigitalAssetEvent.eventType} IN ('RECEIPT', 'EXCHANGE', 'SALE', 'SUPPLIER_TOPUP', 'FEE')`,
  ));
  const digitalAssetGainLossMyr = round2(Number(digitalAssetDisposals?.gainLoss ?? 0));
  // Include realised digital-asset disposals (including crypto spent on supplier reloads).
  // The tax nature of each gain/loss remains a separate accountant-reviewed classification.
  const realisedFxGainLossMyr = round2(Number(settlements[0]?.fx ?? 0) + refundFxGainLossMyr + digitalAssetGainLossMyr);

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
      case "Prepayment_Owner_Capital":
        // Permanently owner-funded prepaid asset — equity, not liability, never P&L.
        prepaymentsMyr += Math.abs(amt);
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
    .select({
      type: acctGeneralLedger.type,
      amountMyr: acctGeneralLedger.amountMyr,
      journalEntryId: acctGeneralLedger.journalEntryId,
    })
    .from(acctGeneralLedger)
    .where(lt(acctGeneralLedger.entryDate, to));
  ownerAdvanceMyr = ownerRowsToDate.reduce((balance, row) => {
    // Journal-linked GL entries are already reflected through journal lines below.
    if (row.journalEntryId) return balance;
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
      // amountMyr is the actual cash paid (goods + MYR fee); only the goods portion is COGS.
      totalCogs: sql<number>`coalesce(sum(${acctPersonalPurchase.amountMyr} - coalesce(${acctPersonalPurchase.paymentFeeMyr}, 0)), 0)`,
      ownerPaidCogs: sql<number>`coalesce(sum(case when ${acctPersonalPurchase.paidBy} = 'OWNER' then ${acctPersonalPurchase.amountMyr} - coalesce(${acctPersonalPurchase.paymentFeeMyr}, 0) else 0 end), 0)`,
      nonDeductibleCogs: sql<number>`coalesce(sum(case when ${acctPersonalPurchase.isTaxDeductible} = 0 then ${acctPersonalPurchase.amountMyr} - coalesce(${acctPersonalPurchase.paymentFeeMyr}, 0) else 0 end), 0)`,
    })
    .from(acctPersonalPurchase)
    .innerJoin(acctSale, eq(acctSale.sourceOrderPk, acctPersonalPurchase.sourceOrderPk))
    .where(and(
      gte(acctSale.transactionDate, from),
      lt(acctSale.transactionDate, to),
    ));
  const structuredTotalCogsMyr = round2(Number(structuredPurchaseCosts[0]?.totalCogs ?? 0));
  const structuredOwnerCogsMyr = round2(Number(structuredPurchaseCosts[0]?.ownerPaidCogs ?? 0));
  const structuredBusinessCogsMyr = round2(Math.max(0, structuredTotalCogsMyr - structuredOwnerCogsMyr));
  cogsPersonalAdvanceMyr += structuredOwnerCogsMyr;
  taxAddBackCogsMyr += Number(structuredPurchaseCosts[0]?.nonDeductibleCogs ?? 0);
  taxAddBackCogsMyr = round2(taxAddBackCogsMyr);

  cogsPersonalAdvanceMyr = round2(cogsPersonalAdvanceMyr);
  const cogsMyr = round2(cogsFromSalesMyr + cogsPersonalAdvanceMyr + structuredBusinessCogsMyr);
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
    `Add/Less: Realised FX / Digital Asset Gain/Loss,${pnl.realisedFxGainLossMyr},Settlement + refund + digital asset disposals`,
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
    bankAccountId?: string | null;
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

  // The form convention is positive = money in / negative = money out.
  const positiveOnly: GlType[] = ["Other_Income", "Capital_Injection", "Prepayment_Refund"];
  const negativeOnly: GlType[] = [
    "Owner_Drawing", "Expense", "Prepayment", "Expense_Personal_Advance",
    "Cogs_Personal_Advance", "Reimburse_Owner", "Prepayment_Personal_Advance", "Prepayment_Owner_Capital",
  ];
  if (positiveOnly.includes(type) && input.amountMyr < 0) throw new Error("GL_AMOUNT_SIGN_INVALID");
  if (negativeOnly.includes(type) && input.amountMyr > 0) throw new Error("GL_AMOUNT_SIGN_INVALID");

  const bankFundedTypes: GlType[] = [
    "Expense", "Other_Income", "Owner_Drawing", "Prepayment", "Capital_Injection", "Reimburse_Owner",
  ];
  const bankAccountId = input.bankAccountId?.trim() || null;
  if (bankFundedTypes.includes(type) && !bankAccountId) {
    throw new Error("GL_BANK_ACCOUNT_REQUIRED");
  }
  if (bankAccountId) {
    const [bank] = await db.select({
      accountId: acctAccount.accountId,
      accountType: acctAccount.accountType,
      isActive: acctAccount.isActive,
    }).from(acctAccount).where(eq(acctAccount.accountId, bankAccountId)).limit(1);
    if (!bank || bank.accountType !== "BANK" || !bank.isActive) {
      throw new Error("GL_BANK_ACCOUNT_INVALID");
    }
  }

  let deductible = Boolean(input.isTaxDeductible);
  if (input.isTaxDeductible === undefined) {
    deductible =
      type === "Expense" ||
      type === "Expense_Personal_Advance" ||
      type === "Cogs_Personal_Advance";
  }
  if (
    type === "Owner_Drawing" ||
    type === "Prepayment" ||
    type === "Prepayment_Personal_Advance" ||
    type === "Prepayment_Owner_Capital" ||
    type === "Prepayment_Refund" ||
    type === "Other_Income" ||
    type === "Capital_Injection" ||
    type === "Asset_Transfer" ||
    type === "Reimburse_Owner"
  ) deductible = false;

  const d = new Date(input.entryDateMs);
  if (Number.isNaN(d.getTime())) throw new Error("GL_DATE_INVALID");
  const entryId = input.entryId?.trim() || `GL-${crypto.randomUUID()}`;
  const amount = round2(input.amountMyr);
  const absoluteAmount = Math.abs(amount);
  const now = new Date();
  const description = desc;

  let journalLines: Array<{ accountId: string; debitMyr: number; creditMyr: number; memo: string }> = [];
  const ownerAccountId = await ensureSystemAccount(database, "SYS-OWNER-CURRENT");
  const ownerCapitalAccountId = await ensureSystemAccount(database, "SYS-OWNER-CAPITAL");
  const operatingExpenseAccountId = await ensureSystemAccount(database, "SYS-OPERATING-EXPENSE");
  const cogsAccountId = await ensureSystemAccount(database, "SYS-COGS");
  const supplierPrepaidAccountId = await ensureSystemAccount(database, "SYS-SUPPLIER-PREPAID");
  const otherIncomeAccountId = await ensureSystemAccount(database, "SYS-OTHER-INCOME");

  switch (type) {
    case "Expense":
      journalLines = [
        { accountId: operatingExpenseAccountId, debitMyr: absoluteAmount, creditMyr: 0, memo: desc },
        { accountId: bankAccountId!, debitMyr: 0, creditMyr: absoluteAmount, memo: "Business expense paid from bank" },
      ];
      break;
    case "Expense_Personal_Advance":
      journalLines = [
        { accountId: operatingExpenseAccountId, debitMyr: absoluteAmount, creditMyr: 0, memo: desc },
        { accountId: ownerAccountId, debitMyr: 0, creditMyr: absoluteAmount, memo: "Owner personally funded business expense" },
      ];
      break;
    case "Cogs_Personal_Advance":
      journalLines = [
        { accountId: cogsAccountId, debitMyr: absoluteAmount, creditMyr: 0, memo: desc },
        { accountId: ownerAccountId, debitMyr: 0, creditMyr: absoluteAmount, memo: "Owner personally funded business purchase" },
      ];
      break;
    case "Reimburse_Owner":
    case "Owner_Drawing":
      journalLines = [
        { accountId: ownerAccountId, debitMyr: absoluteAmount, creditMyr: 0, memo: desc },
        { accountId: bankAccountId!, debitMyr: 0, creditMyr: absoluteAmount, memo: "Payment from business bank" },
      ];
      break;
    case "Other_Income":
      journalLines = [
        { accountId: bankAccountId!, debitMyr: absoluteAmount, creditMyr: 0, memo: "Other income received by bank" },
        { accountId: otherIncomeAccountId, debitMyr: 0, creditMyr: absoluteAmount, memo: desc },
      ];
      break;
    case "Capital_Injection":
      journalLines = [
        { accountId: bankAccountId!, debitMyr: absoluteAmount, creditMyr: 0, memo: "Owner capital introduced to bank" },
        { accountId: ownerCapitalAccountId, debitMyr: 0, creditMyr: absoluteAmount, memo: desc },
      ];
      break;
    case "Prepayment":
      journalLines = [
        { accountId: supplierPrepaidAccountId, debitMyr: absoluteAmount, creditMyr: 0, memo: desc },
        { accountId: bankAccountId!, debitMyr: 0, creditMyr: absoluteAmount, memo: "Supplier wallet funded from bank" },
      ];
      break;
    case "Prepayment_Personal_Advance":
      journalLines = [
        { accountId: supplierPrepaidAccountId, debitMyr: absoluteAmount, creditMyr: 0, memo: desc },
        { accountId: ownerAccountId, debitMyr: 0, creditMyr: absoluteAmount, memo: "Owner personally funded supplier wallet" },
      ];
      break;
    case "Prepayment_Owner_Capital":
      journalLines = [
        { accountId: supplierPrepaidAccountId, debitMyr: absoluteAmount, creditMyr: 0, memo: desc },
        { accountId: ownerCapitalAccountId, debitMyr: 0, creditMyr: absoluteAmount, memo: "Owner permanently contributed personal funds as proprietor capital" },
      ];
      break;
    case "Asset_Transfer":
      // A single amount cannot identify both sides. Use the dedicated bank transfer workflow.
      break;
    case "Prepayment_Refund":
      // Supplier refunds must be linked to the supplier wallet's originating cost/credit note.
      break;
    default:
      break;
  }

  const journalEntryId = journalLines.length ? `JRN-${entryId}` : null;
  const statements: D1PreparedStatement[] = [];
  if (journalEntryId) {
    statements.push(database.prepare(
      "INSERT INTO acctJournalEntry (entryId, entryDate, sourceType, sourceId, description, createdAt, createdBy) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).bind(journalEntryId, d.getTime(), "GENERAL_LEDGER", entryId, desc, now.getTime(), input.actorUserId ?? null));
  }
  statements.push(database.prepare(
    "INSERT INTO acctGeneralLedger (entryId, entryDate, type, description, bankAccountId, journalEntryId, amountMyr, isTaxDeductible, createdAt, createdBy, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(entryId, d.getTime(), type, description, bankAccountId, journalEntryId, amount, deductible ? 1 : 0, now.getTime(), input.actorUserId ?? null, now.getTime()));
  if (journalEntryId) {
    for (const line of journalLines) {
      statements.push(database.prepare(
        "INSERT INTO acctJournalLine (entryId, accountId, debitMyr, creditMyr, memo) VALUES (?, ?, ?, ?, ?)",
      ).bind(journalEntryId, line.accountId, line.debitMyr, line.creditMyr, line.memo));
    }
  }
  await database.batch(statements);
  return {
    entryId,
    journalEntryId,
    type,
    amountMyr: amount,
    bankAccountId,
    isTaxDeductible: deductible,
  };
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
    `Tax Add-back (non-deductible),${pnl.taxAddBackMyr}`,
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
