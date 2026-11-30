import { and, asc, eq, lt, desc, or, inArray, isNull } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { acctAccount, acctGeneralLedger, acctJournalEntry, acctJournalLine, acctPersonalPurchase, acctSale } from "@/database/drizzle/schema-settlement";
import { order } from "@/database/drizzle/schema";
import { round2 } from "./fx";

export type UserAccountType = "BANK" | "GATEWAY_CLEARING";
export type JournalLineInput = {
  accountId: string;
  debitMyr?: number;
  creditMyr?: number;
  memo?: string;
};

const SYSTEM_ACCOUNTS = [
  ["SYS-SALES-REVENUE", "SALES_REVENUE", "Sales Revenue"],
  ["SYS-COGS", "COGS", "Cost of Goods Sold"],
  ["SYS-OPERATING-EXPENSE", "OPERATING_EXPENSE", "Operating Expenses"],
  ["SYS-SUPPLIER-PREPAID", "SUPPLIER_PREPAID", "Supplier Prepaid Assets"],
  ["SYS-GATEWAY-FEE", "GATEWAY_FEE", "Gateway Fees"],
  ["SYS-OTHER-INCOME", "OTHER_INCOME", "Other Income"],
  ["SYS-FX-GAIN", "FX_GAIN", "Realised FX Gain"],
  ["SYS-FX-LOSS", "FX_LOSS", "Realised FX Loss"],
  ["SYS-OWNER-CURRENT", "OWNER_CURRENT", "Owner Current Account"],
] as const;

function makeId(prefix: string) {
  return `${prefix}-${crypto.randomUUID()}`;
}

export async function ensureSystemAccount(database: D1Database, accountId: string) {
  const definition = SYSTEM_ACCOUNTS.find(([id]) => id === accountId);
  if (!definition) throw new Error("ACCOUNT_SYSTEM_TYPE_INVALID");
  const db = createDrizzleDb(database);
  const now = new Date();
  await db.insert(acctAccount).values({
    accountId: definition[0],
    accountType: definition[1],
    accountName: definition[2],
    currency: "MYR",
    openingBalanceMyr: 0,
    isSystem: true,
    isActive: true,
    createdAt: now,
    updatedAt: now,
  }).onConflictDoNothing();
  return definition[0];
}

export async function ensureGatewayClearingAccount(database: D1Database, providerKey: string) {
  const key = providerKey.trim().toUpperCase();
  if (!key) throw new Error("ACCOUNT_GATEWAY_PROVIDER_REQUIRED");
  const db = createDrizzleDb(database);
  const [existing] = await db.select({ accountId: acctAccount.accountId })
    .from(acctAccount)
    .where(and(
      eq(acctAccount.accountType, "GATEWAY_CLEARING"),
      eq(acctAccount.providerKey, key),
      eq(acctAccount.isActive, true),
    )).limit(1);
  if (existing) return existing.accountId;

  const now = new Date();
  const slug = key.replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32) || "OTHER";
  const accountId = `GW-${slug}`;
  await db.insert(acctAccount).values({
    accountId,
    accountType: "GATEWAY_CLEARING",
    accountName: `${key} Clearing`,
    providerKey: key,
    currency: "MYR",
    openingBalanceMyr: 0,
    isSystem: false,
    isActive: true,
    notes: "Automatically created clearing account. Confirm the merchant account mapping in Accounting.",
    createdAt: now,
    updatedAt: now,
  }).onConflictDoNothing();
  const [mapped] = await db.select({ accountId: acctAccount.accountId })
    .from(acctAccount)
    .where(and(
      eq(acctAccount.accountType, "GATEWAY_CLEARING"),
      eq(acctAccount.providerKey, key),
      eq(acctAccount.isActive, true),
    )).limit(1);
  if (!mapped) throw new Error("ACCOUNT_GATEWAY_PROVIDER_MAPPING_FAILED");
  return mapped.accountId;
}

export async function createAccountingAccount(
  database: D1Database,
  input: {
    accountType: UserAccountType;
    accountName: string;
    providerKey?: string | null;
    openingBalanceMyr?: number;
    openingBalanceDate?: Date | null;
    notes?: string | null;
  },
) {
  const name = input.accountName.trim();
  if (!name || name.length > 100) throw new Error("ACCOUNT_NAME_INVALID");
  const providerKey = input.accountType === "GATEWAY_CLEARING"
    ? (input.providerKey ?? "").trim().toUpperCase()
    : null;
  if (input.accountType === "GATEWAY_CLEARING" && !providerKey) {
    throw new Error("ACCOUNT_GATEWAY_PROVIDER_REQUIRED");
  }
  const opening = round2(Number(input.openingBalanceMyr ?? 0));
  if (!Number.isFinite(opening) || opening < 0) throw new Error("ACCOUNT_OPENING_BALANCE_INVALID");
  const openingDate = input.openingBalanceDate ?? new Date();
  if (Number.isNaN(openingDate.getTime())) throw new Error("ACCOUNT_OPENING_BALANCE_DATE_INVALID");

  const db = createDrizzleDb(database);
  if (providerKey) {
    const [existing] = await db.select({ accountId: acctAccount.accountId })
      .from(acctAccount)
      .where(and(eq(acctAccount.accountType, "GATEWAY_CLEARING"), eq(acctAccount.providerKey, providerKey), eq(acctAccount.isActive, true)))
      .limit(1);
    if (existing) throw new Error("ACCOUNT_GATEWAY_PROVIDER_ALREADY_MAPPED");
  }

  const now = new Date();
  const accountId = makeId(input.accountType === "BANK" ? "BANK" : "GW");
  const hasBankOpening = input.accountType === "BANK" && opening > 0;
  const ownerCurrentId = hasBankOpening ? await ensureSystemAccount(database, "SYS-OWNER-CURRENT") : null;
  const entryId = hasBankOpening ? makeId("JRN") : null;

  const statements: D1PreparedStatement[] = [
    database.prepare(`
      INSERT INTO "acctAccount" (
        "accountId", "accountType", "accountName", "providerKey", "currency",
        "openingBalanceMyr", "openingBalanceDate", "isSystem", "isActive",
        "notes", "createdAt", "updatedAt"
      ) VALUES (?, ?, ?, ?, 'MYR', ?, ?, 0, 1, ?, ?, ?)
    `).bind(
      accountId,
      input.accountType,
      name,
      providerKey,
      hasBankOpening ? 0 : opening,
      openingDate.getTime(),
      input.notes?.trim() || null,
      now.getTime(),
      now.getTime(),
    ),
  ];

  if (hasBankOpening && ownerCurrentId && entryId) {
    statements.push(
      database.prepare(`
        INSERT INTO "acctJournalEntry"
          ("entryId", "entryDate", "sourceType", "sourceId", "description", "createdAt", "createdBy")
        VALUES (?, ?, 'ACCOUNT_OPENING_BALANCE', ?, ?, ?, NULL)
      `).bind(
        entryId,
        openingDate.getTime(),
        accountId,
        `Opening bank balance — ${name}`,
        now.getTime(),
      ),
      database.prepare(`
        INSERT INTO "acctJournalLine" ("entryId", "accountId", "debitMyr", "creditMyr", "memo")
        VALUES (?, ?, ?, 0, 'Opening bank balance')
      `).bind(entryId, accountId, opening),
      database.prepare(`
        INSERT INTO "acctJournalLine" ("entryId", "accountId", "debitMyr", "creditMyr", "memo")
        VALUES (?, ?, 0, ?, 'Owner-funded opening balance')
      `).bind(entryId, ownerCurrentId, opening),
    );
  }
  await database.batch(statements);

  return {
    accountId,
    accountType: input.accountType,
    accountName: name,
    providerKey,
    openingBalanceMyr: opening,
    openingBalanceDate: openingDate,
    openingBalanceJournalId: entryId,
    openingBalanceContraAccountId: ownerCurrentId,
  };
}

