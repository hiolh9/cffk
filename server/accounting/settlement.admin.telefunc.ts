import { desc } from "drizzle-orm";
import { telefuncAction } from "@/server/telefunc-action";
import { requireAdmin, requireAdminSecure } from "@/server/telefunc-context";
import { appError } from "@/lib/app-error";
import { fxMonthlyRate } from "@/database/drizzle/schema-settlement";
import {
  backfillAcctSalesFromPaidOrders,
  createAcctSettlement,
  exportAcctAdjustmentsCsv,
  exportAcctSalesCsv,
  exportAcctSettlementsCsv,
  listAcctAdjustments,
  listAcctSettlements,
  listUnsettledAcctSales,
  markAcctSaleRefundOrVoid,
} from "./settlement";
import { listZeroCogsSuccessSales } from "./zero-cogs";
import { syncPreviousMonthBnmRates, upsertFxRates } from "./fx";
import { writeAuditLog } from "./audit";
import { createAccountingAccount, createOwnerClearingTransfer, ensureSystemAccount, listAccountingAccounts, createPersonalPurchase, listPersonalPurchases, reimbursePersonalPurchase } from "./accounts";

export const onListAcctAccounts = telefuncAction(async () => {
  const { database } = requireAdmin();
  await ensureSystemAccount(database, "SYS-OWNER-CLEARING");
  await ensureSystemAccount(database, "SYS-OWNER-CAPITAL");
  await ensureSystemAccount(database, "SYS-SUPPLIER-PREPAID");
  const items = await listAccountingAccounts(database);
  return { items };
});

export const onCreateAcctAccount = telefuncAction(async (input: {
  accountType: "BANK" | "GATEWAY_CLEARING";
  accountName: string;
  providerKey?: string;
  openingBalanceMyr?: number;
  openingBalanceDate?: string;
  notes?: string;
}) => {
  const { database, adminUserId } = await requireAdminSecure();
  const openingBalanceDate = input.openingBalanceDate ? new Date(input.openingBalanceDate) : new Date();
  if (Number.isNaN(openingBalanceDate.getTime())) appError("DATE_INVALID");
  try {
    const result = await createAccountingAccount(database, { ...input, openingBalanceDate });
    await writeAuditLog(database, {
      actorUserId: adminUserId,
      action: "ACCT_ACCOUNT_CREATE",
      entityType: "acctAccount",
      entityId: result.accountId,
      after: result,
    });
    return result;
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "";
    if (message.startsWith("ACCOUNT_")) appError(message as never);
    throw cause;
  }
});


export const onCreateOwnerClearingTransfer = telefuncAction(async (input: {
  bankAccountId: string;
  amountMyr: number;
  transferDate: string;
  bankReference: string;
  notes?: string;
}) => {
  const { database, adminUserId } = await requireAdminSecure();
  const transferDate = new Date(input.transferDate);
  if (Number.isNaN(transferDate.getTime())) appError("DATE_INVALID");
  if (!Number.isFinite(input.amountMyr) || input.amountMyr <= 0) appError("VALIDATION_FAILED");
  if (!input.bankReference?.trim()) appError("VALIDATION_FAILED");
  const result = await createOwnerClearingTransfer(database, {
    bankAccountId: input.bankAccountId,
    amountMyr: input.amountMyr,
    transferDate,
    bankReference: input.bankReference,
    notes: input.notes,
    createdBy: adminUserId,
  });
  await writeAuditLog(database, {
    actorUserId: adminUserId,
    action: "OWNER_CLEARING_TRANSFER_CREATE",
    entityType: "acctJournalEntry",
    entityId: result.journalEntryId,
    after: result,
  });
  return result;
});

export const onListUnsettledAcctSales = telefuncAction(async () => {
  const { database } = requireAdmin();
  const items = await listUnsettledAcctSales(database);
  return {
    items: items.map((r) => ({
      orderId: r.orderId,
      transactionDate: r.transactionDate.toISOString(),
      originalCurrency: r.originalCurrency,
      originalAmount: r.originalAmount,
      transactionFxRate: r.transactionFxRate,
      revenueMyr: r.revenueMyr,
      cogsMyr: r.cogsMyr,
      productDesc: r.productDesc,
      gatewayProvider: r.gatewayProvider,
      status: r.status,
    })),
  };
});

export const onListAcctSettlements = telefuncAction(async () => {
  const { database } = requireAdmin();
  const items = await listAcctSettlements(database);
  return {
    items: items.map((r) => ({
      settlementId: r.settlementId,
      settlementDate: r.settlementDate.toISOString(),
      gatewayAccountId: r.gatewayAccountId,
      bankAccountId: r.bankAccountId,
      payoutReference: r.payoutReference,
      grossOrdersMyrTotal: r.grossOrdersMyrTotal,
      gatewayFeeMyr: r.gatewayFeeMyr,
      bankReceivedMyr: r.bankReceivedMyr,
      realisedFxGainLoss: r.realisedFxGainLoss,
      notes: r.notes,
    })),
  };
});

export const onListAcctAdjustments = telefuncAction(async () => {
  const { database } = requireAdmin();
  const items = await listAcctAdjustments(database);
  return {
    items: items.map((r) => ({
      id: r.id,
      orderId: r.orderId,
      settlementId: r.settlementId,
      type: r.type,
      revenueReversalMyr: r.revenueReversalMyr,
      bankImpactMyr: r.bankImpactMyr,
      note: r.note,
      createdAt: r.createdAt.toISOString(),
    })),
  };
});

export const onCreateAcctSettlement = telefuncAction(async (input: {
  settlementDate: string;
  bankReceivedMyr: number;
  gatewayFeeMyr: number;
  orderIds: string[];
  gatewayAccountId: string;
  bankAccountId: string;
  payoutReference?: string;
  notes?: string;
  settlementId?: string;
}) => {
  const { database, adminUserId } = await requireAdminSecure();
  const date = new Date(input.settlementDate);
  if (Number.isNaN(date.getTime())) appError("DATE_INVALID");
  if (!Array.isArray(input.orderIds) || !input.orderIds.length) appError("SETTLEMENT_NO_ORDERS");
  try {
    const result = await createAcctSettlement(database, {
      settlementId: input.settlementId,
      settlementDateMs: date.getTime(),
      bankReceivedMyr: Number(input.bankReceivedMyr),
      gatewayFeeMyr: Number(input.gatewayFeeMyr) || 0,
      orderIds: input.orderIds,
      gatewayAccountId: input.gatewayAccountId,
      bankAccountId: input.bankAccountId,
      payoutReference: input.payoutReference,
      createdBy: adminUserId,
      notes: input.notes,
    });
    await writeAuditLog(database, {
      actorUserId: adminUserId,
      action: "ACCT_SETTLEMENT_CREATE",
      entityType: "acctSettlement",
      entityId: result.settlementId,
      after: result,
    });
    return result;
  } catch (cause) {
    const msg = cause instanceof Error ? cause.message : "";
    if (msg.startsWith("SETTLEMENT_")) appError(msg.split(":")[0] as never);
    if (msg.startsWith("JOURNAL_")) appError(msg as never);
    throw cause;
  }
});

export const onMarkAcctSaleRefundOrVoid = telefuncAction(async (input: {
  orderId: string;
  type: "REFUND" | "VOID";
  revenueReversalMyr?: number;
  bankImpactMyr?: number;
  note?: string;
}) => {
  const { database, adminUserId } = await requireAdminSecure();
  if (!input.orderId?.trim()) appError("ACCT_SALE_NOT_FOUND");
  if (input.type !== "REFUND" && input.type !== "VOID") appError("ACCT_REFUND_AMOUNT_INVALID");
  try {
    const result = await markAcctSaleRefundOrVoid(database, {
      orderId: input.orderId,
      type: input.type,
      revenueReversalMyr: input.revenueReversalMyr,
      bankImpactMyr: input.bankImpactMyr,
      note: input.note,
      actorUserId: adminUserId,
    });
    await writeAuditLog(database, {
      actorUserId: adminUserId,
      action: input.type === "VOID" ? "ACCT_SALE_VOID" : "ACCT_SALE_REFUND",
      entityType: "acctSale",
      entityId: result.orderId,
      after: result,
    });
    return result;
  } catch (cause) {
    const msg = cause instanceof Error ? cause.message : "";
    if (
      msg === "ACCT_SALE_NOT_FOUND"
      || msg === "ACCT_SALE_ALREADY_CLOSED"
      || msg === "ACCT_REFUND_AMOUNT_INVALID"
      || msg === "ACCT_REFUND_BANK_ACCOUNT_REQUIRED"
    ) {
      appError(msg as never);
    }
    throw cause;
  }
});

export const onBackfillAcctSales = telefuncAction(async () => {
  const { database, adminUserId } = await requireAdminSecure();
  const result = await backfillAcctSalesFromPaidOrders(database, 500);
  await writeAuditLog(database, {
    actorUserId: adminUserId,
    action: "ACCT_SALE_BACKFILL",
    entityType: "acctSale",
    entityId: "batch",
    after: result,
  });
  return result;
});

export const onExportAcctSalesCsv = telefuncAction(async (input: { startDate: string; endDate: string }) => {
  const { database } = requireAdmin();
  const start = new Date(input.startDate);
  const end = new Date(input.endDate);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) appError("DATE_INVALID");
  const csv = await exportAcctSalesCsv(database, start.getTime(), end.getTime());
  return { csv };
});

export const onExportAcctSettlementsCsv = telefuncAction(async (input: { startDate: string; endDate: string }) => {
  const { database } = requireAdmin();
  const start = new Date(input.startDate);
  const end = new Date(input.endDate);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) appError("DATE_INVALID");
  const csv = await exportAcctSettlementsCsv(database, start.getTime(), end.getTime());
  return { csv };
});

export const onExportAcctAdjustmentsCsv = telefuncAction(async (input: { startDate: string; endDate: string }) => {
  const { database } = requireAdmin();
  const start = new Date(input.startDate);
  const end = new Date(input.endDate);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) appError("DATE_INVALID");
  const csv = await exportAcctAdjustmentsCsv(database, start.getTime(), end.getTime());
  return { csv };
});

export const onListFxRates = telefuncAction(async (input?: never) => {
  const { db } = requireAdmin();
  const items = await db.select().from(fxMonthlyRate).orderBy(desc(fxMonthlyRate.yearMonth)).limit(200);
  return {
    items: items.map((r) => ({
      yearMonth: r.yearMonth,
      currency: r.currency,
      rateToMyr: r.rateToMyr,
      source: r.source,
      fetchedAt: r.fetchedAt.toISOString(),
    })),
  };
});

export const onUpsertFxRates = telefuncAction(async (input: {
  yearMonth: string;
  rates: Record<string, number>;
  source?: string;
}) => {
  const { database, adminUserId } = await requireAdminSecure();
  if (!/^\d{4}-\d{2}$/.test(input.yearMonth)) appError("DATE_INVALID");
  await upsertFxRates(database, input.yearMonth, input.rates || {}, input.source || "MANUAL");
  await writeAuditLog(database, {
    actorUserId: adminUserId,
    action: "FX_RATE_UPSERT",
    entityType: "fxMonthlyRate",
    entityId: input.yearMonth,
    after: input.rates,
  });
  return { ok: true as const };
});

export const onSyncBnmFxRates = telefuncAction(async () => {
  const { database, adminUserId } = await requireAdminSecure();
  const result = await syncPreviousMonthBnmRates(database);
  await writeAuditLog(database, {
    actorUserId: adminUserId,
    action: "FX_RATE_BNM_SYNC",
    entityType: "fxMonthlyRate",
    entityId: result.yearMonth,
    after: result.rates,
  });
  return result;
});

/** 关月检查：当月 Success 且 COGS=0 的销售 */
export const onListZeroCogsSales = telefuncAction(async (input: { yearMonth: string }) => {
  const { database } = requireAdmin();
  if (!input?.yearMonth || !/^\d{4}-\d{2}$/.test(input.yearMonth.trim())) appError("DATE_INVALID");
  try {
    const items = await listZeroCogsSuccessSales(database, input.yearMonth.trim());
    return { yearMonth: input.yearMonth.trim(), count: items.length, items };
  } catch (cause) {
    const msg = cause instanceof Error ? cause.message : "";
    if (msg === "YEAR_MONTH_INVALID") appError("DATE_INVALID");
    throw cause;
  }
});


export const onListPersonalPurchases = telefuncAction(async () => {
  const { database } = requireAdmin();
  const items = await listPersonalPurchases(database);
  return { items: items.map((item) => ({
    ...item,
    purchaseDate: item.purchaseDate.toISOString(),
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
    reimbursedAt: item.reimbursedAt?.toISOString() ?? null,
  })) };
});

export const onCreatePersonalPurchase = telefuncAction(async (input: {
  orderReference: string;
  supplierName: string;
  supplierOrderRef?: string;
  purchaseDate: string;
  currency: string;
  originalAmount: number;
  /** Actual MYR amount debited, including any fee. */
  amountMyr: number;
  paymentFeeMyr?: number;
  /** Legacy clients may still send this; the server derives the effective goods FX rate. */
  exchangeRateToMyr?: number;
  paymentChannel?: string;
  invoiceRef?: string;
  receiptUrl?: string;
  notes?: string;
  isTaxDeductible: boolean;
  paidBy?: "OWNER" | "OWNER_CLEARING" | "OWNER_CAPITAL" | "BUSINESS";
  bankAccountId?: string;
}) => {
  const { database, adminUserId } = await requireAdminSecure();
  const purchaseDate = new Date(input.purchaseDate);
  if (Number.isNaN(purchaseDate.getTime())) appError("DATE_INVALID");
  try {
    const result = await createPersonalPurchase(database, { ...input, purchaseDate, createdBy: adminUserId });
    await writeAuditLog(database, {
      actorUserId: adminUserId,
      action: "ACCT_PERSONAL_PURCHASE_CREATE",
      entityType: "acctPersonalPurchase",
      entityId: result.purchaseId,
      after: result,
    });
    return result;
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "";
    if (message.startsWith("PERSONAL_PURCHASE_") || message.startsWith("JOURNAL_")) appError(message as never);
    throw cause;
  }
});

export const onReimbursePersonalPurchase = telefuncAction(async (input: {
  purchaseId: string;
  bankAccountId: string;
  amountMyr: number;
  reimbursementDate: string;
  reference: string;
}) => {
  const { database, adminUserId } = await requireAdminSecure();
  const reimbursementDate = new Date(input.reimbursementDate);
  if (Number.isNaN(reimbursementDate.getTime())) appError("DATE_INVALID");
  if (!input.reference?.trim()) appError("VALIDATION_FAILED");
  try {
    const result = await reimbursePersonalPurchase(database, { ...input, reimbursementDate, createdBy: adminUserId });
    await writeAuditLog(database, {
      actorUserId: adminUserId,
      action: "ACCT_PERSONAL_PURCHASE_REIMBURSE",
      entityType: "acctPersonalPurchase",
      entityId: input.purchaseId,
      after: result,
    });
    return result;
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "";
    if (message.startsWith("PERSONAL_PURCHASE_") || message.startsWith("JOURNAL_")) appError(message as never);
    throw cause;
  }
});
