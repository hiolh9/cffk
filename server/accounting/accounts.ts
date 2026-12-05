import { and, asc, eq, gte, lt, desc, or, inArray, isNull, isNotNull, ne } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { acctAccount, acctGeneralLedger, acctJournalEntry, acctJournalLine, acctPersonalPurchase, acctSale } from "@/database/drizzle/schema-settlement";
import { order, supplierBinding, supplierOrder } from "@/database/drizzle/schema";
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
  ["SYS-PAYMENT-FEE", "OPERATING_EXPENSE", "Payment / FX Fees"],
  ["SYS-SUPPLIER-PREPAID", "SUPPLIER_PREPAID", "Supplier Prepaid Assets"],
  ["SYS-GATEWAY-FEE", "GATEWAY_FEE", "Gateway Fees"],
  ["SYS-OTHER-INCOME", "OTHER_INCOME", "Other Income"],
  ["SYS-FX-GAIN", "FX_GAIN", "Realised FX Gain"],
  ["SYS-FX-LOSS", "FX_LOSS", "Realised FX Loss"],
  ["SYS-OWNER-CURRENT", "OWNER_CURRENT", "Owner Current Account"],
  ["SYS-OWNER-CLEARING", "OWNER_CLEARING", "Owner Clearing — Funds Held by Owner"],
  ["SYS-OWNER-CAPITAL", "OWNER_CAPITAL", "Owner Capital — Proprietor Equity"],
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
      accountId, input.accountType, name, providerKey,
      hasBankOpening ? 0 : opening, openingDate.getTime(),
      input.notes?.trim() || null, now.getTime(), now.getTime(),
    ),
  ];

  if (hasBankOpening && ownerCurrentId && entryId) {
    statements.push(
      database.prepare(`
        INSERT INTO "acctJournalEntry"
          ("entryId", "entryDate", "sourceType", "sourceId", "description", "createdAt", "createdBy")
        VALUES (?, ?, 'ACCOUNT_OPENING_BALANCE', ?, ?, ?, NULL)
      `).bind(entryId, openingDate.getTime(), accountId, `Opening bank balance — ${name}`, now.getTime()),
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

export async function listAccountingAccounts(database: D1Database, asOfDate?: Date) {
  const db = createDrizzleDb(database);
  const accounts = await db.select().from(acctAccount)
    .orderBy(asc(acctAccount.accountType), asc(acctAccount.accountName));
  const journalQuery = db
    .select({
      accountId: acctJournalLine.accountId,
      debitMyr: acctJournalLine.debitMyr,
      creditMyr: acctJournalLine.creditMyr,
      entryDate: acctJournalEntry.entryDate,
    })
    .from(acctJournalLine)
    .innerJoin(acctJournalEntry, eq(acctJournalEntry.entryId, acctJournalLine.entryId));
  const lines = await (asOfDate
    ? journalQuery.where(lt(acctJournalEntry.entryDate, asOfDate))
    : journalQuery);
  const effectiveDateByAccount = new Map(accounts.map((account) => [
    account.accountId,
    account.openingBalanceDate?.getTime(),
  ]));
  const netByAccount = new Map<string, number>();
  for (const line of lines) {
    const effectiveDate = effectiveDateByAccount.get(line.accountId);
    if (effectiveDate !== undefined && line.entryDate.getTime() < effectiveDate) continue;
    netByAccount.set(line.accountId, round2(
      (netByAccount.get(line.accountId) ?? 0) + Number(line.debitMyr || 0) - Number(line.creditMyr || 0),
    ));
  }

  // Legacy pre-journal owner advances remain in the signed general ledger.
  // Include them in the new Owner Current Account balance so migration does
  // not make previously recorded personal advances disappear from the UI.
  const legacyOwnerRows = await db.select({
    type: acctGeneralLedger.type,
    amountMyr: acctGeneralLedger.amountMyr,
  }).from(acctGeneralLedger).where(and(
    isNull(acctGeneralLedger.journalEntryId),
    inArray(acctGeneralLedger.type, [
      "Expense_Personal_Advance", "Cogs_Personal_Advance",
      "Prepayment_Personal_Advance", "Reimburse_Owner",
    ]),
    asOfDate ? lt(acctGeneralLedger.entryDate, asOfDate) : undefined,
  ));
  const legacyOwnerBalance = round2(legacyOwnerRows.reduce((balance, row) => {
    const amount = Math.abs(Number(row.amountMyr) || 0);
    return row.type === "Reimburse_Owner" ? balance - amount : balance + amount;
  }, 0));

  // Legacy supplier-wallet activity is stored in acctGeneralLedger rather than
  // journal lines. Bring only unjournaled rows into the Supplier Prepaid control
  // account; crypto, Owner Clearing, and newly journalized Owner-funded top-ups
  // already flow through journal lines and must not be counted twice.
  const supplierPrepaidAccount = accounts.find((account) => account.accountId === "SYS-SUPPLIER-PREPAID");
  const supplierPrepaidFrom = supplierPrepaidAccount?.openingBalanceDate?.getTime();
  const legacyPrepaidRows = await db.select({
    type: acctGeneralLedger.type,
    amountMyr: acctGeneralLedger.amountMyr,
    entryDate: acctGeneralLedger.entryDate,
  }).from(acctGeneralLedger).where(and(
    isNull(acctGeneralLedger.journalEntryId),
    inArray(acctGeneralLedger.type, [
      "Prepayment", "Prepayment_Personal_Advance", "Prepayment_Owner_Capital",
      "Prepayment_Refund", "Prepayment_Consumption",
    ]),
    supplierPrepaidFrom !== undefined
      ? gte(acctGeneralLedger.entryDate, new Date(supplierPrepaidFrom))
      : undefined,
    asOfDate ? lt(acctGeneralLedger.entryDate, asOfDate) : undefined,
  ));
  const legacySupplierPrepaidBalance = round2(legacyPrepaidRows.reduce((balance, row) => {
    const amount = Math.abs(Number(row.amountMyr) || 0);
    if (row.type === "Prepayment_Refund") return balance + amount;
    if (row.type === "Prepayment_Consumption") return balance - amount;
    return balance + amount;
  }, 0));

  // API supplier orders debit the supplier's prepaid wallet when their COGS
  // is applied to the paid order. They are represented by order COGS plus a
  // supplierOrder task, not a legacy Prepayment_Consumption GL row. Match the
  // supplier-wallet statement rules: LOCAL_PREPAID only, AUTO tasks only, and
  // one supplierOrder per order (enforced by supplierOrder_order_unique).
  const apiCogsRows = await db.select({
    cogsAmountMyrCents: order.cogsAmountMyrCents,
  }).from(supplierOrder)
    .innerJoin(order, eq(order.id, supplierOrder.orderId))
    .innerJoin(supplierBinding, eq(supplierBinding.id, supplierOrder.supplierBindingId))
    .where(and(
      eq(order.cogsSource, "LOCAL_PREPAID"),
      ne(order.fulfillmentModeSnapshot, "MANUAL"),
      isNotNull(order.paidAt),
      supplierPrepaidFrom !== undefined
        ? gte(order.paidAt, new Date(supplierPrepaidFrom))
        : undefined,
      asOfDate ? lt(order.paidAt, asOfDate) : undefined,
    ));
  const apiSupplierCogsMyr = round2(apiCogsRows.reduce((sum, row) => {
    const cents = Number(row.cogsAmountMyrCents ?? 0);
    return Number.isFinite(cents) && cents > 0 ? sum + cents / 100 : sum;
  }, 0));
  const supplierPrepaidBalanceFromAllSources = round2(legacySupplierPrepaidBalance - apiSupplierCogsMyr);

  // Older manual GL entries can identify the affected bank account directly.
  // The signed amount convention is positive inflow / negative outflow.
  const legacyBankRows = await db.select({
    bankAccountId: acctGeneralLedger.bankAccountId,
    amountMyr: acctGeneralLedger.amountMyr,
    entryDate: acctGeneralLedger.entryDate,
  }).from(acctGeneralLedger).where(and(
    isNull(acctGeneralLedger.journalEntryId),
    asOfDate ? lt(acctGeneralLedger.entryDate, asOfDate) : undefined,
  ));
  const legacyBankBalances = new Map<string, number>();
  for (const row of legacyBankRows) {
    const bankAccountId = row.bankAccountId;
    if (!bankAccountId) continue;
    const effectiveDate = effectiveDateByAccount.get(bankAccountId);
    if (effectiveDate !== undefined && row.entryDate.getTime() < effectiveDate) continue;
    legacyBankBalances.set(
      bankAccountId,
      round2((legacyBankBalances.get(bankAccountId) ?? 0) + Number(row.amountMyr || 0)),
    );
  }

  return accounts.map((account) => {
    const debitNormal = ["BANK", "GATEWAY_CLEARING", "SUPPLIER_PREPAID", "OWNER_CLEARING", "DIGITAL_ASSET", "COGS", "GATEWAY_FEE", "OPERATING_EXPENSE", "FX_LOSS"].includes(account.accountType);
    const movement = netByAccount.get(account.accountId) ?? 0;
    const signedMovement = debitNormal ? movement : -movement;
    const openingIsEffective = !asOfDate || !account.openingBalanceDate || account.openingBalanceDate < asOfDate;
    return {
      ...account,
      balanceMyr: round2(
        (openingIsEffective ? Number(account.openingBalanceMyr || 0) : 0) + signedMovement +
        (account.accountType === "OWNER_CURRENT" ? legacyOwnerBalance : 0) +
        (account.accountType === "SUPPLIER_PREPAID" ? supplierPrepaidBalanceFromAllSources : 0) +
        (account.accountType === "BANK" ? (legacyBankBalances.get(account.accountId) ?? 0) : 0),
      ),
    };
  });
}

/**
 * Append an immutable, balanced double-entry journal. D1 batch executes all
 * statements atomically. Each line must contain either a debit or a credit.
 */
export async function writeBalancedJournal(
  database: D1Database,
  input: {
    entryId?: string;
    entryDate: Date;
    sourceType: string;
    sourceId: string;
    description: string;
    createdBy?: string | null;
    lines: JournalLineInput[];
  },
) {
  const lines = input.lines.map((line) => ({
    accountId: line.accountId,
    debitMyr: round2(Number(line.debitMyr ?? 0)),
    creditMyr: round2(Number(line.creditMyr ?? 0)),
    memo: line.memo?.trim() || null,
  }));
  if (!input.sourceType.trim() || !input.sourceId.trim() || !input.description.trim()) {
    throw new Error("JOURNAL_REFERENCE_REQUIRED");
  }
  if (lines.length < 2 || lines.some((line) =>
    !line.accountId ||
    !Number.isFinite(line.debitMyr) ||
    !Number.isFinite(line.creditMyr) ||
    line.debitMyr < 0 ||
    line.creditMyr < 0 ||
    ((line.debitMyr > 0) === (line.creditMyr > 0))
  )) throw new Error("JOURNAL_LINE_INVALID");
  const debits = round2(lines.reduce((sum, line) => sum + line.debitMyr, 0));
  const credits = round2(lines.reduce((sum, line) => sum + line.creditMyr, 0));
  if (Math.abs(debits - credits) > 0.009) throw new Error("JOURNAL_NOT_BALANCED");

  const db = createDrizzleDb(database);
  const [existing] = await db.select({ entryId: acctJournalEntry.entryId })
    .from(acctJournalEntry)
    .where(and(eq(acctJournalEntry.sourceType, input.sourceType), eq(acctJournalEntry.sourceId, input.sourceId)))
    .limit(1);
  if (existing) return { entryId: existing.entryId, alreadyRecorded: true };

  const now = new Date();
  const entryId = input.entryId ?? makeId("JRN");
  const statements = [
    database.prepare(
      "INSERT INTO acctJournalEntry (entryId, entryDate, sourceType, sourceId, description, createdAt, createdBy) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).bind(entryId, input.entryDate.getTime(), input.sourceType, input.sourceId, input.description.trim(), now.getTime(), input.createdBy ?? null),
    ...lines.map((line) => database.prepare(
      "INSERT INTO acctJournalLine (entryId, accountId, debitMyr, creditMyr, memo) VALUES (?, ?, ?, ?, ?)",
    ).bind(entryId, line.accountId, line.debitMyr, line.creditMyr, line.memo)),
  ];
  await database.batch(statements);
  return { entryId, alreadyRecorded: false };
}

export async function createBankTransfer(
  database: D1Database,
  input: {
    fromBankAccountId: string;
    toBankAccountId: string;
    amountMyr: number;
    transferDate: Date;
    /** Required bank statement reference; used as the idempotency key for this source account. */
    reference: string;
    notes?: string | null;
    createdBy?: string | null;
  },
) {
  const fromId = input.fromBankAccountId.trim();
  const toId = input.toBankAccountId.trim();
  const amountMyr = round2(Number(input.amountMyr));
  const reference = input.reference.trim();
  if (!fromId || !toId || fromId === toId) throw new Error("BANK_TRANSFER_ACCOUNTS_INVALID");
  if (!Number.isFinite(amountMyr) || amountMyr <= 0) throw new Error("BANK_TRANSFER_AMOUNT_INVALID");
  if (Number.isNaN(input.transferDate.getTime())) throw new Error("BANK_TRANSFER_DATE_INVALID");
  if (!reference || reference.length > 200) throw new Error("BANK_TRANSFER_REFERENCE_REQUIRED");

  const db = createDrizzleDb(database);
  const [fromBank] = await db.select().from(acctAccount).where(eq(acctAccount.accountId, fromId)).limit(1);
  const [toBank] = await db.select().from(acctAccount).where(eq(acctAccount.accountId, toId)).limit(1);
  if (!fromBank || fromBank.accountType !== "BANK" || !fromBank.isActive) {
    throw new Error("BANK_TRANSFER_SOURCE_INVALID");
  }
  if (!toBank || toBank.accountType !== "BANK" || !toBank.isActive) {
    throw new Error("BANK_TRANSFER_DESTINATION_INVALID");
  }

  const sourceId = `${fromId}:${reference.toUpperCase()}`;
  const result = await writeBalancedJournal(database, {
    entryDate: input.transferDate,
    sourceType: "BANK_TRANSFER",
    sourceId,
    description: `Bank transfer ${reference}`,
    createdBy: input.createdBy,
    lines: [
      { accountId: toId, debitMyr: amountMyr, memo: input.notes?.trim() || "Funds received into destination bank" },
      { accountId: fromId, creditMyr: amountMyr, memo: input.notes?.trim() || "Funds sent from source bank" },
    ],
  });

  // Verify the stored payload after writeBalancedJournal returns too: on a
  // concurrent retry it may find an entry created after our first request.
  const [entry] = await db.select({
    entryId: acctJournalEntry.entryId,
    entryDate: acctJournalEntry.entryDate,
  }).from(acctJournalEntry).where(and(
    eq(acctJournalEntry.sourceType, "BANK_TRANSFER"),
    eq(acctJournalEntry.sourceId, sourceId),
  )).limit(1);
  const lines = entry
    ? await db.select().from(acctJournalLine).where(eq(acctJournalLine.entryId, entry.entryId))
    : [];
  const destinationLine = lines.find((line) => line.accountId === toId);
  const sourceLine = lines.find((line) => line.accountId === fromId);
  const matches = Boolean(
    entry &&
    entry.entryDate.getTime() === input.transferDate.getTime() &&
    lines.length === 2 &&
    destinationLine &&
    sourceLine &&
    Math.abs(Number(destinationLine.debitMyr) - amountMyr) < 0.009 &&
    Number(destinationLine.creditMyr) === 0 &&
    Math.abs(Number(sourceLine.creditMyr) - amountMyr) < 0.009 &&
    Number(sourceLine.debitMyr) === 0
  );
  if (!matches || !entry) throw new Error("BANK_TRANSFER_REFERENCE_REUSED");

  return {
    transferId: sourceId,
    journalEntryId: entry.entryId,
    fromBankAccountId: fromId,
    toBankAccountId: toId,
    amountMyr,
    alreadyRecorded: result.alreadyRecorded,
  };
}

/**
 * Record business money transferred to the proprietor's personal account
 * solely to make business payments. This is an asset reclassification:
 * Dr Owner Clearing / Cr Business Bank — not Owner Drawing or Owner Advance.
 * The bank reference is the idempotency key within the source bank account.
 */
export async function createOwnerClearingTransfer(
  database: D1Database,
  input: {
    bankAccountId: string;
    amountMyr: number;
    transferDate: Date;
    bankReference: string;
    notes?: string | null;
    createdBy?: string | null;
  },
) {
  const bankId = input.bankAccountId.trim();
  const amountMyr = round2(Number(input.amountMyr));
  const reference = input.bankReference.trim();
  if (!bankId) throw new Error("OWNER_CLEARING_BANK_REQUIRED");
  if (!Number.isFinite(amountMyr) || amountMyr <= 0) throw new Error("OWNER_CLEARING_AMOUNT_INVALID");
  if (Number.isNaN(input.transferDate.getTime())) throw new Error("OWNER_CLEARING_DATE_INVALID");
  if (!reference || reference.length > 200) throw new Error("OWNER_CLEARING_REFERENCE_REQUIRED");

  const db = createDrizzleDb(database);
  const [bank] = await db.select().from(acctAccount)
    .where(eq(acctAccount.accountId, bankId)).limit(1);
  if (!bank || bank.accountType !== "BANK" || !bank.isActive) {
    throw new Error("OWNER_CLEARING_BANK_INVALID");
  }

  const clearingAccountId = await ensureSystemAccount(database, "SYS-OWNER-CLEARING");
  const sourceId = bankId + ":" + reference.toLowerCase();
  const [existing] = await db.select({ entryId: acctJournalEntry.entryId })
    .from(acctJournalEntry)
    .where(and(
      eq(acctJournalEntry.sourceType, "OWNER_CLEARING_TRANSFER"),
      eq(acctJournalEntry.sourceId, sourceId),
    )).limit(1);

  if (existing) {
    const lines = await db.select().from(acctJournalLine)
      .where(eq(acctJournalLine.entryId, existing.entryId));
    const clearingLine = lines.find((line) => line.accountId === clearingAccountId);
    const bankLine = lines.find((line) => line.accountId === bankId);
    const matches = Boolean(
      clearingLine && bankLine &&
      Math.abs(Number(clearingLine.debitMyr) - amountMyr) < 0.009 &&
      Number(clearingLine.creditMyr) === 0 &&
      Math.abs(Number(bankLine.creditMyr) - amountMyr) < 0.009 &&
      Number(bankLine.debitMyr) === 0
    );
    if (!matches) throw new Error("OWNER_CLEARING_TRANSFER_REFERENCE_REUSED");
    return { transferId: sourceId, journalEntryId: existing.entryId, amountMyr, alreadyRecorded: true };
  }

  const result = await writeBalancedJournal(database, {
    entryDate: input.transferDate,
    sourceType: "OWNER_CLEARING_TRANSFER",
    sourceId,
    description: "Business funds transferred to owner-held clearing — " + reference,
    createdBy: input.createdBy,
    lines: [
      { accountId: clearingAccountId, debitMyr: amountMyr, memo: input.notes?.trim() || "Business funds temporarily held in proprietor's personal account" },
      { accountId: bankId, creditMyr: amountMyr, memo: "Business bank transfer " + reference },
    ],
  });

  // Verify the journal after posting as well. Two concurrent requests can both
  // pass the initial lookup; the source unique key ensures only one is stored,
  // and this post-write check prevents a retry from accepting a different amount.
  const [posted] = await db.select({ entryId: acctJournalEntry.entryId })
    .from(acctJournalEntry)
    .where(and(
      eq(acctJournalEntry.sourceType, "OWNER_CLEARING_TRANSFER"),
      eq(acctJournalEntry.sourceId, sourceId),
    )).limit(1);
  const postedLines = posted
    ? await db.select().from(acctJournalLine).where(eq(acctJournalLine.entryId, posted.entryId))
    : [];
  const postedClearingLine = postedLines.find((line) => line.accountId === clearingAccountId);
  const postedBankLine = postedLines.find((line) => line.accountId === bankId);
  const postedMatches = Boolean(
    posted &&
    postedLines.length === 2 &&
    postedClearingLine &&
    postedBankLine &&
    Math.abs(Number(postedClearingLine.debitMyr) - amountMyr) < 0.009 &&
    Number(postedClearingLine.creditMyr) === 0 &&
    Math.abs(Number(postedBankLine.creditMyr) - amountMyr) < 0.009 &&
    Number(postedBankLine.debitMyr) === 0
  );
  if (!postedMatches || !posted) {
    throw new Error("OWNER_CLEARING_TRANSFER_REFERENCE_REUSED");
  }

  return {
    transferId: sourceId,
    journalEntryId: posted.entryId,
    amountMyr,
    alreadyRecorded: result.alreadyRecorded,
  };
}

export async function recordPaidSaleJournal(
  database: D1Database,
  input: {
    orderId: string;
    gatewayProvider: string | null;
    transactionDate: Date;
    revenueMyr: number;
    directBankAccountId?: string | null;
    createdBy?: string | null;
  },
) {
  const revenueAccountId = await ensureSystemAccount(database, "SYS-SALES-REVENUE");
  let receivingAccountId: string;
  let receivingMemo: string;
  if (input.directBankAccountId) {
    const db = createDrizzleDb(database);
    const [bank] = await db.select({ accountId: acctAccount.accountId, accountType: acctAccount.accountType, isActive: acctAccount.isActive })
      .from(acctAccount).where(eq(acctAccount.accountId, input.directBankAccountId)).limit(1);
    if (!bank || bank.accountType !== "BANK" || !bank.isActive) {
      throw new Error("ACCOUNT_DIRECT_DEPOSIT_BANK_INVALID");
    }
    receivingAccountId = bank.accountId;
    receivingMemo = "Direct customer bank transfer received";
  } else {
    receivingAccountId = await ensureGatewayClearingAccount(database, input.gatewayProvider || "UNKNOWN");
    receivingMemo = "Gateway funds pending payout";
  }
  return writeBalancedJournal(database, {
    entryDate: input.transactionDate,
    sourceType: "PAID_SALE",
    sourceId: input.orderId,
    description: `Customer payment for order ${input.orderId}`,
    createdBy: input.createdBy,
    lines: [
      { accountId: receivingAccountId, debitMyr: input.revenueMyr, memo: receivingMemo },
      { accountId: revenueAccountId, creditMyr: input.revenueMyr, memo: "Net customer amount charged" },
    ],
  });
}


export function derivePersonalPurchaseAmounts(input: {
  currency: string;
  originalAmount: number;
  amountMyr: number;
  paymentFeeMyr?: number;
}) {
  const currency = input.currency.trim().toUpperCase();
  const originalAmount = round2(Number(input.originalAmount));
  const amountMyr = round2(Number(input.amountMyr));
  const paymentFeeMyr = round2(Number(input.paymentFeeMyr ?? 0));
  const productAmountMyr = round2(amountMyr - paymentFeeMyr);
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error("PERSONAL_PURCHASE_CURRENCY_INVALID");
  if (
    ![originalAmount, amountMyr, paymentFeeMyr, productAmountMyr].every(Number.isFinite)
    || originalAmount <= 0
    || amountMyr <= 0
    || paymentFeeMyr < 0
    || productAmountMyr <= 0
  ) {
    throw new Error("PERSONAL_PURCHASE_AMOUNT_INVALID");
  }
  // The supplier goods amount is the MYR debit less the separate MYR payment fee.
  // For an MYR-denominated purchase, the source amount must equal that goods value.
  if (currency === "MYR" && Math.abs(originalAmount - productAmountMyr) > 0.01) {
    throw new Error("PERSONAL_PURCHASE_MYR_AMOUNT_MISMATCH");
  }
  const exchangeRateToMyr = currency === "MYR"
    ? 1
    : Number((productAmountMyr / originalAmount).toFixed(6));
  if (!Number.isFinite(exchangeRateToMyr) || exchangeRateToMyr <= 0) {
    throw new Error("PERSONAL_PURCHASE_FX_INVALID");
  }
  return { currency, originalAmount, exchangeRateToMyr, productAmountMyr, paymentFeeMyr, amountMyr };
}

export async function createPersonalPurchase(
  database: D1Database,
  input: {
    orderReference: string;
    supplierName: string;
    supplierOrderRef?: string | null;
    purchaseDate: Date;
    currency: string;
    originalAmount: number;
    /** Actual MYR amount debited, including any MYR payment / conversion fee. */
    amountMyr: number;
    /** MYR-only fee charged separately from the foreign-currency goods value. */
    paymentFeeMyr?: number;
    /** Accepted for backwards compatibility; the effective rate is now derived from goods value only. */
    exchangeRateToMyr?: number;
    paymentChannel?: string | null;
    invoiceRef?: string | null;
    receiptUrl?: string | null;
    notes?: string | null;
    isTaxDeductible: boolean;
    paidBy?: "OWNER" | "OWNER_CLEARING" | "OWNER_CAPITAL" | "BUSINESS";
    bankAccountId?: string | null;
    createdBy?: string | null;
  },
) {
  const db = createDrizzleDb(database);
  const orderReference = input.orderReference.trim();
  if (!orderReference) throw new Error("PERSONAL_PURCHASE_ORDER_NOT_FOUND");
  const [source] = await db.select({ id: order.id, orderNo: order.orderNo, invoiceNo: order.invoiceNo, cogsAmountMyrCents: order.cogsAmountMyrCents, paymentStatus: order.paymentStatus })
    .from(order).where(or(eq(order.orderNo, orderReference), eq(order.invoiceNo, orderReference))).limit(1);
  if (!source) throw new Error("PERSONAL_PURCHASE_ORDER_NOT_FOUND");
  if (source.paymentStatus !== "PAID") throw new Error("PERSONAL_PURCHASE_ORDER_NOT_PAID");
  const supplierName = input.supplierName.trim();
  const {
    currency,
    originalAmount,
    exchangeRateToMyr,
    productAmountMyr,
    paymentFeeMyr,
    amountMyr,
  } = derivePersonalPurchaseAmounts(input);
  if (!supplierName || supplierName.length > 100) throw new Error("PERSONAL_PURCHASE_SUPPLIER_INVALID");

  const paidBy = input.paidBy ?? "OWNER";
  if (paidBy !== "OWNER" && paidBy !== "OWNER_CLEARING" && paidBy !== "OWNER_CAPITAL" && paidBy !== "BUSINESS") {
    throw new Error("PERSONAL_PURCHASE_PAID_BY_INVALID");
  }
  if (Number.isNaN(input.purchaseDate.getTime())) {
    throw new Error("PERSONAL_PURCHASE_DATE_INVALID");
  }

  const purchaseId = makeId("PP");
  const now = new Date();
  const cogsAccountId = await ensureSystemAccount(database, "SYS-COGS");
  let fundingAccountId: string;
  let fundingMemo: string;
  if (paidBy === "BUSINESS") {
    const bankAccountId = input.bankAccountId?.trim();
    if (!bankAccountId) throw new Error("PERSONAL_PURCHASE_BANK_REQUIRED");
    const [bank] = await db.select({
      accountId: acctAccount.accountId,
      accountType: acctAccount.accountType,
      isActive: acctAccount.isActive,
    }).from(acctAccount).where(eq(acctAccount.accountId, bankAccountId)).limit(1);
    if (!bank || bank.accountType !== "BANK" || !bank.isActive) {
      throw new Error("PERSONAL_PURCHASE_BANK_INVALID");
    }
    fundingAccountId = bank.accountId;
    fundingMemo = "Business bank paid supplier including MYR payment fee";
  } else if (paidBy === "OWNER_CLEARING") {
    fundingAccountId = await ensureSystemAccount(database, "SYS-OWNER-CLEARING");
    fundingMemo = "Business funds previously transferred to owner-held clearing";
  } else if (paidBy === "OWNER_CAPITAL") {
    fundingAccountId = await ensureSystemAccount(database, "SYS-OWNER-CAPITAL");
    fundingMemo = "Owner permanently contributed personal funds as business capital";
  } else {
    fundingAccountId = await ensureSystemAccount(database, "SYS-OWNER-CURRENT");
    fundingMemo = "Owner personally paid supplier including MYR payment fee";
  }
  const paymentFeeAccountId = paymentFeeMyr > 0
    ? await ensureSystemAccount(database, "SYS-PAYMENT-FEE")
    : null;
  const purchaseOrderRef = input.supplierOrderRef?.trim() || null;
  if (purchaseOrderRef) {
    const [duplicate] = await db.select({ purchaseId: acctPersonalPurchase.purchaseId })
      .from(acctPersonalPurchase)
      .where(and(
        eq(acctPersonalPurchase.supplierName, supplierName),
        eq(acctPersonalPurchase.supplierOrderRef, purchaseOrderRef),
      )).limit(1);
    if (duplicate) throw new Error("PERSONAL_PURCHASE_DUPLICATE_SUPPLIER_REF");
  }
  const [sale] = await db.select({ orderId: acctSale.orderId })
    .from(acctSale).where(eq(acctSale.sourceOrderPk, source.id)).limit(1);
  if (!sale) throw new Error("PERSONAL_PURCHASE_ACCOUNTING_SALE_NOT_FOUND");
  const journalEntryId = makeId("JRN");
  const fundingLabel = paidBy === "OWNER"
    ? "Owner-funded"
    : paidBy === "OWNER_CLEARING"
      ? "Owner-clearing-funded"
      : paidBy === "OWNER_CAPITAL"
        ? "Owner-capital-funded"
        : "Business-bank-funded";
  const description = `${fundingLabel} ${supplierName} purchase for ${source.invoiceNo || source.orderNo}`;

  // Purchases are entered by calendar date. Check the Owner Clearing balance
  // through the end of that date and gate the journal insert itself, so
  // concurrent admin requests cannot spend the same clearing funds twice.
  const purchaseDateCutoff = Date.UTC(
    input.purchaseDate.getUTCFullYear(),
    input.purchaseDate.getUTCMonth(),
    input.purchaseDate.getUTCDate() + 1,
  ) - 1;
  const journalEntryInsert = paidBy === "OWNER_CLEARING"
    ? database.prepare(`
      INSERT INTO acctJournalEntry
        (entryId, entryDate, sourceType, sourceId, description, createdAt, createdBy)
      SELECT ?, ?, ?, ?, ?, ?, ?
      WHERE EXISTS (
        SELECT 1
        FROM acctAccount AS clearing
        WHERE clearing.accountId = ?
          AND clearing.isActive = 1
          AND ROUND(
            CASE
              WHEN clearing.openingBalanceDate IS NULL OR clearing.openingBalanceDate <= ?
                THEN clearing.openingBalanceMyr
              ELSE 0
            END
            + COALESCE((
              SELECT SUM(line.debitMyr - line.creditMyr)
              FROM acctJournalLine AS line
              INNER JOIN acctJournalEntry AS journal ON journal.entryId = line.entryId
              WHERE line.accountId = clearing.accountId
                AND journal.entryDate <= ?
                AND (clearing.openingBalanceDate IS NULL OR journal.entryDate >= clearing.openingBalanceDate)
            ), 0),
            2
          ) >= ?
      )
    `).bind(
      journalEntryId, input.purchaseDate.getTime(), "PERSONAL_TAOBAO_PURCHASE",
      purchaseId, description, now.getTime(), input.createdBy ?? null,
      fundingAccountId, purchaseDateCutoff, purchaseDateCutoff, amountMyr,
    )
    : database.prepare(
      "INSERT INTO acctJournalEntry (entryId, entryDate, sourceType, sourceId, description, createdAt, createdBy) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).bind(
      journalEntryId, input.purchaseDate.getTime(), "PERSONAL_TAOBAO_PURCHASE",
      purchaseId, description, now.getTime(), input.createdBy ?? null,
    );

  const statements = [
    journalEntryInsert,
    database.prepare(
      "INSERT INTO acctJournalLine (entryId, accountId, debitMyr, creditMyr, memo) SELECT ?, ?, ?, 0, ? WHERE EXISTS (SELECT 1 FROM acctJournalEntry WHERE entryId = ?)",
    ).bind(journalEntryId, cogsAccountId, productAmountMyr, input.notes?.trim() || "Customer-specific digital product procurement", journalEntryId),
    ...(paymentFeeAccountId ? [database.prepare(
      "INSERT INTO acctJournalLine (entryId, accountId, debitMyr, creditMyr, memo) SELECT ?, ?, ?, 0, ? WHERE EXISTS (SELECT 1 FROM acctJournalEntry WHERE entryId = ?)",
    ).bind(journalEntryId, paymentFeeAccountId, paymentFeeMyr, "MYR payment / currency conversion fee", journalEntryId)] : []),
    database.prepare(
      "INSERT INTO acctJournalLine (entryId, accountId, debitMyr, creditMyr, memo) SELECT ?, ?, 0, ?, ? WHERE EXISTS (SELECT 1 FROM acctJournalEntry WHERE entryId = ?)",
    ).bind(journalEntryId, fundingAccountId, amountMyr, fundingMemo, journalEntryId),
    ...(paymentFeeMyr > 0 ? [database.prepare(
      "INSERT INTO acctGeneralLedger (entryId, entryDate, type, description, journalEntryId, amountMyr, isTaxDeductible, createdAt, createdBy, updatedAt) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM acctJournalEntry WHERE entryId = ?)",
    ).bind(
      makeId("GL"),
      input.purchaseDate.getTime(),
      paidBy === "OWNER" ? "Expense_Personal_Advance" : "Expense",
      `MYR payment / currency conversion fee for ${supplierName} / ${source.invoiceNo || source.orderNo}`,
      journalEntryId,
      -paymentFeeMyr,
      input.isTaxDeductible ? 1 : 0,
      now.getTime(),
      input.createdBy ?? null,
      now.getTime(),
      journalEntryId,
    )] : []),
    database.prepare(
      "INSERT INTO acctPersonalPurchase (purchaseId, sourceOrderPk, orderNo, supplierName, supplierOrderRef, purchaseDate, currency, originalAmount, exchangeRateToMyr, amountMyr, paymentFeeMyr, paidBy, paymentChannel, bankAccountId, invoiceRef, receiptUrl, notes, isTaxDeductible, reimbursementMyr, reimbursedAt, createdAt, createdBy, updatedAt) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM acctJournalEntry WHERE entryId = ?)",
    ).bind(
      purchaseId, source.id, source.invoiceNo || source.orderNo, supplierName, purchaseOrderRef,
      input.purchaseDate.getTime(), currency, originalAmount, exchangeRateToMyr, amountMyr, paymentFeeMyr, paidBy,
      input.paymentChannel?.trim() || null, paidBy === "BUSINESS" ? input.bankAccountId!.trim() : null, input.invoiceRef?.trim() || null,
      input.receiptUrl?.trim() || null, input.notes?.trim() || null,
      input.isTaxDeductible ? 1 : 0, 0, null, now.getTime(), input.createdBy ?? null, now.getTime(),
      journalEntryId,
    ),
    database.prepare(
      'UPDATE "order" SET cogsAmountMyrCents = COALESCE(cogsAmountMyrCents, 0) + ?, cogsSource = ?, updatedAt = ? WHERE id = ? AND EXISTS (SELECT 1 FROM acctJournalEntry WHERE entryId = ?)',
    ).bind(Math.round(productAmountMyr * 100), currency === "MYR" ? "LOCAL_PREPAID" : "CROSS_BORDER", now.getTime(), source.id, journalEntryId),
  ];
  await database.batch(statements);
  if (paidBy === "OWNER_CLEARING") {
    const [posted] = await db.select({ entryId: acctJournalEntry.entryId })
      .from(acctJournalEntry)
      .where(eq(acctJournalEntry.entryId, journalEntryId))
      .limit(1);
    if (!posted) throw new Error("PERSONAL_PURCHASE_OWNER_CLEARING_INSUFFICIENT");
  }
  return {
    purchaseId,
    orderNo: source.invoiceNo || source.orderNo,
    journalEntryId,
    currency,
    originalAmount,
    exchangeRateToMyr,
    productAmountMyr,
    paymentFeeMyr,
    amountMyr,
    paidBy,
  };
}

export async function listPersonalPurchases(database: D1Database) {
  const db = createDrizzleDb(database);
  return db.select().from(acctPersonalPurchase).orderBy(desc(acctPersonalPurchase.purchaseDate), desc(acctPersonalPurchase.createdAt)).limit(500);
}

export async function reimbursePersonalPurchase(
  database: D1Database,
  input: {
    purchaseId: string;
    bankAccountId: string;
    amountMyr: number;
    reimbursementDate: Date;
    /** Required bank statement reference; prevents the same repayment being posted twice. */
    reference: string;
    createdBy?: string | null;
  },
) {
  const db = createDrizzleDb(database);
  const amountMyr = round2(Number(input.amountMyr));
  const reference = input.reference.trim();
  if (!Number.isFinite(amountMyr) || amountMyr <= 0) {
    throw new Error("PERSONAL_PURCHASE_REIMBURSEMENT_AMOUNT_INVALID");
  }
  if (Number.isNaN(input.reimbursementDate.getTime())) {
    throw new Error("PERSONAL_PURCHASE_REIMBURSEMENT_DATE_INVALID");
  }
  if (!reference || reference.length > 200) {
    throw new Error("PERSONAL_PURCHASE_REIMBURSEMENT_REFERENCE_REQUIRED");
  }

  const [purchase] = await db.select().from(acctPersonalPurchase)
    .where(eq(acctPersonalPurchase.purchaseId, input.purchaseId)).limit(1);
  if (!purchase || purchase.paidBy !== "OWNER") throw new Error("PERSONAL_PURCHASE_NOT_FOUND");

  const [bank] = await db.select().from(acctAccount)
    .where(eq(acctAccount.accountId, input.bankAccountId.trim())).limit(1);
  if (!bank || bank.accountType !== "BANK" || !bank.isActive) {
    throw new Error("PERSONAL_PURCHASE_BANK_INVALID");
  }

  const ownerAccountId = await ensureSystemAccount(database, "SYS-OWNER-CURRENT");
  const sourceId = `${bank.accountId}:${reference.toUpperCase()}`;
  const [existing] = await db.select({
    entryId: acctJournalEntry.entryId,
    entryDate: acctJournalEntry.entryDate,
    description: acctJournalEntry.description,
  }).from(acctJournalEntry).where(and(
    eq(acctJournalEntry.sourceType, "PERSONAL_PURCHASE_REIMBURSEMENT"),
    eq(acctJournalEntry.sourceId, sourceId),
  )).limit(1);

  if (existing) {
    const lines = await db.select().from(acctJournalLine)
      .where(eq(acctJournalLine.entryId, existing.entryId));
    const ownerLine = lines.find((line) => line.accountId === ownerAccountId);
    const bankLine = lines.find((line) => line.accountId === bank.accountId);
    const matches = Boolean(
      existing.description.includes(purchase.purchaseId) &&
      // Keep the first posting date: a frontend retry may generate a new timestamp
      // even though the bank reference, purchase, account and amount are identical.
      lines.length === 2 &&
      ownerLine &&
      bankLine &&
      Math.abs(Number(ownerLine.debitMyr) - amountMyr) < 0.009 &&
      Number(ownerLine.creditMyr) === 0 &&
      Math.abs(Number(bankLine.creditMyr) - amountMyr) < 0.009 &&
      Number(bankLine.debitMyr) === 0
    );
    if (!matches) throw new Error("PERSONAL_PURCHASE_REIMBURSEMENT_REFERENCE_REUSED");
    const reimbursedMyr = round2(Number(purchase.reimbursementMyr || 0));
    return {
      reimbursementId: sourceId,
      journalEntryId: existing.entryId,
      reimbursedMyr,
      outstandingMyr: round2(Number(purchase.amountMyr) - reimbursedMyr),
      alreadyRecorded: true,
    };
  }

  const outstanding = round2(Number(purchase.amountMyr) - Number(purchase.reimbursementMyr || 0));
  if (amountMyr > outstanding + 0.009) {
    throw new Error("PERSONAL_PURCHASE_REIMBURSEMENT_EXCEEDS_OUTSTANDING");
  }

  const nextReimbursed = round2(Number(purchase.reimbursementMyr || 0) + amountMyr);
  const description = `Reimburse owner for ${purchase.purchaseId} — ${purchase.supplierName} / ${purchase.orderNo} — ${reference}`;
  const now = new Date();
  const journalEntryId = makeId("JRN");
  const batchResult = await database.batch([
    database.prepare(
      "UPDATE acctPersonalPurchase SET reimbursementMyr = ?, reimbursedAt = ?, updatedAt = ? WHERE purchaseId = ? AND paidBy = 'OWNER' AND COALESCE(reimbursementMyr, 0) = ? AND amountMyr - COALESCE(reimbursementMyr, 0) >= ?",
    ).bind(
      nextReimbursed,
      nextReimbursed >= Number(purchase.amountMyr) - 0.009 ? input.reimbursementDate.getTime() : null,
      now.getTime(),
      purchase.purchaseId,
      Number(purchase.reimbursementMyr || 0),
      amountMyr,
    ),
    database.prepare(
      "INSERT INTO acctJournalEntry (entryId, entryDate, sourceType, sourceId, description, createdAt, createdBy) SELECT ?, ?, ?, ?, ?, ?, ? WHERE changes() = 1",
    ).bind(
      journalEntryId,
      input.reimbursementDate.getTime(),
      "PERSONAL_PURCHASE_REIMBURSEMENT",
      sourceId,
      description,
      now.getTime(),
      input.createdBy ?? null,
    ),
    database.prepare(
      "INSERT INTO acctJournalLine (entryId, accountId, debitMyr, creditMyr, memo) SELECT ?, ?, ?, 0, ? WHERE EXISTS (SELECT 1 FROM acctJournalEntry WHERE entryId = ?)",
    ).bind(journalEntryId, ownerAccountId, amountMyr, `Clear owner current account — ${reference}`, journalEntryId),
    database.prepare(
      "INSERT INTO acctJournalLine (entryId, accountId, debitMyr, creditMyr, memo) SELECT ?, ?, 0, ?, ? WHERE EXISTS (SELECT 1 FROM acctJournalEntry WHERE entryId = ?)",
    ).bind(journalEntryId, bank.accountId, amountMyr, `Business bank reimbursement — ${reference}`, journalEntryId),
  ]);

  const changed = batchResult[0]?.meta?.changes;
  if (typeof changed === "number" && changed !== 1) {
    throw new Error("PERSONAL_PURCHASE_REIMBURSEMENT_CONFLICT");
  }
  return {
    reimbursementId: sourceId,
    journalEntryId,
    reimbursedMyr: nextReimbursed,
    outstandingMyr: round2(Number(purchase.amountMyr) - nextReimbursed),
    alreadyRecorded: false,
  };
}
