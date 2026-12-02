import { and, desc, eq, inArray, isNull, ne, notInArray, or, sql } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { order } from "@/database/drizzle/schema";
import {
  acctAccount,
  acctAdjustment,
  acctJournalEntry,
  acctJournalLine,
  acctSale,
  acctSettlement,
  acctSettlementOrder,
} from "@/database/drizzle/schema-settlement";
import { resolveTransactionFxRate, round2 } from "./fx";
import { ensureGatewayClearingAccount, ensureSystemAccount, recordPaidSaleJournal } from "./accounts";

export type AcctSaleStatus = "Success" | "Refunded" | "Voided";

export function computeSettlementTotals(input: {
  revenuesMyr: number[];
  bankReceivedMyr: number;
  gatewayFeeMyr: number;
}) {
  const gross = round2(input.revenuesMyr.reduce((s, n) => s + Number(n || 0), 0));
  const fee = round2(Number(input.gatewayFeeMyr) || 0);
  const bank = round2(Number(input.bankReceivedMyr) || 0);
  if (bank <= 0 || fee < 0) throw new Error("SETTLEMENT_AMOUNT_INVALID");
  const realisedFxGainLoss = round2(bank + fee - gross);
  return { grossOrdersMyrTotal: gross, gatewayFeeMyr: fee, bankReceivedMyr: bank, realisedFxGainLoss };
}

function majorFromCents(cents: number, currency: string): number {
  const ccy = currency.toUpperCase();
  const decimals = ccy === "JPY" ? 0 : 2;
  return decimals === 0 ? cents : cents / 100;
}

export function computeRefundRevenueReversalMyr(input: {
  saleRevenueMyr: number;
  originalAmount: number;
  alreadyRefundedMyr: number;
  refundAmountMajor: number;
  isFull: boolean;
}) {
  const revenue = round2(Number(input.saleRevenueMyr));
  const originalAmount = Number(input.originalAmount);
  const alreadyRefunded = round2(Number(input.alreadyRefundedMyr));
  const refundAmount = Number(input.refundAmountMajor);
  const remaining = round2(revenue - alreadyRefunded);
  if (
    !Number.isFinite(revenue) || revenue <= 0 ||
    !Number.isFinite(originalAmount) || originalAmount <= 0 ||
    !Number.isFinite(alreadyRefunded) || alreadyRefunded < 0 ||
    !Number.isFinite(refundAmount) || refundAmount <= 0 ||
    remaining <= 0
  ) throw new Error("ACCT_REFUND_AMOUNT_INVALID");
  if (input.isFull) return remaining;
  const reversal = round2(revenue * refundAmount / originalAmount);
  if (reversal <= 0 || reversal > remaining + 0.009) throw new Error("ACCT_REFUND_AMOUNT_INVALID");
  return Math.min(remaining, reversal);
}

export function computePaidRevenueMyr(amountMinor: number, currency: string, rateToMyr: number): number {
  if (!Number.isFinite(amountMinor) || amountMinor < 0) throw new Error("ACCOUNTING_AMOUNT_INVALID");
  if (!Number.isFinite(rateToMyr) || rateToMyr <= 0) throw new Error("ACCOUNTING_FX_RATE_INVALID");
  return round2(majorFromCents(amountMinor, currency) * rateToMyr);
}

function csv(value: string) {
  if (/[",\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

/**
 * After business order is PAID: lock accounting revenue at monthly avg FX.
 * Idempotent on orderId.
 */
export async function recordAcctSaleFromPaidOrder(database: D1Database, sourceOrderPk: number) {
  const db = createDrizzleDb(database);
  const [row] = await db
    .select({
      id: order.id,
      orderNo: order.orderNo,
      invoiceNo: order.invoiceNo,
      paidAt: order.paidAt,
      createdAt: order.createdAt,
      amount: order.amount,
      originalAmount: order.originalAmount,
      currency: order.currency,
      productNameSnapshot: order.productNameSnapshot,
      productSkuNameSnapshot: order.productSkuNameSnapshot,
      contactEmailNormalized: order.contactEmailNormalized,
      ownerUserId: order.ownerUserId,
      paymentProvider: order.paymentProvider,
      paymentMethodKind: order.paymentMethodKind,
      depositBankAccountId: order.depositBankAccountId,
      paymentStatus: order.paymentStatus,
      cogsAmountMyrCents: order.cogsAmountMyrCents,
    })
    .from(order)
    .where(eq(order.id, sourceOrderPk))
    .limit(1);

  if (!row || row.paymentStatus !== "PAID") return null;

  const orderId = (row.invoiceNo || row.orderNo).trim();
  if (!orderId) return null;

  const [existing] = await db.select().from(acctSale).where(eq(acctSale.orderId, orderId)).limit(1);
  const currency = (row.currency || "MYR").toUpperCase();
  if (existing) {
    // Repair legacy acctSale rows that booked the undiscounted list price.
    // The source order's amount is the actual amount captured after discount.
    const paidAmount = majorFromCents(row.amount, currency);
    const lockedRate = Number(existing.transactionFxRate);
    const correctedRevenueMyr = computePaidRevenueMyr(row.amount, currency, lockedRate);
    if (
      Math.abs(Number(existing.originalAmount) - paidAmount) > 0.001 ||
      Math.abs(Number(existing.revenueMyr) - correctedRevenueMyr) > 0.001
    ) {
      await db.update(acctSale).set({
        originalAmount: paidAmount,
        originalCurrency: currency,
        revenueMyr: correctedRevenueMyr,
        updatedAt: new Date(),
      }).where(eq(acctSale.orderId, orderId));
    }
    await recordPaidSaleJournal(database, {
      orderId,
      gatewayProvider: existing.gatewayProvider,
      transactionDate: existing.transactionDate,
      revenueMyr: correctedRevenueMyr,
      directBankAccountId: row.paymentMethodKind === "DIRECT_TRANSFER" ? row.depositBankAccountId : null,
    });
    return { orderId, already: true as const, revenueMyr: correctedRevenueMyr };
  }


  // `order.amount` is the amount actually charged after discounts. `originalAmount`
  // is the pre-discount list price and must never be treated as cash collected.
  const paidAmountMinor = row.amount;
  const originalAmount = majorFromCents(paidAmountMinor, currency);
  const txMs = (row.paidAt ?? row.createdAt).getTime();

  let rate = 1;
  try {
    const resolved = await resolveTransactionFxRate(database, currency, txMs);
    rate = resolved.rate;
  } catch {
    // Never silently book a foreign-currency sale at 1:1 when the FX rate is missing.
    if (currency !== "MYR") throw new Error(`ACCOUNTING_FX_RATE_MISSING:${currency}`);
  }

  const revenueMyr = computePaidRevenueMyr(paidAmountMinor, currency, rate);
  const cogsMyr = round2((row.cogsAmountMyrCents ?? 0) / 100);
  const productDesc =
    [row.productNameSnapshot, row.productSkuNameSnapshot].filter(Boolean).join(" / ") || "Digital product";
  const now = new Date();

  await db.insert(acctSale).values({
    orderId,
    sourceOrderPk: row.id,
    transactionDate: new Date(txMs),
    customerId: row.ownerUserId || row.contactEmailNormalized || null,
    productDesc,
    originalCurrency: currency,
    originalAmount,
    transactionFxRate: rate,
    revenueMyr,
    cogsMyr,
    status: "Success",
    gatewayProvider: row.paymentProvider,
    gatewayRef: null,
    refundMyr: 0,
    createdAt: now,
    updatedAt: now,
  });

  await recordPaidSaleJournal(database, {
    orderId,
    gatewayProvider: row.paymentProvider,
    transactionDate: new Date(txMs),
    revenueMyr,
    directBankAccountId: row.paymentMethodKind === "DIRECT_TRANSFER" ? row.depositBankAccountId : null,
  });

  return { orderId, revenueMyr, rate, already: false as const };
}

/** Backfill acctSale for all PAID business orders missing a ledger row */
export async function backfillAcctSalesFromPaidOrders(database: D1Database, limit = 500) {
  const db = createDrizzleDb(database);
  const paid = await db
    .select({ id: order.id })
    .from(order)
    .where(eq(order.paymentStatus, "PAID"))
    .orderBy(desc(order.paidAt), desc(order.id))
    .limit(limit);

  let created = 0;
  let skipped = 0;
  let failed = 0;
  for (const row of paid) {
    try {
      const result = await recordAcctSaleFromPaidOrder(database, row.id);
      if (!result) failed += 1;
      else if (result.already) skipped += 1;
      else created += 1;
    } catch {
      failed += 1;
    }
  }
  return { scanned: paid.length, created, skipped, failed };
}

export async function createAcctSettlement(
  database: D1Database,
  input: {
    settlementId?: string;
    settlementDateMs: number;
    bankReceivedMyr: number;
    gatewayFeeMyr: number;
    orderIds: string[];
    gatewayAccountId: string;
    bankAccountId: string;
    payoutReference?: string | null;
    createdBy?: string | null;
    notes?: string | null;
  },
) {
  const db = createDrizzleDb(database);
  const orderIds = [...new Set(input.orderIds.map((id) => id.trim()).filter(Boolean))];
  if (!orderIds.length) throw new Error("SETTLEMENT_NO_ORDERS");

  const sales = await db.select().from(acctSale).where(inArray(acctSale.orderId, orderIds));
  if (sales.length !== orderIds.length) throw new Error("SETTLEMENT_ORDER_MISSING");
  for (const s of sales) {
    if (s.status !== "Success") throw new Error(`SETTLEMENT_ORDER_NOT_SUCCESS:${s.orderId}`);
  }
  const gatewayAccountId = input.gatewayAccountId.trim();
  const bankAccountId = input.bankAccountId.trim();
  const [gatewayAccount] = await db.select().from(acctAccount).where(eq(acctAccount.accountId, gatewayAccountId)).limit(1);
  const [bankAccount] = await db.select().from(acctAccount).where(eq(acctAccount.accountId, bankAccountId)).limit(1);
  if (!gatewayAccount || gatewayAccount.accountType !== "GATEWAY_CLEARING" || !gatewayAccount.isActive) {
    throw new Error("SETTLEMENT_GATEWAY_ACCOUNT_INVALID");
  }
  if (!bankAccount || bankAccount.accountType !== "BANK" || !bankAccount.isActive) {
    throw new Error("SETTLEMENT_BANK_ACCOUNT_INVALID");
  }
  const saleProviders = new Set(sales.map((sale) => (sale.gatewayProvider || "UNKNOWN").trim().toUpperCase()));
  if (saleProviders.size !== 1 || !saleProviders.has((gatewayAccount.providerKey || "").trim().toUpperCase())) {
    throw new Error("SETTLEMENT_GATEWAY_ACCOUNT_MISMATCH");
  }

  const linked = await db
    .select({ orderId: acctSettlementOrder.orderId })
    .from(acctSettlementOrder)
    .where(inArray(acctSettlementOrder.orderId, orderIds));
  if (linked.length) throw new Error(`SETTLEMENT_ORDER_ALREADY_LINKED:${linked.map((l) => l.orderId).join(",")}`);

  // Partial refunds recorded before payout have already reduced gateway clearing.
  // Only the remaining net receivable is included in this payout's clearing amount.
  const totals = computeSettlementTotals({
    revenuesMyr: sales.map((sale) => round2(Number(sale.revenueMyr) - Number(sale.refundMyr ?? 0))),
    bankReceivedMyr: input.bankReceivedMyr,
    gatewayFeeMyr: input.gatewayFeeMyr,
  });

  const settlementId =
    input.settlementId?.trim()
    || `SET-${new Date(input.settlementDateMs).toISOString().slice(0, 7).replace("-", "")}-${String(Date.now()).slice(-4)}`;

  const now = new Date();
  const [gatewayFeeAccountId, fxGainAccountId, fxLossAccountId] = await Promise.all([
    ensureSystemAccount(database, "SYS-GATEWAY-FEE"),
    ensureSystemAccount(database, "SYS-FX-GAIN"),
    ensureSystemAccount(database, "SYS-FX-LOSS"),
  ]);

  const journalEntryId = `JRN-SET-${settlementId}`;
  const payoutRef = input.payoutReference?.trim() || settlementId;
  const journalLines = [
    { accountId: bankAccountId, debitMyr: totals.bankReceivedMyr, memo: "Net payout received by bank" },
    ...(totals.gatewayFeeMyr > 0 ? [{ accountId: gatewayFeeAccountId, debitMyr: totals.gatewayFeeMyr, memo: "Gateway processing fee" }] : []),
    { accountId: gatewayAccountId, creditMyr: totals.grossOrdersMyrTotal, memo: "Clear settled customer receipts" },
    ...(totals.realisedFxGainLoss > 0
      ? [{ accountId: fxGainAccountId, creditMyr: totals.realisedFxGainLoss, memo: "Settlement FX gain" }]
      : totals.realisedFxGainLoss < 0
        ? [{ accountId: fxLossAccountId, debitMyr: Math.abs(totals.realisedFxGainLoss), memo: "Settlement FX loss" }]
        : []),
  ];
  const debitTotal = round2(journalLines.reduce((sum, line) => sum + (line.debitMyr ?? 0), 0));
  const creditTotal = round2(journalLines.reduce((sum, line) => sum + (line.creditMyr ?? 0), 0));
  if (Math.abs(debitTotal - creditTotal) > 0.009) throw new Error("JOURNAL_NOT_BALANCED");

  const statements = [
    database.prepare(
      "INSERT INTO acctSettlement (settlementId, settlementDate, gatewayAccountId, bankAccountId, payoutReference, grossOrdersMyrTotal, gatewayFeeMyr, bankReceivedMyr, realisedFxGainLoss, notes, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(
      settlementId, input.settlementDateMs, gatewayAccountId, bankAccountId, payoutRef === settlementId ? null : payoutRef,
      totals.grossOrdersMyrTotal, totals.gatewayFeeMyr, totals.bankReceivedMyr, totals.realisedFxGainLoss,
      input.notes?.trim() || null, now.getTime(), now.getTime(),
    ),
    ...orderIds.map((orderId) => database.prepare(
      "INSERT INTO acctSettlementOrder (settlementId, orderId) VALUES (?, ?)",
    ).bind(settlementId, orderId)),
    database.prepare(
      "INSERT INTO acctJournalEntry (entryId, entryDate, sourceType, sourceId, description, createdAt, createdBy) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).bind(journalEntryId, input.settlementDateMs, "GATEWAY_PAYOUT", settlementId, `Gateway payout ${payoutRef}`, now.getTime(), input.createdBy ?? null),
    ...journalLines.map((line) => database.prepare(
      "INSERT INTO acctJournalLine (entryId, accountId, debitMyr, creditMyr, memo) VALUES (?, ?, ?, ?, ?)",
    ).bind(journalEntryId, line.accountId, line.debitMyr ?? 0, line.creditMyr ?? 0, line.memo)),
  ];
  await database.batch(statements);

  return { settlementId, ...totals };
}

/**
 * Refund or void an accounting sale.
 * - Not yet settled: status → Refunded/Voided; excluded from future settlements.
 * - Already settled: also write acctAdjustment (revenue reversal + optional bank outflow).
 * Never deletes historical settlement rows (audit-safe).
 */
export async function markAcctSaleRefundOrVoid(
  database: D1Database,
  input: {
    orderId: string;
    type: "REFUND" | "VOID";
    /** Defaults to full revenueMyr */
    revenueReversalMyr?: number;
    /** Cash returned to customer / clawed by gateway (MYR). Default = revenue reversal. */
    bankImpactMyr?: number;
    note?: string | null;
    actorUserId?: string | null;
  },
) {
  const db = createDrizzleDb(database);
  const orderId = input.orderId.trim();
  const [sale] = await db.select().from(acctSale).where(eq(acctSale.orderId, orderId)).limit(1);
  if (!sale) throw new Error("ACCT_SALE_NOT_FOUND");
  const existingRefundMyr = round2(Number(sale.refundMyr ?? 0));
  if (
    sale.status !== "Success" &&
    !(input.type === "REFUND" && sale.status === "Refunded")
  ) throw new Error("ACCT_SALE_ALREADY_CLOSED");
  if (input.type === "VOID" && existingRefundMyr > 0) {
    throw new Error("ACCT_SALE_ALREADY_CLOSED");
  }

  const remainingRevenueMyr = round2(Number(sale.revenueMyr) - existingRefundMyr);
  const reversal = round2(
    input.revenueReversalMyr != null ? Number(input.revenueReversalMyr) : remainingRevenueMyr,
  );
  if (reversal <= 0 || reversal > remainingRevenueMyr + 0.001) throw new Error("ACCT_REFUND_AMOUNT_INVALID");
  const cumulativeRefundMyr = round2(existingRefundMyr + reversal);

  const bankImpact = round2(
    input.bankImpactMyr != null ? Number(input.bankImpactMyr) : reversal,
  );
  if (bankImpact < 0) throw new Error("ACCT_REFUND_AMOUNT_INVALID");

  if (reversal <= 0) throw new Error("ACCT_REFUND_AMOUNT_INVALID");

  const [link] = await db
    .select({
      settlementId: acctSettlementOrder.settlementId,
      gatewayAccountId: acctSettlement.gatewayAccountId,
      bankAccountId: acctSettlement.bankAccountId,
    })
    .from(acctSettlementOrder)
    .leftJoin(acctSettlement, eq(acctSettlement.settlementId, acctSettlementOrder.settlementId))
    .where(eq(acctSettlementOrder.orderId, orderId))
    .limit(1);

  const now = new Date();
  const status = input.type === "VOID" ? "Voided" : cumulativeRefundMyr >= Number(sale.revenueMyr) - 0.009 ? "Refunded" : "Success";
  const saleRevenueAccountId = await ensureSystemAccount(database, "SYS-SALES-REVENUE");
  const fxLossAccountId = await ensureSystemAccount(database, "SYS-FX-LOSS");
  const gatewayAccountId = link?.gatewayAccountId
    || await ensureGatewayClearingAccount(database, sale.gatewayProvider || "UNKNOWN");
  const [originalReceipt] = await db
    .select({
      accountId: acctJournalLine.accountId,
      accountType: acctAccount.accountType,
    })
    .from(acctJournalLine)
    .innerJoin(acctJournalEntry, eq(acctJournalEntry.entryId, acctJournalLine.entryId))
    .innerJoin(acctAccount, eq(acctAccount.accountId, acctJournalLine.accountId))
    .where(and(
      eq(acctJournalEntry.sourceType, "PAID_SALE"),
      eq(acctJournalEntry.sourceId, orderId),
      sql`${acctJournalLine.debitMyr} > 0`,
    ))
    .limit(1);

  const journalLines: Array<{ accountId: string; debitMyr?: number; creditMyr?: number; memo: string }> = [
    { accountId: saleRevenueAccountId, debitMyr: reversal, memo: `${input.type} revenue reversal for ${orderId}` },
  ];

  if (!link?.settlementId) {
    // A direct bank transfer is already in the bank; a gateway receipt is still
    // in clearing until payout. Reverse the exact account used by the original sale.
    const receivingAccountId = originalReceipt?.accountType === "BANK"
      ? originalReceipt.accountId
      : gatewayAccountId;
    journalLines.push({
      accountId: receivingAccountId,
      creditMyr: reversal,
      memo: originalReceipt?.accountType === "BANK" ? "Refund from original receiving bank" : "Reduce gateway clearing for refund before payout",
    });
  } else if (bankImpact <= reversal) {
    if (bankImpact > 0 && link.bankAccountId) {
      journalLines.push({ accountId: link.bankAccountId, creditMyr: bankImpact, memo: "Customer refund / gateway clawback from bank" });
    } else if (bankImpact > 0) {
      journalLines.push({ accountId: gatewayAccountId, creditMyr: bankImpact, memo: "Gateway refund offset" });
    }
    const clearingOffset = round2(reversal - bankImpact);
    if (clearingOffset > 0) {
      journalLines.push({ accountId: gatewayAccountId, creditMyr: clearingOffset, memo: "Refund offset against gateway clearing" });
    }
  } else {
    if (!link.bankAccountId) throw new Error("ACCT_REFUND_BANK_ACCOUNT_REQUIRED");
    journalLines.push({ accountId: fxLossAccountId, debitMyr: round2(bankImpact - reversal), memo: "Additional FX / refund loss" });
    journalLines.push({ accountId: link.bankAccountId, creditMyr: bankImpact, memo: "Customer refund / gateway clawback from bank" });
  }

  const adjustmentId = `ADJ-${orderId}-${now.getTime()}`;
  const journalEntryId = `JRN-REFUND-${orderId}-${now.getTime()}`;
  const statements = [
    database.prepare(
      "UPDATE acctSale SET status = ?, refundedAt = ?, refundMyr = ?, refundNote = ?, updatedAt = ? WHERE orderId = ? AND status = ? AND COALESCE(refundMyr, 0) = ? AND COALESCE(refundMyr, 0) + ? <= revenueMyr",
    ).bind(status, now.getTime(), cumulativeRefundMyr, input.note?.trim() || null, now.getTime(), orderId, sale.status, existingRefundMyr, reversal),
    database.prepare(
      "INSERT INTO acctAdjustment (orderId, settlementId, type, revenueReversalMyr, bankImpactMyr, note, createdAt, createdBy) SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() = 1",
    ).bind(orderId, link?.settlementId ?? null, input.type, reversal, bankImpact, input.note?.trim() || null, now.getTime(), input.actorUserId ?? null),
    database.prepare(
      "INSERT INTO acctJournalEntry (entryId, entryDate, sourceType, sourceId, description, createdAt, createdBy) SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM acctAdjustment WHERE orderId = ? AND createdAt = ? AND type = ?)",
    ).bind(journalEntryId, now.getTime(), "SALE_REFUND", adjustmentId, `${input.type} for ${orderId}`, now.getTime(), input.actorUserId ?? null, orderId, now.getTime(), input.type),
    ...journalLines.map((line) => database.prepare(
      "INSERT INTO acctJournalLine (entryId, accountId, debitMyr, creditMyr, memo) SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM acctJournalEntry WHERE entryId = ?)",
    ).bind(journalEntryId, line.accountId, line.debitMyr ?? 0, line.creditMyr ?? 0, line.memo, journalEntryId)),
  ];
  const result = await database.batch(statements);
  const updateResult = result[0];
  if (updateResult?.meta && typeof updateResult.meta.changes === "number" && updateResult.meta.changes !== 1) {
    throw new Error("ACCT_SALE_ALREADY_CLOSED");
  }

  return {
    orderId,
    status,
    revenueReversalMyr: reversal,
    totalRefundMyr: cumulativeRefundMyr,
    remainingRevenueMyr: round2(Number(sale.revenueMyr) - cumulativeRefundMyr),
    bankImpactMyr: bankImpact,
    wasSettled: Boolean(link?.settlementId),
    settlementId: link?.settlementId ?? null,
  };
}

export async function listUnsettledAcctSales(database: D1Database, limit = 200) {
  const db = createDrizzleDb(database);
  const settled = await db.select({ orderId: acctSettlementOrder.orderId }).from(acctSettlementOrder);
  const settledIds = settled.map((s) => s.orderId);
  return db
    .select({ sale: acctSale })
    .from(acctSale)
    .leftJoin(order, eq(order.id, acctSale.sourceOrderPk))
    .where(
      and(
        eq(acctSale.status, "Success"),
        // New direct-transfer sales are posted straight to the bank, not to a gateway clearing account.
        or(ne(order.paymentMethodKind, "DIRECT_TRANSFER"), isNull(order.depositBankAccountId)),
        settledIds.length ? notInArray(acctSale.orderId, settledIds) : sql`1=1`,
      ),
    )
    .orderBy(desc(acctSale.transactionDate))
    .limit(limit)
    .then((rows) => rows.map((row) => row.sale));
}

export async function listAcctSettlements(database: D1Database, limit = 100) {
  const db = createDrizzleDb(database);
  return db.select().from(acctSettlement).orderBy(desc(acctSettlement.settlementDate)).limit(limit);
}

export async function listAcctAdjustments(database: D1Database, limit = 100) {
  const db = createDrizzleDb(database);
  return db.select().from(acctAdjustment).orderBy(desc(acctAdjustment.createdAt)).limit(limit);
}

export async function exportAcctSalesCsv(database: D1Database, fromMs: number, toMs: number) {
  const db = createDrizzleDb(database);
  const rows = await db
    .select()
    .from(acctSale)
    .where(
      and(
        sql`${acctSale.transactionDate} >= ${new Date(fromMs)}`,
        sql`${acctSale.transactionDate} < ${new Date(toMs)}`,
      ),
    )
    .orderBy(acctSale.transactionDate);

  const header = [
    "Order_ID",
    "Transaction_Date",
    "Customer_ID",
    "Product_Desc",
    "Original_Currency",
    "Original_Amount",
    "Transaction_FX_Rate",
    "Revenue_MYR",
    "COGS_MYR",
    "Status",
    "Refund_MYR",
    "Refunded_At",
  ];
  const lines = [header.join(",")];
  for (const r of rows) {
    lines.push(
      [
        csv(r.orderId),
        csv(r.transactionDate.toISOString()),
        csv(r.customerId ?? ""),
        csv(r.productDesc),
        csv(r.originalCurrency),
        String(r.originalAmount),
        String(r.transactionFxRate),
        String(r.revenueMyr),
        String(r.cogsMyr),
        csv(r.status),
        String(r.refundMyr ?? 0),
        csv(r.refundedAt ? r.refundedAt.toISOString() : ""),
      ].join(","),
    );
  }
  return lines.join("\n");
}

export async function exportAcctSettlementsCsv(database: D1Database, fromMs: number, toMs: number) {
  const db = createDrizzleDb(database);
  const rows = await db
    .select()
    .from(acctSettlement)
    .where(
      and(
        sql`${acctSettlement.settlementDate} >= ${new Date(fromMs)}`,
        sql`${acctSettlement.settlementDate} < ${new Date(toMs)}`,
      ),
    )
    .orderBy(acctSettlement.settlementDate);

  const header = [
    "Settlement_ID",
    "Settlement_Date",
    "Gross_Orders_MYR_Total",
    "Gateway_Fee_MYR",
    "Bank_Received_MYR",
    "Realised_FX_Gain_Loss",
    "Notes",
  ];
  const lines = [header.join(",")];
  for (const r of rows) {
    lines.push(
      [
        csv(r.settlementId),
        csv(r.settlementDate.toISOString().slice(0, 10)),
        String(r.grossOrdersMyrTotal),
        String(r.gatewayFeeMyr),
        String(r.bankReceivedMyr),
        String(r.realisedFxGainLoss),
        csv(r.notes ?? ""),
      ].join(","),
    );
  }
  return lines.join("\n");
}

export async function exportAcctAdjustmentsCsv(database: D1Database, fromMs: number, toMs: number) {
  const db = createDrizzleDb(database);
  const rows = await db
    .select()
    .from(acctAdjustment)
    .where(
      and(
        sql`${acctAdjustment.createdAt} >= ${new Date(fromMs)}`,
        sql`${acctAdjustment.createdAt} < ${new Date(toMs)}`,
      ),
    )
    .orderBy(acctAdjustment.createdAt);

  const header = [
    "ID",
    "Order_ID",
    "Settlement_ID",
    "Type",
    "Revenue_Reversal_MYR",
    "Bank_Impact_MYR",
    "Note",
    "Created_At",
  ];
  const lines = [header.join(",")];
  for (const r of rows) {
    lines.push(
      [
        String(r.id),
        csv(r.orderId),
        csv(r.settlementId ?? ""),
        csv(r.type),
        String(r.revenueReversalMyr),
        String(r.bankImpactMyr),
        csv(r.note ?? ""),
        csv(r.createdAt.toISOString()),
      ].join(","),
    );
  }
  return lines.join("\n");
}
