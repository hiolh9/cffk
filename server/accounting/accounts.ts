import { and, eq, gte, inArray, isNotNull, sql } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import {
  acctAccountTransfer,
  acctAdjustment,
  acctFinancialAccount,
  acctGeneralLedger,
  acctSale,
  acctSettlement,
} from "@/database/drizzle/schema-settlement";
import { round2 } from "./fx";

export type FinancialAccountType = "GATEWAY" | "BANK";
export async function listGatewayProviderKeys(database: D1Database): Promise<string[]> {
  const db = createDrizzleDb(database);
  const rows = await db.selectDistinct({ providerKey: acctSale.gatewayProvider })
    .from(acctSale).where(isNotNull(acctSale.gatewayProvider));
  return rows.map((row) => row.providerKey?.trim() ?? "").filter(Boolean).sort();
}


export async function listFinancialAccounts(database: D1Database) {
  const db = createDrizzleDb(database);
  const accounts = await db.select().from(acctFinancialAccount)
    .orderBy(acctFinancialAccount.accountType, acctFinancialAccount.name);
  const result = [];
  for (const account of accounts) {
    const cutoff = account.openingBalanceDate;
    let balance = Number(account.openingBalanceMyr ?? 0);
    if (account.accountType === "GATEWAY") {
      const provider = account.providerKey ?? "";
      const [sales] = await db.select({
        total: sql<number>`coalesce(sum(${acctSale.revenueMyr}), 0)`,
      }).from(acctSale).where(and(
        eq(acctSale.gatewayProvider, provider),
        gte(acctSale.transactionDate, cutoff),
      ));
      const [settlements] = await db.select({
        total: sql<number>`coalesce(sum(${acctSettlement.grossOrdersMyrTotal}), 0)`,
      }).from(acctSettlement).where(and(
        eq(acctSettlement.gatewayAccountId, account.accountId),
        gte(acctSettlement.settlementDate, cutoff),
      ));
      const [adjustments] = await db.select({
        total: sql<number>`coalesce(sum(${acctAdjustment.bankImpactMyr}), 0)`,
      }).from(acctAdjustment)
        .innerJoin(acctSale, eq(acctSale.orderId, acctAdjustment.orderId))
        .where(and(
          eq(acctSale.gatewayProvider, provider),
          gte(acctAdjustment.createdAt, cutoff),
          sql`${acctAdjustment.settlementId} IS NULL`,
        ));
      balance += Number(sales?.total ?? 0) - Number(settlements?.total ?? 0) - Number(adjustments?.total ?? 0);
    } else {
      const [payouts] = await db.select({
        total: sql<number>`coalesce(sum(${acctSettlement.bankReceivedMyr}), 0)`,
      }).from(acctSettlement).where(and(
        eq(acctSettlement.bankAccountId, account.accountId),
        gte(acctSettlement.settlementDate, cutoff),
      ));
      const [ledger] = await db.select({
        total: sql<number>`coalesce(sum(${acctGeneralLedger.amountMyr}), 0)`,
      }).from(acctGeneralLedger).where(and(
        eq(acctGeneralLedger.cashAccountId, account.accountId),
        gte(acctGeneralLedger.entryDate, cutoff),
      ));
      const [incoming] = await db.select({
        total: sql<number>`coalesce(sum(${acctAccountTransfer.amountMyr}), 0)`,
      }).from(acctAccountTransfer).where(and(
        eq(acctAccountTransfer.toAccountId, account.accountId),
        gte(acctAccountTransfer.transferDate, cutoff),
      ));
      const [outgoing] = await db.select({
        total: sql<number>`coalesce(sum(${acctAccountTransfer.amountMyr}), 0)`,
      }).from(acctAccountTransfer).where(and(
        eq(acctAccountTransfer.fromAccountId, account.accountId),
        gte(acctAccountTransfer.transferDate, cutoff),
      ));
      const [refunds] = await db.select({
        total: sql<number>`coalesce(sum(${acctAdjustment.bankImpactMyr}), 0)`,
      }).from(acctAdjustment)
        .innerJoin(acctSettlement, eq(acctSettlement.settlementId, acctAdjustment.settlementId))
        .where(and(
          eq(acctSettlement.bankAccountId, account.accountId),
          gte(acctAdjustment.createdAt, cutoff),
        ));
      balance += Number(payouts?.total ?? 0)
        + Number(ledger?.total ?? 0)
        + Number(incoming?.total ?? 0)
        - Number(outgoing?.total ?? 0)
        - Number(refunds?.total ?? 0);
    }
    result.push({
      accountId: account.accountId,
      accountType: account.accountType,
      name: account.name,
      providerKey: account.providerKey,
      currency: account.currency,
      openingBalanceMyr: account.openingBalanceMyr,
      openingBalanceDate: account.openingBalanceDate.toISOString(),
      isActive: account.isActive,
      balanceMyr: round2(balance),
    });
  }
  return result;
}

export async function createFinancialAccount(
  database: D1Database,
  input: {
    accountId?: string;
    accountType: FinancialAccountType;
    name: string;
    providerKey?: string | null;
    currency?: string;
    openingBalanceMyr?: number;
    openingBalanceDateMs?: number;
    actorUserId?: string | null;
  },
) {
  const db = createDrizzleDb(database);
  const name = input.name.trim();
  if (!name || name.length > 100) throw new Error("FINANCIAL_ACCOUNT_NAME_INVALID");
  if (input.accountType !== "BANK" && input.accountType !== "GATEWAY") {
    throw new Error("FINANCIAL_ACCOUNT_TYPE_INVALID");
  }
  const providerKey = input.accountType === "GATEWAY" ? input.providerKey?.trim() : null;
  if (input.accountType === "GATEWAY" && (!providerKey || providerKey.length > 80)) {
    throw new Error("FINANCIAL_ACCOUNT_PROVIDER_REQUIRED");
  }
  const currency = (input.currency || "MYR").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error("FINANCIAL_ACCOUNT_CURRENCY_INVALID");
  if (currency !== "MYR") throw new Error("FINANCIAL_ACCOUNT_CURRENCY_UNSUPPORTED");
  const openingBalanceMyr = Number(input.openingBalanceMyr ?? 0);
  if (!Number.isFinite(openingBalanceMyr)) throw new Error("FINANCIAL_ACCOUNT_BALANCE_INVALID");
  const openingBalanceDateMs = Number(input.openingBalanceDateMs ?? Date.now());
  if (!Number.isFinite(openingBalanceDateMs)) throw new Error("DATE_INVALID");
  const accountId = input.accountId?.trim() || `ACC-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const now = new Date();
  await db.insert(acctFinancialAccount).values({
    accountId,
    accountType: input.accountType,
    name,
    providerKey: providerKey || null,
    currency,
    openingBalanceMyr: round2(openingBalanceMyr),
    openingBalanceDate: new Date(openingBalanceDateMs),
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });
  return { accountId, accountType: input.accountType, name, providerKey: providerKey || null };
}

export async function createAccountTransfer(
  database: D1Database,
  input: {
    transferDateMs: number;
    fromAccountId: string;
    toAccountId: string;
    amountMyr: number;
    reference?: string | null;
    notes?: string | null;
    actorUserId?: string | null;
  },
) {
  const db = createDrizzleDb(database);
  const fromId = input.fromAccountId.trim();
  const toId = input.toAccountId.trim();
  const amount = round2(Number(input.amountMyr));
  if (!fromId || !toId || fromId === toId) throw new Error("ACCOUNT_TRANSFER_ACCOUNTS_INVALID");
  if (!Number.isFinite(amount) || amount <= 0) throw new Error("ACCOUNT_TRANSFER_AMOUNT_INVALID");
  if (!Number.isFinite(input.transferDateMs)) throw new Error("DATE_INVALID");
  const ids = [fromId, toId];
  const accounts = await db.select().from(acctFinancialAccount)
    .where(inArray(acctFinancialAccount.accountId, ids));
  if (accounts.length !== 2 || accounts.some((a) => a.accountType !== "BANK" || !a.isActive)) {
    throw new Error("ACCOUNT_TRANSFER_ACCOUNT_INVALID");
  }
  const transferId = `TRF-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  await db.insert(acctAccountTransfer).values({
    transferId,
    transferDate: new Date(input.transferDateMs),
    fromAccountId: fromId,
    toAccountId: toId,
    amountMyr: amount,
    reference: input.reference?.trim() || null,
    notes: input.notes?.trim() || null,
    createdAt: new Date(),
    createdBy: input.actorUserId ?? null,
  });
  return { transferId, amountMyr: amount };
}
