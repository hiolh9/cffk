import { and, desc, eq, inArray, notInArray, sql } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { order } from "@/database/drizzle/schema";
import {
  acctAdjustment,
  acctFinancialAccount,
  acctSale,
  acctSettlement,
  acctSettlementOrder,
} from "@/database/drizzle/schema-settlement";
import { resolveTransactionFxRate, round2 } from "./fx";

export type AcctSaleStatus = "Success" | "Refunded" | "Voided";

export function computeSettlementTotals(input: {
  revenuesMyr: number[];
  bankReceivedMyr: number;
  gatewayFeeMyr: number;
}) {
  const gross = round2(input.revenuesMyr.reduce((s, n) => s + Number(n || 0), 0));
  const fee = round2(Number(input.gatewayFeeMyr) || 0);
  const bank = round2(Number(input.bankReceivedMyr) || 0);
  if (bank < 0 || fee < 0) throw new Error("SETTLEMENT_AMOUNT_INVALID");
  const realisedFxGainLoss = round2(bank + fee - gross);
  return { grossOrdersMyrTotal: gross, gatewayFeeMyr: fee, bankReceivedMyr: bank, realisedFxGainLoss };
}

function majorFromCents(cents: number, currency: string): number {
  const ccy = currency.toUpperCase();
  const decimals = ccy === "JPY" ? 0 : 2;
  return decimals === 0 ? cents : cents / 100;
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
      discountAmount: order.discountAmount,
      paymentStatus: order.paymentStatus,
      cogsAmountMyrCents: order.cogsAmountMyrCents,
    })
    .from(order)
    .where(eq(order.id, sourceOrderPk))
    .limit(1);

  if (!row || row.paymentStatus !== "PAID") return null;

  const orderId = (row.invoiceNo || row.orderNo).trim();
  if (!orderId) return null;

  const [existing] = await db.select({ orderId: acctSale.orderId }).from(acctSale).where(eq(acctSale.orderId, orderId)).limit(1);
  if (existing) return { orderId, already: true as const };

  const currency = (row.currency || "MYR").toUpperCase();
  // order.amount is the amount actually captured after any discount.
  const amountMinor = row.amount;
  const originalAmount = majorFromCents(amountMinor, currency);
  const discountAmountOriginal = majorFromCents(row.discountAmount ?? 0, currency);
  const txMs = (row.paidAt ?? row.createdAt).getTime();

  let rate = 1;
  if (currency !== "MYR") {
    try {
      const resolved = await resolveTransactionFxRate(database, currency, txMs);
      rate = resolved.rate;
    } catch {
      throw new Error("ACCT_FX_RATE_MISSING");
    }
  }
  const revenueMyr = round2(originalAmount * rate);
  const discountMyr = round2(discountAmountOriginal * rate);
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
    paymentMethodKind: row.paymentMethodKind === "DIRECT_TRANSFER" || !row.paymentProvider ? "DIRECT_TRANSFER" : "GATEWAY",
    gatewayRef: null,
    discountAmountOriginal,
    discountMyr,
    refundMyr: 0,
    createdAt: now,
    updatedAt: now,
  });

  return { orderId, revenueMyr, discountMyr, rate, already: false as const };
}


/**
 * Repair historical acctSale rows using the order's actual captured amount.
 * This is safe to re-run. Settlements are recalculated from their immutable
 * order links so old coupon amounts cannot remain as fake realised FX losses.
 */
export async function repairHistoricalAcctSales(database: D1Database) {
  const db = createDrizzleDb(database);
  const rows = await db.select({
    orderId: acctSale.orderId,
    sourceOrderPk: acctSale.sourceOrderPk,
    transactionDate: acctSale.transactionDate,
    storedAmount: acctSale.originalAmount,
    storedRate: acctSale.transactionFxRate,
    storedRevenueMyr: acctSale.revenueMyr,
    storedDiscount: acctSale.discountAmountOriginal,
    storedDiscountMyr: acctSale.discountMyr,
    currency: order.currency,
    capturedAmountMinor: order.amount,
    discountAmountMinor: order.discountAmount,
    paymentProvider: order.paymentProvider,
    paymentMethodKind: order.paymentMethodKind,
  }).from(acctSale).innerJoin(order, eq(acctSale.sourceOrderPk, order.id));

  let repaired = 0;
  let unchanged = 0;
  let skippedMissingFx = 0;
  for (const row of rows) {
    const currency = (row.currency || "MYR").toUpperCase();
    const capturedAmount = majorFromCents(row.capturedAmountMinor, currency);
    const discountAmount = majorFromCents(row.discountAmountMinor ?? 0, currency);
    let rate = 1;
    if (currency !== "MYR") {
      try {
        rate = (await resolveTransactionFxRate(database, currency, row.transactionDate.getTime())).rate;
      } catch {
        skippedMissingFx += 1;
        continue;
      }
    }
    const revenueMyr = round2(capturedAmount * rate);
    const discountMyr = round2(discountAmount * rate);
    const same = Number(row.storedAmount) === capturedAmount
      && Number(row.storedRate) === rate
      && Number(row.storedRevenueMyr) === revenueMyr
      && Number(row.storedDiscount ?? 0) === discountAmount
      && Number(row.storedDiscountMyr ?? 0) === discountMyr;
    if (same) {
      unchanged += 1;
      continue;
    }
    await db.update(acctSale).set({
      originalAmount: capturedAmount,
      transactionFxRate: rate,
      revenueMyr,
      discountAmountOriginal: discountAmount,
      discountMyr,
      gatewayProvider: row.paymentProvider,
      paymentMethodKind: row.paymentMethodKind ?? "GATEWAY",
      updatedAt: new Date(),
    }).where(eq(acctSale.orderId, row.orderId));
    repaired += 1;
  }

  const settlementLinks = await db.select({
    settlementId: acctSettlementOrder.settlementId,
    orderId: acctSettlementOrder.orderId,
  }).from(acctSettlementOrder);
  const linksBySettlement = new Map<string, string[]>();
  for (const link of settlementLinks) {
    const current = linksBySettlement.get(link.settlementId) ?? [];
    current.push(link.orderId);
    linksBySettlement.set(link.settlementId, current);
  }
  let settlementsRecalculated = 0;
  for (const [settlementId, linkedOrderIds] of linksBySettlement) {
    if (!linkedOrderIds.length) continue;
    const linkedSales = await db.select({ revenueMyr: acctSale.revenueMyr })
      .from(acctSale).where(inArray(acctSale.orderId, linkedOrderIds));
    if (linkedSales.length !== linkedOrderIds.length) continue;
    const [settlement] = await db.select().from(acctSettlement)
      .where(eq(acctSettlement.settlementId, settlementId)).limit(1);
    if (!settlement) continue;
    const preSettlementAdjustments = await db.select({
      orderId: acctAdjustment.orderId,
      revenueReversalMyr: acctAdjustment.revenueReversalMyr,
    }).from(acctAdjustment).where(and(
      inArray(acctAdjustment.orderId, linkedOrderIds),
      sql`${acctAdjustment.settlementId} IS NULL`,
    ));
    const reversedByOrder = new Map<string, number>();
    for (const adjustment of preSettlementAdjustments) {
      reversedByOrder.set(
        adjustment.orderId,
        (reversedByOrder.get(adjustment.orderId) ?? 0) + Number(adjustment.revenueReversalMyr),
      );
    }
    const netRevenues = linkedSales.map((sale, index) => {
      const orderId = linkedOrderIds[index]!;
      return round2(Math.max(0, Number(sale.revenueMyr) - (reversedByOrder.get(orderId) ?? 0)));
    });
    const totals = computeSettlementTotals({
      revenuesMyr: netRevenues,
      bankReceivedMyr: settlement.bankReceivedMyr,
      gatewayFeeMyr: settlement.gatewayFeeMyr,
    });
    if (
      Number(settlement.grossOrdersMyrTotal) !== totals.grossOrdersMyrTotal
      || Number(settlement.realisedFxGainLoss) !== totals.realisedFxGainLoss
    ) {
      await db.update(acctSettlement).set({
        grossOrdersMyrTotal: totals.grossOrdersMyrTotal,
        realisedFxGainLoss: totals.realisedFxGainLoss,
        updatedAt: new Date(),
      }).where(eq(acctSettlement.settlementId, settlementId));
      settlementsRecalculated += 1;
    }
  }
  return {
    scanned: rows.length,
    repaired,
    unchanged,
    skippedMissingFx,
    settlementsRecalculated,
  };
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
    gatewayAccountId?: string | null;
    bankAccountId: string;
    payoutReference?: string | null;
    orderIds: string[];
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
  const classifyPaymentKind = (sale: typeof sales[number]) =>
    sale.paymentMethodKind === "DIRECT_TRANSFER" || !sale.gatewayProvider ? "DIRECT_TRANSFER" : "GATEWAY";
  const paymentKinds = new Set(sales.map(classifyPaymentKind));
  if (paymentKinds.size !== 1) throw new Error("SETTLEMENT_MIXED_PAYMENT_METHOD");
  const paymentKind = classifyPaymentKind(sales[0]!);
  const providers = new Set(sales.map((s) => (s.gatewayProvider ?? "").trim()));
  if (providers.size !== 1) throw new Error("SETTLEMENT_MIXED_GATEWAY");
  const [bankAccount] = await db.select().from(acctFinancialAccount)
    .where(eq(acctFinancialAccount.accountId, input.bankAccountId)).limit(1);
  if (!bankAccount || bankAccount.accountType !== "BANK" || !bankAccount.isActive) {
    throw new Error("SETTLEMENT_BANK_ACCOUNT_INVALID");
  }
  let gatewayAccountId: string | null = null;
  if (paymentKind === "GATEWAY") {
    const providerKey = [...providers][0];
    const requestedGatewayId = input.gatewayAccountId?.trim();
    if (!requestedGatewayId) throw new Error("SETTLEMENT_GATEWAY_ACCOUNT_REQUIRED");
    const [gatewayAccount] = await db.select().from(acctFinancialAccount)
      .where(eq(acctFinancialAccount.accountId, requestedGatewayId)).limit(1);
    if (!gatewayAccount || gatewayAccount.accountType !== "GATEWAY" || !gatewayAccount.isActive) {
      throw new Error("SETTLEMENT_GATEWAY_ACCOUNT_INVALID");
    }
    if (!providerKey || gatewayAccount.providerKey !== providerKey) {
      throw new Error("SETTLEMENT_GATEWAY_PROVIDER_MISMATCH");
    }
    gatewayAccountId = gatewayAccount.accountId;
  } else if (input.gatewayAccountId) {
    throw new Error("SETTLEMENT_DIRECT_TRANSFER_HAS_NO_GATEWAY");
  }

  const linked = await db
    .select({ orderId: acctSettlementOrder.orderId })
    .from(acctSettlementOrder)
    .where(inArray(acctSettlementOrder.orderId, orderIds));
  if (linked.length) throw new Error(`SETTLEMENT_ORDER_ALREADY_LINKED:${linked.map((l) => l.orderId).join(",")}`);

  const preSettlementAdjustments = await db.select({
    orderId: acctAdjustment.orderId,
    revenueReversalMyr: acctAdjustment.revenueReversalMyr,
  }).from(acctAdjustment).where(and(
    inArray(acctAdjustment.orderId, orderIds),
    sql`${acctAdjustment.settlementId} IS NULL`,
  ));
  const preSettlementRefunds = new Map<string, number>();
  for (const adjustment of preSettlementAdjustments) {
    preSettlementRefunds.set(
      adjustment.orderId,
      (preSettlementRefunds.get(adjustment.orderId) ?? 0) + Number(adjustment.revenueReversalMyr),
    );
  }
  const netRevenueAmounts = sales.map((sale) =>
    round2(Math.max(0, Number(sale.revenueMyr) - (preSettlementRefunds.get(sale.orderId) ?? 0))),
  );
  const totals = computeSettlementTotals({
    revenuesMyr: netRevenueAmounts,
    bankReceivedMyr: input.bankReceivedMyr,
    gatewayFeeMyr: input.gatewayFeeMyr,
  });

  const settlementId =
    input.settlementId?.trim()
    || `SET-${new Date(input.settlementDateMs).toISOString().slice(0, 7).replace("-", "")}-${String(Date.now()).slice(-4)}`;

  const now = new Date();
  await db.insert(acctSettlement).values({
    settlementId,
    settlementDate: new Date(input.settlementDateMs),
    gatewayAccountId,
    bankAccountId: bankAccount.accountId,
    payoutReference: input.payoutReference?.trim() || null,
    grossOrdersMyrTotal: totals.grossOrdersMyrTotal,
    gatewayFeeMyr: totals.gatewayFeeMyr,
    bankReceivedMyr: totals.bankReceivedMyr,
    realisedFxGainLoss: totals.realisedFxGainLoss,
    notes: input.notes?.trim() || null,
    createdAt: now,
    updatedAt: now,
  });

  for (const orderId of orderIds) {
    await db.insert(acctSettlementOrder).values({ settlementId, orderId });
  }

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
  if (sale.status !== "Success") throw new Error("ACCT_SALE_ALREADY_CLOSED");

  const previousRefund = Number(sale.refundMyr ?? 0);
  const remainingRevenue = round2(Math.max(0, Number(sale.revenueMyr) - previousRefund));
  const reversal = round2(
    input.revenueReversalMyr != null ? Number(input.revenueReversalMyr) : remainingRevenue,
  );
  if (!Number.isFinite(reversal) || reversal <= 0 || reversal > remainingRevenue + 0.001) {
    throw new Error("ACCT_REFUND_AMOUNT_INVALID");
  }
  if (input.type === "VOID" && Math.abs(reversal - remainingRevenue) > 0.001) {
    throw new Error("ACCT_REFUND_AMOUNT_INVALID");
  }

  const bankImpact = round2(
    input.bankImpactMyr != null ? Number(input.bankImpactMyr) : reversal,
  );
  if (bankImpact < 0) throw new Error("ACCT_REFUND_AMOUNT_INVALID");

  const [link] = await db
    .select()
    .from(acctSettlementOrder)
    .where(eq(acctSettlementOrder.orderId, orderId))
    .limit(1);

  const now = new Date();
  const cumulativeRefund = round2(previousRefund + reversal);
  const status = input.type === "VOID"
    ? "Voided"
    : cumulativeRefund >= Number(sale.revenueMyr) - 0.001
      ? "Refunded"
      : "Success";

  await db
    .update(acctSale)
    .set({
      status,
      refundedAt: now,
      refundMyr: cumulativeRefund,
      refundNote: input.note?.trim() || null,
      updatedAt: now,
    })
    .where(eq(acctSale.orderId, orderId));

  // Always record adjustment for audit; settlementId set when already settled
  await db.insert(acctAdjustment).values({
    orderId,
    settlementId: link?.settlementId ?? null,
    type: input.type,
    revenueReversalMyr: reversal,
    bankImpactMyr: bankImpact,
    note: input.note?.trim() || null,
    createdAt: now,
    createdBy: input.actorUserId ?? null,
  });

  return {
    orderId,
    status,
    revenueReversalMyr: reversal,
    bankImpactMyr: bankImpact,
    wasSettled: Boolean(link),
    settlementId: link?.settlementId ?? null,
  };
}

export async function listUnsettledAcctSales(database: D1Database, limit = 200) {
  const db = createDrizzleDb(database);
  const settled = await db.select({ orderId: acctSettlementOrder.orderId }).from(acctSettlementOrder);
  const settledIds = settled.map((s) => s.orderId);
  const rows = await db
    .select()
    .from(acctSale)
    .where(
      and(
        eq(acctSale.status, "Success"),
        settledIds.length ? notInArray(acctSale.orderId, settledIds) : sql`1=1`,
      ),
    )
    .orderBy(desc(acctSale.transactionDate))
    .limit(limit);
  if (!rows.length) return rows;
  const orderIds = rows.map((row) => row.orderId);
  const adjustments = await db.select({
    orderId: acctAdjustment.orderId,
    revenueReversalMyr: acctAdjustment.revenueReversalMyr,
  }).from(acctAdjustment).where(and(
    inArray(acctAdjustment.orderId, orderIds),
    sql`${acctAdjustment.settlementId} IS NULL`,
  ));
  const refunded = new Map<string, number>();
  for (const adjustment of adjustments) {
    refunded.set(adjustment.orderId, (refunded.get(adjustment.orderId) ?? 0) + Number(adjustment.revenueReversalMyr));
  }
  return rows.map((row) => ({
    ...row,
    revenueMyr: round2(Math.max(0, Number(row.revenueMyr) - (refunded.get(row.orderId) ?? 0))),
  }));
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
    "Gateway_Account_ID",
    "Bank_Account_ID",
    "Payout_Reference",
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
        csv(r.gatewayAccountId ?? ""),
        csv(r.bankAccountId ?? ""),
        csv(r.payoutReference ?? ""),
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
