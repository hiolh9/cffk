/**
 * server/order/cogs.ts
 * Record / update order COGS (manual Taobao or supplier live cost).
 * P&L uses cogsAmountMyrCents (actual MYR outflow). Optional CNY + BNM for FX bridge.
 */
import { and, eq, isNull, like } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { order } from "@/database/drizzle/schema";
import { acctGeneralLedger, acctSale } from "@/database/drizzle/schema-settlement";
import { resolveTransactionFxRate, round2 } from "@/server/accounting/fx";
import { writeAuditLog } from "@/server/accounting/audit";

export type CogsSource = "LOCAL_PREPAID" | "CROSS_BORDER" | "LOCAL_STOCK";

export type SetOrderCogsInput = {
  orderId: number;
  /** Actual MYR paid (major units, e.g. 32.80). Primary COGS for P&L. */
  cogsAmountMyr: number;
  cogsSource?: CogsSource;
  /** Optional: Taobao CNY major units (e.g. 50.00) */
  cogsOriginalCny?: number | null;
  /**
   * Optional BNM rate: 1 CNY → MYR. If omitted and CNY provided, resolve monthly avg.
   */
  exchangeRateUsed?: number | null;
  note?: string | null;
  actorUserId?: string | null;
  /** Original purchase date for the CNY conversion reference. */
  fxDateMs?: number | null;
};

function toCents(myr: number): number {
  return Math.round(round2(myr) * 100);
}

/**
 * Admin / system: set order COGS and mirror onto acctSale if present.
 */
export async function setOrderCogs(database: D1Database, input: SetOrderCogsInput) {
  const db = createDrizzleDb(database);
  const myr = Number(input.cogsAmountMyr);
  if (!Number.isFinite(myr) || myr < 0) throw new Error("COGS_MYR_INVALID");

  const [row] = await db.select().from(order).where(eq(order.id, input.orderId)).limit(1);
  if (!row) throw new Error("ORDER_NOT_FOUND");

  const cogsAmountMyrCents = toCents(myr);
  let cogsOriginalCurrency: "MYR" | "CNY" | null = null;
  let cogsOriginalAmountMinor: string | null = null;
  let exchangeRateUsed: string | null = null;
  let fxDifferenceCents = 0;
  const source: CogsSource = input.cogsSource ?? (input.cogsOriginalCny != null ? "CROSS_BORDER" : "LOCAL_PREPAID");

  if (input.cogsOriginalCny != null && Number.isFinite(Number(input.cogsOriginalCny))) {
    const cny = round2(Number(input.cogsOriginalCny));
    cogsOriginalCurrency = "CNY";
    // store CNY in minor (fen): *100
    cogsOriginalAmountMinor = String(Math.round(cny * 100));

    let rate = input.exchangeRateUsed != null && Number.isFinite(Number(input.exchangeRateUsed))
      ? Number(input.exchangeRateUsed)
      : null;
    if (rate == null || rate <= 0) {
      try {
        const txMs = input.fxDateMs ?? (row.paidAt ?? row.createdAt).getTime();
        const resolved = await resolveTransactionFxRate(database, "CNY", txMs);
        rate = resolved.rate;
      } catch {
        rate = null;
      }
    }
    if (rate != null && rate > 0) {
      exchangeRateUsed = String(round2(rate));
      const bnmMyrCents = toCents(cny * rate);
      // bank actual MYR − BNM-implied MYR
      fxDifferenceCents = cogsAmountMyrCents - bnmMyrCents;
    }
  }

  const before = {
    cogsAmountMyrCents: row.cogsAmountMyrCents,
    cogsSource: row.cogsSource,
    cogsOriginalCurrency: row.cogsOriginalCurrency,
    cogsOriginalAmountMinor: row.cogsOriginalAmountMinor,
    exchangeRateUsed: row.exchangeRateUsed,
    fxDifferenceCents: row.fxDifferenceCents,
  };

  await db
    .update(order)
    .set({
      cogsSource: source,
      cogsAmountMyrCents,
      cogsOriginalCurrency,
      cogsOriginalAmountMinor,
      exchangeRateUsed,
      fxDifferenceCents,
      updatedAt: new Date(),
    })
    .where(eq(order.id, input.orderId));

  // Mirror accounting sale COGS (MYR major)
  const orderIdKey = (row.invoiceNo || row.orderNo || "").trim();
  if (orderIdKey) {
    const cogsMyr = round2(cogsAmountMyrCents / 100);
    await db
      .update(acctSale)
      .set({ cogsMyr, updatedAt: new Date() })
      .where(eq(acctSale.orderId, orderIdKey));
  }

  try {
    await writeAuditLog(database, {
      actionType: "Update",
      tableName: "order",
      recordId: String(input.orderId),
      oldValue: JSON.stringify(before),
      newValue: JSON.stringify({
        cogsAmountMyrCents,
        cogsSource: source,
        cogsOriginalCurrency,
        cogsOriginalAmountMinor,
        exchangeRateUsed,
        fxDifferenceCents,
        note: input.note ?? null,
      }),
      userId: input.actorUserId ?? null,
    });
  } catch {
    /* audit optional if helper signature differs */
  }

  return {
    orderId: input.orderId,
    cogsAmountMyrCents,
    cogsMyr: round2(cogsAmountMyrCents / 100),
    cogsSource: source,
    exchangeRateUsed,
    fxDifferenceCents,
    fxDifferenceMyr: round2(fxDifferenceCents / 100),
  };
}


/**
 * Record a personal-paid Taobao purchase that is directly attributable to a paid customer order.
 * The order COGS is mirrored to acctSale; the linked GL row tracks the Owner Current Account.
 * The stable entry id makes retries safe and updates the same purchase instead of duplicating it.
 */
export async function recordPersonalOrderCogs(
  database: D1Database,
  input: {
    orderId: number;
    cogsAmountMyr: number;
    externalRef: string;
    originalCurrency: "MYR" | "CNY";
    originalAmount: number;
    exchangeRateUsed?: number | null;
    paymentChannel: string;
    purchaseDateMs?: number;
    description?: string | null;
    actorUserId?: string | null;
  },
) {
  const db = createDrizzleDb(database);
  const [paidOrder] = await db.select({
    id: order.id,
    orderNo: order.orderNo,
    invoiceNo: order.invoiceNo,
    paymentStatus: order.paymentStatus,
  }).from(order).where(eq(order.id, input.orderId)).limit(1);
  if (!paidOrder) throw new Error("ORDER_NOT_FOUND");
  if (paidOrder.paymentStatus !== "PAID") throw new Error("ORDER_NOT_PAID");
  const myr = Number(input.cogsAmountMyr);
  const originalAmount = Number(input.originalAmount);
  if (!Number.isFinite(myr) || myr <= 0) throw new Error("COGS_MYR_INVALID");
  if (!Number.isFinite(originalAmount) || originalAmount <= 0) throw new Error("COGS_ORIGINAL_AMOUNT_INVALID");
  const externalRef = input.externalRef.trim();
  const paymentChannel = input.paymentChannel.trim();
  if (!externalRef || externalRef.length > 160) throw new Error("COGS_EXTERNAL_REF_INVALID");
  if (!paymentChannel || paymentChannel.length > 80) throw new Error("COGS_PAYMENT_CHANNEL_INVALID");
  if (input.originalCurrency !== "MYR" && input.originalCurrency !== "CNY") throw new Error("COGS_ORIGINAL_CURRENCY_INVALID");
  const requestedExchangeRate = input.exchangeRateUsed == null ? null : Number(input.exchangeRateUsed);
  if (requestedExchangeRate != null && (!Number.isFinite(requestedExchangeRate) || requestedExchangeRate <= 0)) {
    throw new Error("COGS_EXCHANGE_RATE_INVALID");
  }
  const orderKey = (paidOrder.invoiceNo || paidOrder.orderNo).trim();
  const description = (input.description?.trim() ||
    `Personal Taobao purchase for customer order ${orderKey}`).slice(0, 450);
  // Adopt one matching legacy manual COGS row rather than creating a second
  // expense when the same Taobao purchase was previously recorded by hand.
  const legacyMatches = await db.select({
    entryId: acctGeneralLedger.entryId,
  }).from(acctGeneralLedger).where(and(
    eq(acctGeneralLedger.type, "Cogs_Personal_Advance"),
    isNull(acctGeneralLedger.relatedOrderPk),
    like(acctGeneralLedger.description, `%${orderKey}%`),
  )).limit(3);
  if (legacyMatches.length > 1) throw new Error("COGS_MULTIPLE_LEGACY_ENTRIES");
  const entryId = legacyMatches[0]?.entryId ?? `OWNER-COGS-${input.orderId}`;
  const orderCogs = await setOrderCogs(database, {
    orderId: input.orderId,
    cogsAmountMyr: myr,
    cogsSource: input.originalCurrency === "CNY" ? "CROSS_BORDER" : "LOCAL_STOCK",
    cogsOriginalCny: input.originalCurrency === "CNY" ? originalAmount : null,
    exchangeRateUsed: requestedExchangeRate,
    note: `personal-taobao:${externalRef}`,
    actorUserId: input.actorUserId,
    fxDateMs: input.purchaseDateMs,
  });
  const exchangeRate = orderCogs.exchangeRateUsed != null
    ? Number(orderCogs.exchangeRateUsed)
    : null;

  const now = new Date();
  await db.insert(acctGeneralLedger).values({
    entryId,
    entryDate: new Date(input.purchaseDateMs ?? Date.now()),
    type: "Cogs_Personal_Advance",
    description: `${description} [order:${orderKey}] [external-ref:${externalRef}]`.slice(0, 500),
    relatedOrderPk: input.orderId,
    externalRef,
    originalCurrency: input.originalCurrency,
    originalAmount,
    exchangeRate,
    paymentChannel,
    amountMyr: -round2(myr),
    isTaxDeductible: true,
    createdAt: now,
    createdBy: input.actorUserId ?? null,
    updatedAt: now,
  }).onConflictDoUpdate({
    target: acctGeneralLedger.entryId,
    set: {
      entryDate: new Date(input.purchaseDateMs ?? Date.now()),
      type: "Cogs_Personal_Advance",
      description: `${description} [order:${orderKey}] [external-ref:${externalRef}]`.slice(0, 500),
      relatedOrderPk: input.orderId,
      externalRef,
      originalCurrency: input.originalCurrency,
      originalAmount,
      exchangeRate,
      paymentChannel,
      amountMyr: -round2(myr),
      isTaxDeductible: true,
      updatedAt: now,
    },
  });
  return {
    ...orderCogs,
    entryId,
    externalRef,
    originalCurrency: input.originalCurrency,
    originalAmount,
    paymentChannel,
    ownerAdvanceMyr: round2(myr),
  };
}

/**
 * After supplier fulfill: convert supplier totalCostMinor (account currency) → MYR COGS.
 */
export async function applySupplierCostToOrder(
  database: D1Database,
  input: {
    orderId: number;
    totalCostMinor: string;
    currency?: string;
    currencyDecimals: number;
    provider?: string;
  },
) {
  const decimals = Math.max(0, Math.min(8, Math.trunc(input.currencyDecimals ?? 2)));
  if (!/^(0|[1-9]\d*)$/.test(input.totalCostMinor)) throw new Error("SUPPLIER_COST_INVALID");
  const minor = BigInt(input.totalCostMinor);
  const major = decimals === 0 ? Number(minor) : Number(minor) / 10 ** decimals;
  if (!Number.isFinite(major) || major < 0) throw new Error("SUPPLIER_COST_INVALID");
  const ccy = (input.currency || "MYR").toUpperCase();

  const db = createDrizzleDb(database);
  const [paidOrder] = await db
    .select({ paidAt: order.paidAt, createdAt: order.createdAt, invoiceNo: order.invoiceNo, orderNo: order.orderNo })
    .from(order)
    .where(eq(order.id, input.orderId))
    .limit(1);
  if (!paidOrder) throw new Error("ORDER_NOT_FOUND");
  const transactionTime = (paidOrder.paidAt ?? paidOrder.createdAt).getTime();

  let cogsMyr = major;
  if (ccy !== "MYR") {
    // Missing FX must stay retryable. Recording zero MYR COGS would make a
    // completed supplier order look fully accounted when it is not.
    const { rate } = await resolveTransactionFxRate(database, ccy, transactionTime);
    cogsMyr = major * rate;
  }

  const cogsSource = ccy === "MYR" ? "LOCAL_PREPAID" as const : "CROSS_BORDER" as const;
  const expectedCogsCents = Math.round(round2(cogsMyr) * 100);
  const expectedOriginalCnyMinor = ccy === "CNY" ? String(Math.round(round2(major) * 100)) : null;
  const [existing] = await db.select({
    cogsAmountMyrCents: order.cogsAmountMyrCents,
    cogsSource: order.cogsSource,
    cogsOriginalCurrency: order.cogsOriginalCurrency,
    cogsOriginalAmountMinor: order.cogsOriginalAmountMinor,
  }).from(order).where(eq(order.id, input.orderId)).limit(1);
  if (
    existing
    && existing.cogsAmountMyrCents === expectedCogsCents
    && existing.cogsSource === cogsSource
    && existing.cogsOriginalCurrency === (ccy === "CNY" ? "CNY" : null)
    && existing.cogsOriginalAmountMinor === expectedOriginalCnyMinor
  ) {
    const orderIdKey = (paidOrder.invoiceNo || paidOrder.orderNo || "").trim();
    if (orderIdKey) {
      await db.update(acctSale)
        .set({ cogsMyr: round2(expectedCogsCents / 100), updatedAt: new Date() })
        .where(eq(acctSale.orderId, orderIdKey));
    }
    return {
      orderId: input.orderId,
      cogsAmountMyrCents: expectedCogsCents,
      cogsMyr: round2(expectedCogsCents / 100),
      cogsSource,
      already: true as const,
    };
  }

  return setOrderCogs(database, {
    orderId: input.orderId,
    cogsAmountMyr: cogsMyr,
    cogsSource,
    cogsOriginalCny: ccy === "CNY" ? major : null,
    note: `supplier:${input.provider ?? "api"}:${ccy}:${input.totalCostMinor}`,
  });
}
