import { and, desc, eq, gte, gt, lt, or, sql } from "drizzle-orm";
import { order } from "@/database/drizzle/schema";
import { createDrizzleDb } from "@/database/drizzle";
import { acctInvoice, acctReceipt, auditLog } from "@/database/drizzle/schema-accounting";
import {
  acctAccount,
  acctAdjustment,
  acctGeneralLedger,
  acctJournalEntry,
  acctJournalLine,
  acctPersonalPurchase,
  acctPnLSnapshot,
  acctSale,
  acctSettlement,
  acctSettlementOrder,
  fxMonthlyRate,
} from "@/database/drizzle/schema-settlement";
import { computeMonthlyPnL, pnlToCsv } from "./pnl";
import { acctDigitalAssetEvent } from "@/database/drizzle/schema-digital-assets";
import { listAccountingAccounts } from "./accounts";
import {
  exportSSTLocalServiceSales,
  exportDigitalGoodsLocalSales,
  exportExportExemptAll,
} from "@/server/tax/category-reports";
import { exportMonthlySupplierCogsCsv } from "@/server/accounting/supplier-wallet";
function monthBounds(yearMonth: string): { from: Date; to: Date } {
  const [y, m] = yearMonth.split("-").map(Number);
  if (!y || !m || m < 1 || m > 12) throw new Error("YEAR_MONTH_INVALID");
  return {
    from: new Date(Date.UTC(y, m - 1, 1, 0, 0, 0)),
    to: new Date(Date.UTC(y, m, 1, 0, 0, 0)),
  };
}


function malaysiaMonthBounds(yearMonth: string): { from: Date; to: Date } {
  const [y, m] = yearMonth.split("-").map(Number);
  if (!y || !m || m < 1 || m > 12) throw new Error("YEAR_MONTH_INVALID");
  const malaysiaOffsetMs = 8 * 60 * 60 * 1000;
  return {
    from: new Date(Date.UTC(y, m - 1, 1) - malaysiaOffsetMs),
    to: new Date(Date.UTC(y, m, 1) - malaysiaOffsetMs),
  };
}
function csvEscape(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = v instanceof Date ? v.toISOString() : String(v);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function toCsv(headers: string[], rows: unknown[][]): string {
  const lines = [headers.join(",")];
  for (const row of rows) lines.push(row.map(csvEscape).join(","));
  return lines.join("\n");
}

export type MonthlyExportFile = {
  filename: string;
  content: string;
  rowCount: number;
};

/** Sparkpay monthly pack: Sparkpay-{YYYY-MM}-{NN}_{table}.csv */
export async function buildMonthlyExportPack(
  database: D1Database,
  yearMonth: string,
): Promise<{ yearMonth: string; files: MonthlyExportFile[]; manifest: string }> {
  if (!/^\d{4}-\d{2}$/.test(yearMonth)) throw new Error("YEAR_MONTH_INVALID");
  const db = createDrizzleDb(database);
  const { from, to } = monthBounds(yearMonth);
  // Invoice and receipt timestamps are stored as UTC, but their reporting month is Malaysia-local.
  const documentBounds = malaysiaMonthBounds(yearMonth);
  const prefix = `Sparkpay-${yearMonth}`;
  const files: MonthlyExportFile[] = [];

  const sales = await db
    .select()
    .from(acctSale)
    .where(and(gte(acctSale.transactionDate, from), lt(acctSale.transactionDate, to)))
    .orderBy(acctSale.transactionDate);
  files.push({
    filename: `${prefix}-01_acct_sales.csv`,
    rowCount: sales.length,
    content: toCsv(
      [
        "Order_ID", "Transaction_Date", "Customer_ID", "Product_Desc",
        "Original_Currency", "Original_Amount", "Transaction_FX_Rate",
        "Revenue_MYR", "COGS_MYR", "Status", "Refund_MYR", "Gateway_Provider", "Gateway_Ref",
      ],
      sales.map((r) => [
        r.orderId, r.transactionDate, r.customerId, r.productDesc,
        r.originalCurrency, r.originalAmount, r.transactionFxRate,
        r.revenueMyr, r.cogsMyr, r.status, r.refundMyr, r.gatewayProvider, r.gatewayRef,
      ]),
    ),
  });

  const invoices = await db
    .select()
    .from(acctInvoice)
    .where(and(gte(acctInvoice.issuedAt, documentBounds.from), lt(acctInvoice.issuedAt, documentBounds.to)))
    .orderBy(acctInvoice.issuedAt);
  files.push({
    filename: `${prefix}-19_invoices.csv`,
    rowCount: invoices.length,
    content: toCsv(
      ["Invoice_No", "Order_ID", "Issued_At", "Amount_Minor", "Currency", "Status", "Snapshot_JSON"],
      invoices.map((r) => [r.invoiceNo, r.orderId, r.issuedAt, r.amountMinor, r.currency, r.status, r.snapshotJson]),
    ),
  });
  files.push({
    filename: `${prefix}-20_invoice_snapshots.json`,
    rowCount: invoices.length,
    content: JSON.stringify(invoices.map((r) => ({
      invoiceId: r.invoiceId,
      invoiceNo: r.invoiceNo,
      orderId: r.orderId,
      issuedAt: r.issuedAt,
      amountMinor: r.amountMinor,
      currency: r.currency,
      status: r.status,
      snapshot: JSON.parse(r.snapshotJson),
    })), null, 2),
  });

  const receipts = await db
    .select()
    .from(acctReceipt)
    .where(and(gte(acctReceipt.issuedAt, documentBounds.from), lt(acctReceipt.issuedAt, documentBounds.to)))
    .orderBy(acctReceipt.issuedAt);
  files.push({
    filename: `${prefix}-17_receipts.csv`,
    rowCount: receipts.length,
    content: toCsv(
      ["Receipt_No", "Order_ID", "Issued_At", "Amount_Minor", "Currency", "Payment_Method", "Payment_Reference", "Bank_Transfer_Reference", "Status", "Snapshot_JSON"],
      receipts.map((r) => [r.receiptNo, r.orderId, r.issuedAt, r.amountMinor, r.currency, r.paymentMethod, r.paymentReference, r.bankTransferReference, r.status, r.snapshotJson]),
    ),
  });
  files.push({
    filename: `${prefix}-18_receipt_snapshots.json`,
    rowCount: receipts.length,
    content: JSON.stringify(receipts.map((r) => ({
      receiptId: r.receiptId,
      receiptNo: r.receiptNo,
      orderId: r.orderId,
      issuedAt: r.issuedAt,
      amountMinor: r.amountMinor,
      currency: r.currency,
      paymentMethod: r.paymentMethod,
      paymentReference: r.paymentReference,
      bankTransferReference: r.bankTransferReference,
      status: r.status,
      snapshot: JSON.parse(r.snapshotJson),
    })), null, 2),
  });

  const settlements = await db
    .select()
    .from(acctSettlement)
    .where(and(gte(acctSettlement.settlementDate, from), lt(acctSettlement.settlementDate, to)))
    .orderBy(acctSettlement.settlementDate);
  files.push({
    filename: `${prefix}-02_acct_settlements.csv`,
    rowCount: settlements.length,
    content: toCsv(
      [
        "Settlement_ID", "Settlement_Date", "Gateway_Account_ID", "Bank_Account_ID", "Payout_Reference", "Gross_Orders_MYR_Total",
        "Gateway_Fee_MYR", "Bank_Received_MYR", "Realised_FX_Gain_Loss", "Notes",
      ],
      settlements.map((r) => [
        r.settlementId, r.settlementDate, r.gatewayAccountId, r.bankAccountId, r.payoutReference, r.grossOrdersMyrTotal,
        r.gatewayFeeMyr, r.bankReceivedMyr, r.realisedFxGainLoss, r.notes,
      ]),
    ),
  });

  const settlementIds = settlements.map((s) => s.settlementId);
  let links: Array<{ settlementId: string; orderId: string }> = [];
  if (settlementIds.length) {
    const allLinks = await db.select().from(acctSettlementOrder);
    links = allLinks.filter((l) => settlementIds.includes(l.settlementId));
  }
  files.push({
    filename: `${prefix}-03_acct_settlement_orders.csv`,
    rowCount: links.length,
    content: toCsv(["Settlement_ID", "Order_ID"], links.map((l) => [l.settlementId, l.orderId])),
  });

  const adjustments = await db
    .select()
    .from(acctAdjustment)
    .where(and(gte(acctAdjustment.createdAt, from), lt(acctAdjustment.createdAt, to)))
    .orderBy(acctAdjustment.createdAt);
  files.push({
    filename: `${prefix}-04_acct_adjustments.csv`,
    rowCount: adjustments.length,
    content: toCsv(
      ["ID", "Order_ID", "Settlement_ID", "Type", "Revenue_Reversal_MYR", "Bank_Impact_MYR", "Note", "Created_At", "Created_By"],
      adjustments.map((r) => [
        r.id, r.orderId, r.settlementId, r.type, r.revenueReversalMyr, r.bankImpactMyr, r.note, r.createdAt, r.createdBy,
      ]),
    ),
  });

  const gl = await db
    .select()
    .from(acctGeneralLedger)
    .where(and(gte(acctGeneralLedger.entryDate, from), lt(acctGeneralLedger.entryDate, to)))
    .orderBy(acctGeneralLedger.entryDate);
  files.push({
    filename: `${prefix}-05_general_ledger.csv`,
    rowCount: gl.length,
    content: toCsv(
      ["Entry_ID", "Entry_Date", "Type", "Description", "Bank_Account_ID", "Journal_Entry_ID", "Amount_MYR", "Is_Tax_Deductible", "Created_By"],
      gl.map((r) => [
        r.entryId, r.entryDate, r.type, r.description, r.bankAccountId, r.journalEntryId,
        r.amountMyr, r.isTaxDeductible ? 1 : 0, r.createdBy,
      ]),
    ),
  });

  const digitalAssetEvents = await db
    .select()
    .from(acctDigitalAssetEvent)
    .where(and(gte(acctDigitalAssetEvent.eventDate, from), lt(acctDigitalAssetEvent.eventDate, to)))
    .orderBy(acctDigitalAssetEvent.eventDate);
  files.push({
    filename: `${prefix}-21_digital_asset_events.csv`,
    rowCount: digitalAssetEvents.length,
    content: toCsv(
      [
        "Event_ID", "Event_Date", "Event_Type", "Source_Account", "Destination_Account", "Counter_Account",
        "Asset", "Network", "Quantity", "Output_Asset", "Output_Network", "Output_Quantity",
        "Output_Value_MYR", "Counter_Value_MYR", "FIFO_Cost_MYR", "Realised_Gain_Loss_MYR", "Supplier", "Supplier_Reference",
        "External_Reference", "Tx_Hash", "Counterparty_Address", "FX_Source", "Evidence", "Notes", "Journal_Entry_ID",
      ],
      digitalAssetEvents.map((r) => [
        r.eventId, r.eventDate, r.eventType, r.sourceAccountId, r.destinationAccountId, r.counterAccountId,
        r.assetSymbol, r.network, r.quantity, r.outputAssetSymbol, r.outputNetwork, r.outputQuantity,
        r.outputValueMyr, r.counterValueMyr, r.inputCostMyr, r.realisedGainLossMyr, r.supplierKey, r.supplierReference,
        r.externalRef, r.txHash, r.counterpartyAddress, r.exchangeRateSource, r.evidenceRef, r.notes, r.journalEntryId,
      ]),
    ),
  });

  const fx = await db.select().from(fxMonthlyRate).where(sql`${fxMonthlyRate.yearMonth} = ${yearMonth}`);
  files.push({
    filename: `${prefix}-06_fx_monthly_rates.csv`,
    rowCount: fx.length,
    content: toCsv(
      ["Month", "Currency", "Rate_To_MYR", "Source", "Fetched_At"],
      fx.map((r) => [r.yearMonth, r.currency, r.rateToMyr, r.source, r.fetchedAt]),
    ),
  });

  const personalPurchases = await db
    .select()
    .from(acctPersonalPurchase)
    .where(and(gte(acctPersonalPurchase.purchaseDate, from), lt(acctPersonalPurchase.purchaseDate, to)))
    .orderBy(acctPersonalPurchase.purchaseDate);
  files.push({
    filename: `${prefix}-14_personal_purchases.csv`,
    rowCount: personalPurchases.length,
    content: toCsv(
      [
        "Purchase_ID", "Order_ID", "Order_No", "Supplier", "Supplier_Order_Ref", "Purchase_Date",
        "Currency", "Original_Amount", "Exchange_Rate_To_MYR", "Product_Cost_MYR", "Payment_Fee_MYR", "Actual_Amount_MYR", "Paid_By",
        "Payment_Channel", "Bank_Account_ID", "Invoice_Ref", "Receipt_URL", "Notes", "Is_Tax_Deductible",
        "Reimbursed_MYR", "Reimbursed_At",
      ],
      personalPurchases.map((r) => [
        r.purchaseId, r.sourceOrderPk, r.orderNo, r.supplierName, r.supplierOrderRef, r.purchaseDate,
        r.currency, r.originalAmount, r.exchangeRateToMyr,
        Number(r.amountMyr) - Number(r.paymentFeeMyr || 0), r.paymentFeeMyr || 0, r.amountMyr, r.paidBy,
        r.paymentChannel, r.bankAccountId, r.invoiceRef, r.receiptUrl, r.notes, r.isTaxDeductible ? 1 : 0,
        r.reimbursementMyr, r.reimbursedAt,
      ]),
    ),
  });

  const journalRows = await db
    .select({
      entryId: acctJournalEntry.entryId,
      entryDate: acctJournalEntry.entryDate,
      sourceType: acctJournalEntry.sourceType,
      sourceId: acctJournalEntry.sourceId,
      description: acctJournalEntry.description,
      createdBy: acctJournalEntry.createdBy,
      accountId: acctJournalLine.accountId,
      accountName: acctAccount.accountName,
      debitMyr: acctJournalLine.debitMyr,
      creditMyr: acctJournalLine.creditMyr,
      memo: acctJournalLine.memo,
    })
    .from(acctJournalEntry)
    .innerJoin(acctJournalLine, eq(acctJournalLine.entryId, acctJournalEntry.entryId))
    .innerJoin(acctAccount, eq(acctAccount.accountId, acctJournalLine.accountId))
    .where(and(gte(acctJournalEntry.entryDate, from), lt(acctJournalEntry.entryDate, to)))
    .orderBy(acctJournalEntry.entryDate, acctJournalEntry.entryId);
  files.push({
    filename: `${prefix}-15_double_entry_journal.csv`,
    rowCount: journalRows.length,
    content: toCsv(
      ["Entry_ID", "Entry_Date", "Source_Type", "Source_ID", "Description", "Account_ID", "Account_Name", "Debit_MYR", "Credit_MYR", "Memo", "Created_By"],
      journalRows.map((r) => [
        r.entryId, r.entryDate, r.sourceType, r.sourceId, r.description,
        r.accountId, r.accountName, r.debitMyr, r.creditMyr, r.memo, r.createdBy,
      ]),
    ),
  });

  const accountRows = await listAccountingAccounts(database, to);
  files.push({
    filename: `${prefix}-16_account_register.csv`,
    rowCount: accountRows.length,
    content: toCsv(
      ["Account_ID", "Account_Type", "Account_Name", "Provider_Key", "Currency", "Opening_Balance_MYR", "Closing_Balance_MYR", "Is_System", "Is_Active", "Notes"],
      accountRows.map((r) => [
        r.accountId, r.accountType, r.accountName, r.providerKey, r.currency,
        r.openingBalanceMyr, r.balanceMyr, r.isSystem ? 1 : 0, r.isActive ? 1 : 0, r.notes,
      ]),
    ),
  });

  const audits = await db
    .select()
    .from(auditLog)
    .where(and(gte(auditLog.createdAt, from), lt(auditLog.createdAt, to)))
    .orderBy(desc(auditLog.createdAt))
    .limit(20_000);
  files.push({
    filename: `${prefix}-07_audit_logs.csv`,
    rowCount: audits.length,
    content: toCsv(
      ["Log_ID", "Action_Time", "Action_Type", "Table_Name", "Record_ID", "Old_Value", "New_Value", "User_ID", "User_Email", "Note"],
      audits.map((r) => [
        r.id, r.createdAt, r.action, r.entityType, r.entityId, r.beforeJson, r.afterJson, r.actorUserId, r.actorEmail, r.note,
      ]),
    ),
  });

  const pnl = await computeMonthlyPnL(database, yearMonth);
  files.push({
    filename: `${prefix}-08_pnl.csv`,
    rowCount: 1,
    content: pnlToCsv(pnl),
  });

  const [snap] = await db.select().from(acctPnLSnapshot).where(sql`${acctPnLSnapshot.yearMonth} = ${yearMonth}`).limit(1);
    // —— 税务：Goods / Service / 出口（同一 yearMonth）——
  const sstServiceCsv = await exportSSTLocalServiceSales(database, yearMonth);
  const sstServiceRows = Math.max(0, sstServiceCsv.split("\n").length - 1);
  files.push({
    filename: `${prefix}-09_tax_sst_local_service.csv`,
    rowCount: sstServiceRows,
    content: sstServiceCsv,
  });

  const goodsLocalCsv = await exportDigitalGoodsLocalSales(database, yearMonth);
  const goodsLocalRows = Math.max(0, goodsLocalCsv.split("\n").length - 1);
  files.push({
    filename: `${prefix}-10_tax_digital_goods_local.csv`,
    rowCount: goodsLocalRows,
    content: goodsLocalCsv,
  });

  const exportCatCsv = await exportExportExemptAll(database, yearMonth);
  const exportCatRows = Math.max(0, exportCatCsv.split("\n").length - 1);
  files.push({
    filename: `${prefix}-11_tax_export_with_category.csv`,
    rowCount: exportCatRows,
    content: exportCatCsv,
  });

  // —— 供应商预存款 COGS（无数据时仍给空表头文件，方便归档习惯）——
  try {
    const cogsCsv = await exportMonthlySupplierCogsCsv(database, yearMonth);
    const cogsRows = Math.max(0, cogsCsv.split("\n").filter((l) => l.trim()).length - 1);
    files.push({
      filename: `${prefix}-12_supplier_cogs_prepaid.csv`,
      rowCount: cogsRows,
      content: cogsCsv,
    });
  } catch (e) {
    console.error("monthly-pack-cogs", e);
    files.push({
      filename: `${prefix}-12_supplier_cogs_prepaid.csv`,
      rowCount: 0,
      content: "Order_ID,Date,Product_Desc,Deduction_Amount_MYR,COGS_Source\n",
    });
  }
    // —— 13 当月退款 / 部分退款清单（解释银行进账 vs 报表收入差额）——
  const refundRows = await db
    .select({
      orderNo: order.orderNo,
      invoiceNo: order.invoiceNo,
      paidAt: order.paidAt,
      refundedAt: order.refundedAt,
      refundAmountCents: order.refundAmountCents,
      refundReason: order.refundReason,
      paymentStatus: order.paymentStatus,
      amount: order.amount,
      buyerNote: order.buyerNote,
      productTaxCategory: order.productTaxCategory,
      taxResidencyRegion: order.taxResidencyRegion,
    })
    .from(order)
    .where(
      and(
        gt(order.refundAmountCents, 0),
        or(
          and(gte(order.refundedAt, from), lt(order.refundedAt, to)),
          // refundedAt 为空时，用 paidAt 落在当月且已有退款金额（兜底）
          and(
            sql`${order.refundedAt} IS NULL`,
            gte(order.paidAt, from),
            lt(order.paidAt, to),
          ),
        ),
      ),
    )
    .orderBy(order.refundedAt, order.orderNo);

  const refundCsv = toCsv(
    [
      "Order_ID",
      "Invoice",
      "Paid_At",
      "Refunded_At",
      "Refund_Amount_MYR",
      "Order_Gross_Cents",
      "Payment_Status",
      "Refund_Reason",
      "Gateway_Refund_Ref",
      "Buyer_Note",
      "Product_Tax_Category",
      "Tax_Residency",
    ],
    refundRows.map((r) => [
      r.orderNo,
      r.invoiceNo ?? "",
      r.paidAt ? new Date(r.paidAt).toISOString() : "",
      r.refundedAt ? new Date(r.refundedAt).toISOString() : "",
      ((r.refundAmountCents ?? 0) / 100).toFixed(2),
      r.amount ?? 0,
      r.paymentStatus ?? "",
      r.refundReason ?? "",
      "", // 网关退款流水号：有字段后再映射；可暂写在 Refund_Reason
      r.buyerNote ?? "",
      r.productTaxCategory ?? "",
      r.taxResidencyRegion ?? "",
    ]),
  );

  files.push({
    filename: `${prefix}-13_refunds.csv`,
    rowCount: refundRows.length,
    content: refundCsv,
  });
  const manifest = [
    `Sparkpay Monthly Accounting Pack`,
    `Period: ${yearMonth}`,
    `Generated_At_UTC: ${new Date().toISOString()}`,
    `Naming: Sparkpay-{YYYY-MM}-{NN}_{table}.csv`,
    ``,
    `Files:`,
    ...files.map((f) => `  ${f.filename}  rows=${f.rowCount}`),
    ``,
    `PnL_Net_Profit_MYR: ${pnl.netProfitMyr}`,
    `PnL_Snapshot_Saved: ${snap ? "yes" : "no"}`,
    ``,
    `Rules:`,
    `- Do not delete orders; change status only.`,
    `- Owner_Drawing and Prepayment never enter P&L.`,
    `- Revenue uses monthly average FX locked at transaction date.`,
    `- Realised FX uses settlement date bank receipt.`,
    `- 09 SST service local = Digital_Service + taxResidency MY only (SST threshold).`,
    `- 10 Digital goods local = Digital_Goods + MY (archive separately; not SST service base).`,
    `- 11 Export with productTaxCategory (non-MY).`,
    `- 12 Supplier prepaid COGS deductions for the month.`,
    `- 13 Refunds: refundAmountCents > 0 in month (supports bank vs revenue reconciliation).`,
  ].join("\n");

  files.unshift({
    filename: `${prefix}-00_MANIFEST.txt`,
    rowCount: 0,
    content: manifest,
  });

  return { yearMonth, files, manifest };
}
