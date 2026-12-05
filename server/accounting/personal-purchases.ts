import { eq } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { order } from "@/database/drizzle/schema";
import { acctPersonalPurchase } from "@/database/drizzle/schema-settlement";
import {
  createPersonalPurchase as createStructuredPersonalPurchase,
  reimbursePersonalPurchase as reimburseStructuredPersonalPurchase,
} from "./accounts";
import { recordAcctSaleFromPaidOrder } from "./settlement";

export type CreatePersonalPurchaseInput = {
  sourceOrderPk: number;
  supplierName: string;
  supplierOrderRef?: string | null;
  purchaseDate: Date;
  currency: string;
  originalAmount: number;
  exchangeRateToMyr?: number | null;
  /** Actual MYR amount paid, including any separately tracked MYR payment fee. */
  amountMyr: number;
  paymentFeeMyr?: number;
  paidBy: "OWNER" | "OWNER_CLEARING" | "OWNER_CAPITAL" | "BUSINESS";
  paymentChannel?: string | null;
  bankAccountId?: string | null;
  invoiceRef?: string | null;
  receiptUrl?: string | null;
  notes?: string | null;
  isTaxDeductible?: boolean;
  createdBy?: string | null;
};

/**
 * This is the order-detail adapter used by the admin order page.
 * Keep all purchase posting rules in accounts.ts so the order UI and
 * accounting endpoints share the same fee / COGS / funding-source logic.
 */
export async function listPersonalPurchases(database: D1Database, sourceOrderPk: number) {
  const db = createDrizzleDb(database);
  return db.select().from(acctPersonalPurchase)
    .where(eq(acctPersonalPurchase.sourceOrderPk, sourceOrderPk))
    .orderBy(acctPersonalPurchase.purchaseDate, acctPersonalPurchase.createdAt);
}

export async function createPersonalPurchase(database: D1Database, input: CreatePersonalPurchaseInput) {
  const db = createDrizzleDb(database);
  const [source] = await db.select({
    id: order.id,
    orderNo: order.orderNo,
    invoiceNo: order.invoiceNo,
    paymentStatus: order.paymentStatus,
  }).from(order).where(eq(order.id, input.sourceOrderPk)).limit(1);
  if (!source) throw new Error("ORDER_NOT_FOUND");
  if (source.paymentStatus !== "PAID") throw new Error("ORDER_NOT_PAID");
  if (input.paidBy !== "OWNER" && input.paidBy !== "OWNER_CLEARING" && input.paidBy !== "OWNER_CAPITAL" && input.paidBy !== "BUSINESS") {
    throw new Error("PERSONAL_PURCHASE_PAID_BY_INVALID");
  }

  // Ensure the accounting sale exists before adding its structured procurement cost.
  await recordAcctSaleFromPaidOrder(database, source.id);
  return createStructuredPersonalPurchase(database, {
    orderReference: (source.invoiceNo || source.orderNo).trim(),
    supplierName: input.supplierName,
    supplierOrderRef: input.supplierOrderRef,
    purchaseDate: input.purchaseDate,
    currency: input.currency,
    originalAmount: input.originalAmount,
    exchangeRateToMyr: input.exchangeRateToMyr ?? undefined,
    amountMyr: input.amountMyr,
    paymentFeeMyr: input.paymentFeeMyr,
    paidBy: input.paidBy,
    paymentChannel: input.paymentChannel,
    bankAccountId: input.bankAccountId,
    invoiceRef: input.invoiceRef,
    receiptUrl: input.receiptUrl,
    notes: input.notes,
    isTaxDeductible: input.isTaxDeductible !== false,
    createdBy: input.createdBy,
  });
}

export async function reimbursePersonalPurchase(
  database: D1Database,
  input: {
    purchaseId: string;
    bankAccountId: string;
    amountMyr: number;
    reimbursementDate: Date;
    reference: string;
    createdBy?: string | null;
  },
) {
  return reimburseStructuredPersonalPurchase(database, input);
}
