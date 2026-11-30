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
  repairHistoricalAcctSales,
} from "./settlement";
import { listZeroCogsSuccessSales } from "./zero-cogs";
import { syncPreviousMonthBnmRates, upsertFxRates } from "./fx";
import { writeAuditLog } from "./audit";
import { createAccountTransfer, createFinancialAccount, listFinancialAccounts, listGatewayProviderKeys } from "./accounts";
import { parseMalaysiaBusinessDate } from "./date";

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
      paymentMethodKind: r.paymentMethodKind === "DIRECT_TRANSFER" || !r.gatewayProvider ? "DIRECT_TRANSFER" : "GATEWAY",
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
      grossOrdersMyrTotal: r.grossOrdersMyrTotal,
      gatewayFeeMyr: r.gatewayFeeMyr,
      bankReceivedMyr: r.bankReceivedMyr,
      realisedFxGainLoss: r.realisedFxGainLoss,
      gatewayAccountId: r.gatewayAccountId,
      bankAccountId: r.bankAccountId,
      payoutReference: r.payoutReference,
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
  gatewayAccountId?: string | null;
  bankAccountId: string;
  payoutReference?: string;
  orderIds: string[];
  notes?: string;
  settlementId?: string;
}) => {
  const { database, adminUserId } = await requireAdminSecure();
  const date = parseMalaysiaBusinessDate(input.settlementDate);
  if (Number.isNaN(date.getTime())) appError("DATE_INVALID");
  if (!Array.isArray(input.orderIds) || !input.orderIds.length) appError("SETTLEMENT_NO_ORDERS");
  try {
    const result = await createAcctSettlement(database, {
      settlementId: input.settlementId,
      settlementDateMs: date.getTime(),
      bankReceivedMyr: Number(input.bankReceivedMyr),
      gatewayFeeMyr: Number(input.gatewayFeeMyr) || 0,
      gatewayAccountId: input.gatewayAccountId,
      bankAccountId: input.bankAccountId,
      payoutReference: input.payoutReference,
      orderIds: input.orderIds,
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
    throw cause;
  }
});


export const onListAcctFinancialAccounts = telefuncAction(async () => {
  const { database } = requireAdmin();
  const [items, providerKeys] = await Promise.all([
    listFinancialAccounts(database),
    listGatewayProviderKeys(database),
  ]);
  return { items, providerKeys };
});

export const onCreateAcctFinancialAccount = telefuncAction(async (input: {
  accountType: "GATEWAY" | "BANK";
  name: string;
  providerKey?: string;
  currency?: string;
  openingBalanceMyr?: number;
  openingBalanceDate: string;
}) => {
  const { database, adminUserId } = await requireAdminSecure();
  const openingDate = parseMalaysiaBusinessDate(input.openingBalanceDate);
  if (Number.isNaN(openingDate.getTime())) appError("DATE_INVALID");
  try {
    const result = await createFinancialAccount(database, {
      accountType: input.accountType,
      name: input.name,
      providerKey: input.providerKey,
      currency: input.currency,
      openingBalanceMyr: Number(input.openingBalanceMyr ?? 0),
      openingBalanceDateMs: openingDate.getTime(),
      actorUserId: adminUserId,
    });
    await writeAuditLog(database, {
      actorUserId: adminUserId,
      action: "ACCT_FINANCIAL_ACCOUNT_CREATE",
      entityType: "acctFinancialAccount",
      entityId: result.accountId,
      after: result,
    });
    return result;
  } catch (cause) {
    const msg = cause instanceof Error ? cause.message : "";
    if (msg.startsWith("FINANCIAL_ACCOUNT_")) appError("VALIDATION_FAILED");
    throw cause;
  }
});

export const onCreateAcctAccountTransfer = telefuncAction(async (input: {
  transferDate: string;
  fromAccountId: string;
  toAccountId: string;
  amountMyr: number;
  reference?: string;
  notes?: string;
}) => {
  const { database, adminUserId } = await requireAdminSecure();
  const date = parseMalaysiaBusinessDate(input.transferDate);
  if (Number.isNaN(date.getTime())) appError("DATE_INVALID");
  try {
    const result = await createAccountTransfer(database, {
      transferDateMs: date.getTime(),
      fromAccountId: input.fromAccountId,
      toAccountId: input.toAccountId,
      amountMyr: Number(input.amountMyr),
      reference: input.reference,
      notes: input.notes,
      actorUserId: adminUserId,
    });
    await writeAuditLog(database, {
      actorUserId: adminUserId,
      action: "ACCT_ACCOUNT_TRANSFER",
      entityType: "acctAccountTransfer",
      entityId: result.transferId,
      after: result,
    });
    return result;
  } catch (cause) {
    const msg = cause instanceof Error ? cause.message : "";
    if (msg.startsWith("ACCOUNT_TRANSFER_")) appError("VALIDATION_FAILED");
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
    ) {
      appError(msg as never);
    }
    throw cause;
  }
});


export const onRepairHistoricalAcctSales = telefuncAction(async () => {
  const { database, adminUserId } = await requireAdminSecure();
  const result = await repairHistoricalAcctSales(database);
  await writeAuditLog(database, {
    actorUserId: adminUserId,
    action: "ACCT_HISTORICAL_SALES_REPAIR",
    entityType: "acctSale",
    entityId: "all-linked-orders",
    after: result,
  });
  return result;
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
