import { and, eq } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { order } from "@/database/drizzle/schema";
import { acctAccount, acctPersonalPurchase } from "@/database/drizzle/schema-settlement";
import { round2 } from "./fx";
import { ensureSystemAccount } from "./accounts";
import { recordAcctSaleFromPaidOrder } from "./settlement";

export type CreatePersonalPurchaseInput = {
  sourceOrderPk: number;
  supplierName: string;
  supplierOrderRef?: string | null;
  purchaseDate: Date;
  currency: string;
  originalAmount: number;
  exchangeRateToMyr?: number | null;
  amountMyr: number;
  paidBy: "OWNER" | "BUSINESS";
  paymentChannel?: string | null;
  bankAccountId?: string | null;
  invoiceRef?: string | null;
  receiptUrl?: string | null;
  notes?: string | null;
  isTaxDeductible?: boolean;
  createdBy?: string | null;
};

function newId(prefix: string) {
  return prefix + "-" + crypto.randomUUID();
}

export async function listPersonalPurchases(database: D1Database, sourceOrderPk: number) {
  const db = createDrizzleDb(database);
  return db.select().from(acctPersonalPurchase)
    .where(eq(acctPersonalPurchase.sourceOrderPk, sourceOrderPk))
    .orderBy(acctPersonalPurchase.purchaseDate, acctPersonalPurchase.createdAt);
}

export async function createPersonalPurchase(database: D1Database, input: CreatePersonalPurchaseInput) {
  const supplierName = input.supplierName.trim();
  const currency = input.currency.trim().toUpperCase();
  const originalAmount = round2(Number(input.originalAmount));
  const amountMyr = round2(Number(input.amountMyr));
  if (!supplierName || supplierName.length > 120) throw new Error("PERSONAL_PURCHASE_SUPPLIER_INVALID");
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error("PERSONAL_PURCHASE_CURRENCY_INVALID");
  if (!Number.isFinite(originalAmount) || originalAmount <= 0 || !Number.isFinite(amountMyr) || amountMyr <= 0) {
    throw new Error("PERSONAL_PURCHASE_AMOUNT_INVALID");
  }
  if (Number.isNaN(input.purchaseDate.getTime())) throw new Error("PERSONAL_PURCHASE_DATE_INVALID");
  if (currency === "MYR" && Math.abs(originalAmount - amountMyr) > 0.01) {
    throw new Error("PERSONAL_PURCHASE_MYR_AMOUNT_MISMATCH");
  }

  const suppliedRate = input.exchangeRateToMyr == null ? null : Number(input.exchangeRateToMyr);
  const exchangeRateToMyr = currency === "MYR"
    ? 1
    : suppliedRate != null && Number.isFinite(suppliedRate) && suppliedRate > 0
      ? round2(suppliedRate)
      : round2(amountMyr / originalAmount);
  if (!Number.isFinite(exchangeRateToMyr) || exchangeRateToMyr <= 0) throw new Error("PERSONAL_PURCHASE_FX_INVALID");

  const db = createDrizzleDb(database);
  const [orderRow] = await db.select().from(order).where(eq(order.id, input.sourceOrderPk)).limit(1);
  if (!orderRow) throw new Error("ORDER_NOT_FOUND");
  if (orderRow.paymentStatus !== "PAID") throw new Error("ORDER_NOT_PAID");

  // Make sure the sale row exists before adding purchase COGS to it.
  await recordAcctSaleFromPaidOrder(database, orderRow.id);
  const orderNo = (orderRow.invoiceNo || orderRow.orderNo).trim();
  const supplierOrderRef = input.supplierOrderRef?.trim() || null;
  if (supplierOrderRef) {
    const [duplicate] = await db.select({ purchaseId: acctPersonalPurchase.purchaseId })
      .from(acctPersonalPurchase)
      .where(and(
        eq(acctPersonalPurchase.supplierName, supplierName),
        eq(acctPersonalPurchase.supplierOrderRef, supplierOrderRef),
      )).limit(1);
    if (duplicate) throw new Error("PERSONAL_PURCHASE_DUPLICATE_SUPPLIER_REF");
  }

  let creditAccountId: string;
  if (input.paidBy === "OWNER") {
    creditAccountId = await ensureSystemAccount(database, "SYS-OWNER-CURRENT");
  } else {
    const bankAccountId = input.bankAccountId?.trim() || "";
    const [bank] = await db.select().from(acctAccount).where(eq(acctAccount.accountId, bankAccountId)).limit(1);
    if (!bank || bank.accountType !== "BANK" || !bank.isActive) throw new Error("PERSONAL_PURCHASE_BANK_ACCOUNT_INVALID");
    creditAccountId = bank.accountId;
  }
  const cogsAccountId = await ensureSystemAccount(database, "SYS-COGS");
  const purchaseId = newId("PUR");
  const entryId = newId("JRN");
  const now = new Date();

  const statements = [
    database.prepare(
      "INSERT INTO acctPersonalPurchase (purchaseId, sourceOrderPk, orderNo, supplierName, supplierOrderRef, purchaseDate, currency, originalAmount, exchangeRateToMyr, amountMyr, paidBy, paymentChannel, bankAccountId, invoiceRef, receiptUrl, notes, isTaxDeductible, reimbursementMyr, reimbursedAt, createdAt, createdBy, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?)",
    ).bind(
      purchaseId, orderRow.id, orderNo, supplierName, supplierOrderRef,
      input.purchaseDate.getTime(), currency, originalAmount, exchangeRateToMyr, amountMyr, input.paidBy,
      input.paymentChannel?.trim() || null, input.paidBy === "BUSINESS" ? input.bankAccountId?.trim() || null : null,
      input.invoiceRef?.trim() || null, input.receiptUrl?.trim() || null, input.notes?.trim() || null,
      input.isTaxDeductible !== false ? 1 : 0,
      now.getTime(), input.createdBy ?? null, now.getTime(),
    ),
    database.prepare(
      "INSERT INTO acctJournalEntry (entryId, entryDate, sourceType, sourceId, description, createdAt, createdBy) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).bind(entryId, input.purchaseDate.getTime(), "TAOBAO_PURCHASE", purchaseId, supplierName + " purchase for " + orderNo, now.getTime(), input.createdBy ?? null),
    database.prepare(
      "INSERT INTO acctJournalLine (entryId, accountId, debitMyr, creditMyr, memo) VALUES (?, ?, ?, 0, ?)",
    ).bind(entryId, cogsAccountId, amountMyr, "COGS for " + orderNo),
    database.prepare(
      "INSERT INTO acctJournalLine (entryId, accountId, debitMyr, creditMyr, memo) VALUES (?, ?, 0, ?, ?)",
    ).bind(entryId, creditAccountId, amountMyr, input.paidBy === "OWNER" ? "Owner personally paid supplier" : "Business bank paid supplier"),
    database.prepare(
      'UPDATE "order" SET cogsAmountMyrCents = COALESCE(cogsAmountMyrCents, 0) + ?, cogsSource = ?, updatedAt = ? WHERE id = ?',
    ).bind(Math.round(amountMyr * 100), currency === "MYR" ? "LOCAL_PREPAID" : "CROSS_BORDER", now.getTime(), orderRow.id),
    database.prepare(
      "UPDATE acctSale SET cogsMyr = COALESCE(cogsMyr, 0) + ?, updatedAt = ? WHERE orderId = ?",
    ).bind(amountMyr, now.getTime(), orderNo),
  ];
  await database.batch(statements);

  return {
    purchaseId, orderNo, supplierName, originalAmount, currency, exchangeRateToMyr, amountMyr,
    paidBy: input.paidBy, ownerCurrentIncreaseMyr: input.paidBy === "OWNER" ? amountMyr : 0,
  };
}

export async function reimbursePersonalPurchase(
  database: D1Database,
  input: { purchaseId: string; bankAccountId: string; amountMyr: number; reimbursementDate: Date; createdBy?: string | null },
) {
  const amount = round2(Number(input.amountMyr));
  if (!Number.isFinite(amount) || amount <= 0) throw new Error("PERSONAL_PURCHASE_REIMBURSEMENT_AMOUNT_INVALID");
  if (Number.isNaN(input.reimbursementDate.getTime())) throw new Error("PERSONAL_PURCHASE_DATE_INVALID");

  const db = createDrizzleDb(database);
  const [purchase] = await db.select().from(acctPersonalPurchase)
    .where(eq(acctPersonalPurchase.purchaseId, input.purchaseId)).limit(1);
  if (!purchase) throw new Error("PERSONAL_PURCHASE_NOT_FOUND");
  if (purchase.paidBy !== "OWNER") throw new Error("PERSONAL_PURCHASE_NOT_OWNER_PAID");
  const outstanding = round2(Number(purchase.amountMyr) - Number(purchase.reimbursementMyr || 0));
  if (amount > outstanding + 0.009) throw new Error("PERSONAL_PURCHASE_REIMBURSEMENT_EXCEEDS_BALANCE");

  const [bank] = await db.select().from(acctAccount)
    .where(eq(acctAccount.accountId, input.bankAccountId.trim())).limit(1);
  if (!bank || bank.accountType !== "BANK" || !bank.isActive) throw new Error("PERSONAL_PURCHASE_BANK_ACCOUNT_INVALID");
  const ownerAccountId = await ensureSystemAccount(database, "SYS-OWNER-CURRENT");
  const purchaseReimbursed = round2(Number(purchase.reimbursementMyr || 0) + amount);
  const isFullyReimbursed = purchaseReimbursed >= Number(purchase.amountMyr) - 0.009;
  const now = new Date();
  const entryId = newId("JRN");
  const statements = [
    database.prepare(
      "UPDATE acctPersonalPurchase SET reimbursementMyr = ?, reimbursedAt = ?, updatedAt = ? WHERE purchaseId = ? AND paidBy = 'OWNER' AND reimbursementMyr = ? AND amountMyr - reimbursementMyr >= ?",
    ).bind(purchaseReimbursed, isFullyReimbursed ? input.reimbursementDate.getTime() : null, now.getTime(), purchase.purchaseId, Number(purchase.reimbursementMyr || 0), amount),
    database.prepare(
      "INSERT INTO acctJournalEntry (entryId, entryDate, sourceType, sourceId, description, createdAt, createdBy) SELECT ?, ?, ?, ?, ?, ?, ? WHERE changes() = 1",
    ).bind(entryId, input.reimbursementDate.getTime(), "OWNER_REIMBURSEMENT", purchase.purchaseId + ":" + entryId, "Reimbursement for " + purchase.orderNo + " (" + purchase.supplierName + ")", now.getTime(), input.createdBy ?? null),
    database.prepare(
      "INSERT INTO acctJournalLine (entryId, accountId, debitMyr, creditMyr, memo) SELECT ?, ?, ?, 0, ? WHERE EXISTS (SELECT 1 FROM acctJournalEntry WHERE entryId = ?)",
    ).bind(entryId, ownerAccountId, amount, "Clear owner current account", entryId),
    database.prepare(
      "INSERT INTO acctJournalLine (entryId, accountId, debitMyr, creditMyr, memo) SELECT ?, ?, 0, ?, ? WHERE EXISTS (SELECT 1 FROM acctJournalEntry WHERE entryId = ?)",
    ).bind(entryId, bank.accountId, amount, "Business bank reimbursement payment", entryId),
  ];
  const result = await database.batch(statements);
  const updateResult = result[0];
  if (updateResult?.meta && typeof updateResult.meta.changes === "number" && updateResult.meta.changes !== 1) {
    throw new Error("PERSONAL_PURCHASE_REIMBURSEMENT_CONFLICT");
  }
  return {
    purchaseId: purchase.purchaseId, reimbursementMyr: purchaseReimbursed,
    outstandingMyr: round2(Number(purchase.amountMyr) - purchaseReimbursed), fullyReimbursed: isFullyReimbursed,
  };
}