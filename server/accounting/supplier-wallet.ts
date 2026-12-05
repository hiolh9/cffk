/**
 * server/accounting/supplier-wallet.ts
 *
 * Prepaid supplier wallet (e.g. MooGold):
 *   Opening + Top-ups + Refunds - API COGS - Manual portal deductions - Platform fees = Closing
 *
 * Top-ups:
 *   Prepayment                  — company bank funds the wallet
 *   Prepayment_Personal_Advance — owner personal funds the wallet; balanced
 *                                 Supplier Prepaid / Owner Current journal
 * Owner-paid top-up fees are separate balanced Gateway Fee / Owner Current journals.
 * Refunds:
 *   Prepayment_Refund           — supplier credits the prepaid account (not bank cash)
 *
 * Invoices are downloaded by operator from email — system only stores GL refs.
 */
import { and, eq, gte, lt, sql } from "drizzle-orm";
import { createDrizzleDb } from "@/database/drizzle";
import { order, supplierBinding, supplierOrder } from "@/database/drizzle/schema";
import { acctAccount, acctGeneralLedger, acctJournalEntry, acctJournalLine } from "@/database/drizzle/schema-settlement";
import { ensureSystemAccount, listAccountingAccounts } from "./accounts";
import { round2 } from "@/server/accounting/fx";

export type WalletMonth = `${number}-${number}`;

function monthBounds(yearMonth: string): { from: Date; to: Date } {
  const m = /^(\d{4})-(\d{2})$/.exec(yearMonth.trim());
  if (!m) throw new Error("YEAR_MONTH_INVALID");
  const y = Number(m[1]);
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) throw new Error("YEAR_MONTH_INVALID");
  const from = new Date(Date.UTC(y, mo - 1, 1, 0, 0, 0, 0));
  const to = new Date(Date.UTC(y, mo, 1, 0, 0, 0, 0));
  return { from, to };
}

function supplierMatchSql(supplierKey: string) {
  const key = supplierKey.trim().toLowerCase();
  // Match the explicit supplier tag, not arbitrary text (and avoid LIKE wildcards in keys).
  return sql`instr(lower(${acctGeneralLedger.description}), ${`[supplier:${key}]`}) > 0`;
}

export type GlWalletType =
  | "Prepayment"
  | "Prepayment_Personal_Advance"
  | "Prepayment_Refund"
  | "Prepayment_Consumption"
  | "Expense"
  | "Platform_Fee"
  | "Prepayment_Topup";

export type PrepayFundedBy = "company" | "owner" | "owner-capital";

/**
 * Record a top-up into the supplier prepaid wallet.
 *
 * fundedBy:
 *   "company"      → bank-funded Prepayment
 *   "owner"        → personal advance, credited to Owner Current
 *   "owner-capital"→ permanent personal contribution, credited to Owner Capital (no liability)
 */
export async function recordPrepaymentTopup(
  database: D1Database,
  input: {
    entryDate: Date;
    amountMyr: number;
    invoiceRef: string;
    supplierKey: string;
    description?: string;
    processingFeeMyr?: number;
    paymentChannel?: string;
    /** Who paid the supplier. Default company. */
    fundedBy?: PrepayFundedBy;
    /** Required for company-funded top-ups so the actual bank balance is reduced. */
    bankAccountId?: string | null;
    createdBy?: string | null;
  },
) {
  const db = createDrizzleDb(database);
  const amount = round2(Number(input.amountMyr));
  const feeRaw = round2(Number(input.processingFeeMyr ?? 0));
  const supplierKey = input.supplierKey.trim().toLowerCase();
  const invoiceRef = input.invoiceRef.trim().replaceAll("[", "").replaceAll("]", "").slice(0, 160);
  if (!Number.isFinite(amount) || amount <= 0 || !Number.isFinite(feeRaw) || feeRaw < 0) {
    throw new Error("SUPPLIER_PREPAYMENT_TOPUP_AMOUNT_INVALID");
  }
  if (!/^[a-z0-9_-]{1,40}$/.test(supplierKey) || !invoiceRef) {
    throw new Error("SUPPLIER_PREPAYMENT_TOPUP_REFERENCE_REQUIRED");
  }
  if (Number.isNaN(input.entryDate.getTime())) throw new Error("SUPPLIER_PREPAYMENT_TOPUP_DATE_INVALID");

  const signed = -amount;
  const feeSigned = feeRaw === 0 ? 0 : -feeRaw;
  const fundedBy: PrepayFundedBy = input.fundedBy === "owner" ? "owner" : input.fundedBy === "owner-capital" ? "owner-capital" : "company";
  const entryId = `GL-PREPAYMENT-${supplierKey}-${encodeURIComponent(invoiceRef.toLowerCase())}`;
  const feeEntryId = feeSigned !== 0 ? `${entryId}-FEE` : null;
  const now = new Date();
  const channelTag = input.paymentChannel?.trim()
    ? ` [channel:${input.paymentChannel.trim().toLowerCase()}]`
    : "";
  const fundTag = ` [funded:${fundedBy}]`;
  const descriptionText = input.description?.trim().slice(0, 220)
    || (fundedBy === "owner"
      ? `Owner-funded prepayment top-up Invoice ${invoiceRef}`
      : fundedBy === "owner-capital"
        ? `Owner capital contribution to supplier prepayment Invoice ${invoiceRef}`
        : `Prepayment top-up Invoice ${invoiceRef}`);
  const desc = descriptionText +
    ` [supplier:${supplierKey}]` +
    ` [invoice-ref:${invoiceRef.toLowerCase()}]` +
    fundTag +
    channelTag;

  // Owner-funded supplier top-ups use balanced journals. Personal advances credit Owner Current;
  // permanent owner contributions credit Owner Capital. Both leave the supplier prepaid asset intact.
  if (fundedBy !== "company") {
    const prepaidAccountId = await ensureSystemAccount(database, "SYS-SUPPLIER-PREPAID");
    const ownerCurrentAccountId = await ensureSystemAccount(database, "SYS-OWNER-CURRENT");
    const ownerCapitalAccountId = fundedBy === "owner-capital" ? await ensureSystemAccount(database, "SYS-OWNER-CAPITAL") : null;
    const fundingAccountId = ownerCapitalAccountId ?? ownerCurrentAccountId;
    const topupGlType = fundedBy === "owner" ? "Prepayment_Personal_Advance" : "Prepayment";
    const feeGlType = fundedBy === "owner" ? "Expense_Personal_Advance" : "Expense";
    const journalSourcePrefix = fundedBy === "owner" ? "OWNER_FUNDED" : "OWNER_CAPITAL_FUNDED";
    const feeAccountId = feeRaw > 0 ? await ensureSystemAccount(database, "SYS-GATEWAY-FEE") : null;
    const sourceId = `${supplierKey}:${invoiceRef.toLowerCase()}`;
    const feeSourceId = `${sourceId}:fee`;
    const [existing] = await db.select().from(acctGeneralLedger)
      .where(eq(acctGeneralLedger.entryId, entryId)).limit(1);
    // Always inspect the persisted fee row, even when this retry says fee = 0.
    // Otherwise a retry could silently erase a previously recorded owner-paid fee.
    const [existingFee] = await db.select().from(acctGeneralLedger)
      .where(eq(acctGeneralLedger.entryId, `${entryId}-FEE`)).limit(1);

    if (existing) {
      const same = existing.type === topupGlType
        && Math.abs(Number(existing.amountMyr) - signed) < 0.005
        && existing.description.includes(`[supplier:${supplierKey}]`)
        && existing.description.includes(`[invoice-ref:${invoiceRef.toLowerCase()}]`)
        && existing.description.includes(fundTag)
        && !existing.bankAccountId;
      const feeMatches = feeEntryId
        ? Boolean(existingFee
          && existingFee.type === feeGlType
          && Math.abs(Number(existingFee.amountMyr) - feeSigned) < 0.005
          && existingFee.description.includes(fundTag)
          && !existingFee.bankAccountId)
        : !existingFee;
      if (!same || !feeMatches) throw new Error("SUPPLIER_PREPAYMENT_TOPUP_REF_CONFLICT");
    }

    const ensureJournal = async (args: {
      sourceType: string;
      sourceId: string;
      description: string;
      debitAccountId: string;
      debitAmount: number;
      creditAccountId: string;
      creditAmount: number;
      ledgerEntryId: string;
      ledgerType: string;
      ledgerAmount: number;
      ledgerDescription: string;
      isTaxDeductible: number;
    }) => {
      const [ledgerRow] = await db.select({
        journalEntryId: acctGeneralLedger.journalEntryId,
      }).from(acctGeneralLedger).where(eq(acctGeneralLedger.entryId, args.ledgerEntryId)).limit(1);
      const [journalBySource] = await db.select({ entryId: acctJournalEntry.entryId })
        .from(acctJournalEntry)
        .where(and(
          eq(acctJournalEntry.sourceType, args.sourceType),
          eq(acctJournalEntry.sourceId, args.sourceId),
        )).limit(1);
      // Prefer an existing GL link: historical rows may already have been
      // converted by migration 0046 under a *_LEGACY journal source type.
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(args.sourceType + ":" + args.sourceId),
      );
      const stableHash = Array.from(new Uint8Array(digest))
        .slice(0, 16)
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
      const journalEntryId = ledgerRow?.journalEntryId
        ?? journalBySource?.entryId
        ?? `JRN-OWNER-${stableHash}`;

      // INSERT OR IGNORE + guarded line inserts make concurrent retries
      // converge on the same source journal without creating duplicate lines.
      await database.batch([
        database.prepare(
          "INSERT OR IGNORE INTO acctJournalEntry (entryId, entryDate, sourceType, sourceId, description, createdAt, createdBy) VALUES (?, ?, ?, ?, ?, ?, ?)",
        ).bind(journalEntryId, input.entryDate.getTime(), args.sourceType, args.sourceId, args.description, now.getTime(), input.createdBy ?? null),
        database.prepare(
          "INSERT INTO acctJournalLine (entryId, accountId, debitMyr, creditMyr, memo) SELECT ?, ?, ?, 0, ? WHERE NOT EXISTS (SELECT 1 FROM acctJournalLine WHERE entryId = ? AND accountId = ?)",
        ).bind(journalEntryId, args.debitAccountId, args.debitAmount, args.description, journalEntryId, args.debitAccountId),
        database.prepare(
          "INSERT INTO acctJournalLine (entryId, accountId, debitMyr, creditMyr, memo) SELECT ?, ?, 0, ?, ? WHERE NOT EXISTS (SELECT 1 FROM acctJournalLine WHERE entryId = ? AND accountId = ?)",
        ).bind(journalEntryId, args.creditAccountId, args.creditAmount, args.description, journalEntryId, args.creditAccountId),
      ]);
      const lines = await db.select().from(acctJournalLine)
        .where(eq(acctJournalLine.entryId, journalEntryId));
      const debit = lines.find((line) => line.accountId === args.debitAccountId);
      const credit = lines.find((line) => line.accountId === args.creditAccountId);
      if (
        lines.length !== 2 ||
        !debit || !credit ||
        Math.abs(Number(debit.debitMyr) - args.debitAmount) >= 0.005 ||
        Number(debit.creditMyr) !== 0 ||
        Math.abs(Number(credit.creditMyr) - args.creditAmount) >= 0.005 ||
        Number(credit.debitMyr) !== 0
      ) throw new Error("SUPPLIER_PREPAYMENT_TOPUP_JOURNAL_CONFLICT");

      if (ledgerRow && ledgerRow.journalEntryId && ledgerRow.journalEntryId !== journalEntryId) {
        throw new Error("SUPPLIER_PREPAYMENT_TOPUP_JOURNAL_LINK_CONFLICT");
      }
      if (!ledgerRow) {
        await database.prepare(
          "INSERT INTO acctGeneralLedger (entryId, entryDate, type, description, bankAccountId, journalEntryId, amountMyr, isTaxDeductible, createdAt, createdBy, updatedAt) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)",
        ).bind(
          args.ledgerEntryId, input.entryDate.getTime(), args.ledgerType, args.ledgerDescription,
          journalEntryId, args.ledgerAmount, args.isTaxDeductible, now.getTime(),
          input.createdBy ?? null, now.getTime(),
        ).run();
      } else if (!ledgerRow.journalEntryId) {
        await database.prepare(
          "UPDATE acctGeneralLedger SET journalEntryId = ?, updatedAt = ? WHERE entryId = ? AND journalEntryId IS NULL",
        ).bind(journalEntryId, now.getTime(), args.ledgerEntryId).run();
      }
      return journalEntryId;
    };

    const journalEntryId = await ensureJournal({
      sourceType: `${journalSourcePrefix}_SUPPLIER_TOPUP`,
      sourceId,
      description: `Owner-funded supplier prepayment — ${supplierKey} / ${invoiceRef}`,
      debitAccountId: prepaidAccountId,
      debitAmount: amount,
      creditAccountId: fundingAccountId,
      creditAmount: amount,
      ledgerEntryId: entryId,
      ledgerType: topupGlType,
      ledgerAmount: signed,
      ledgerDescription: desc,
      isTaxDeductible: 0,
    });

    let feeJournalEntryId: string | null = null;
    if (feeRaw > 0 && feeAccountId && feeEntryId) {
      feeJournalEntryId = await ensureJournal({
        sourceType: `${journalSourcePrefix}_SUPPLIER_TOPUP_FEE`,
        sourceId: feeSourceId,
        description: `Owner-funded supplier top-up fee — ${supplierKey} / ${invoiceRef}`,
        debitAccountId: feeAccountId,
        debitAmount: feeRaw,
        creditAccountId: fundingAccountId,
        creditAmount: feeRaw,
        ledgerEntryId: feeEntryId,
        ledgerType: feeGlType,
        ledgerAmount: feeSigned,
        ledgerDescription: (
          `Top-up processing fee Invoice ${invoiceRef} [supplier:${supplierKey}] [Topup_Processing_Fee]` +
          fundTag + channelTag
        ).slice(0, 500),
        isTaxDeductible: 1,
      });
    }

    return {
      entryId,
      type: topupGlType,
      fundedBy,
      bankAccountId: null,
      amountMyr: signed,
      feeEntryId,
      processingFeeMyr: feeSigned,
      journalEntryId,
      feeJournalEntryId,
      bankOutflowMyr: 0,
      ownerAdvanceIncreaseMyr: fundedBy === "owner" ? round2(amount + feeRaw) : 0,
      alreadyRecorded: Boolean(existing),
    };
  }

  const bankAccountId = input.bankAccountId?.trim() || null;
  if (!bankAccountId) throw new Error("SUPPLIER_PREPAYMENT_TOPUP_BANK_REQUIRED");
  const [bank] = await db.select({
    accountId: acctAccount.accountId,
    accountType: acctAccount.accountType,
    isActive: acctAccount.isActive,
  }).from(acctAccount).where(eq(acctAccount.accountId, bankAccountId)).limit(1);
  if (!bank || bank.accountType !== "BANK" || !bank.isActive) {
    throw new Error("SUPPLIER_PREPAYMENT_TOPUP_BANK_INVALID");
  }

  const [existing] = await db.select().from(acctGeneralLedger).where(eq(acctGeneralLedger.entryId, entryId)).limit(1);
  if (existing) {
    const same = existing.type === "Prepayment"
      && Math.abs(Number(existing.amountMyr) - signed) < 0.005
      && existing.description.includes(`[supplier:${supplierKey}]`)
      && existing.description.includes(`[invoice-ref:${invoiceRef.toLowerCase()}]`)
      && existing.description.includes("[funded:company]");
    const [existingFee] = await db.select().from(acctGeneralLedger).where(eq(acctGeneralLedger.entryId, `${entryId}-FEE`)).limit(1);
    const feeMatches = feeEntryId
      ? Boolean(existingFee && existingFee.type === "Expense" && Math.abs(Number(existingFee.amountMyr) - feeSigned) < 0.005 && existingFee.description.includes("[funded:company]"))
      : !existingFee;
    const bankLinkMatches = (!existing.bankAccountId || existing.bankAccountId === bankAccountId)
      && (!existingFee?.bankAccountId || existingFee.bankAccountId === bankAccountId);
    if (!same || !feeMatches || !bankLinkMatches) throw new Error("SUPPLIER_PREPAYMENT_TOPUP_REF_CONFLICT");
    let bankLinkedNow = false;
    if (!existing.bankAccountId) {
      const linked = await database.batch([
        database.prepare("UPDATE acctGeneralLedger SET bankAccountId = ?, updatedAt = ? WHERE entryId = ? AND bankAccountId IS NULL")
          .bind(bankAccountId, now.getTime(), entryId),
        ...(existingFee && !existingFee.bankAccountId ? [database.prepare(
          "UPDATE acctGeneralLedger SET bankAccountId = ?, updatedAt = ? WHERE entryId = ? AND bankAccountId IS NULL",
        ).bind(bankAccountId, now.getTime(), `${entryId}-FEE`)] : []),
      ]);
      bankLinkedNow = (linked[0]?.meta?.changes ?? 0) === 1;
    }
    return {
      entryId,
      type: "Prepayment" as const,
      fundedBy,
      bankAccountId,
      amountMyr: signed,
      feeEntryId,
      processingFeeMyr: feeSigned,
      bankOutflowMyr: round2(amount + feeRaw),
      ownerAdvanceIncreaseMyr: 0,
      bankLinkedNow,
      alreadyRecorded: true as const,
    };
  }

  const statements = [
    database.prepare(
      "INSERT INTO acctGeneralLedger (entryId, entryDate, type, description, bankAccountId, journalEntryId, amountMyr, isTaxDeductible, createdAt, createdBy, updatedAt) VALUES (?, ?, 'Prepayment', ?, ?, NULL, ?, 0, ?, ?, ?)",
    ).bind(entryId, input.entryDate.getTime(), desc.slice(0, 500), bankAccountId, signed, now.getTime(), input.createdBy ?? null, now.getTime()),
    ...(feeSigned !== 0 && feeEntryId ? [database.prepare(
      "INSERT INTO acctGeneralLedger (entryId, entryDate, type, description, bankAccountId, journalEntryId, amountMyr, isTaxDeductible, createdAt, createdBy, updatedAt) VALUES (?, ?, 'Expense', ?, ?, NULL, ?, 1, ?, ?, ?)",
    ).bind(
      feeEntryId,
      input.entryDate.getTime(),
      (
        `Top-up processing fee Invoice ${invoiceRef}` +
        ` [supplier:${supplierKey}] [Topup_Processing_Fee]` +
        fundTag + channelTag
      ).slice(0, 500),
      bankAccountId, feeSigned, now.getTime(), input.createdBy ?? null, now.getTime(),
    )] : []),
  ];
  await database.batch(statements);
  return {
    entryId,
    type: "Prepayment" as const,
    fundedBy,
    bankAccountId,
    amountMyr: signed,
    feeEntryId,
    processingFeeMyr: feeSigned,
    alreadyRecorded: false as const,
    bankOutflowMyr: round2(amount + feeRaw),
    ownerAdvanceIncreaseMyr: 0,
  };
}

/**
 * Record a supplier wallet top-up paid from business funds previously
 * transferred to the proprietor's personal account. This clears Owner Clearing,
 * not Owner Current (which represents a proprietor advance).
 */
export async function recordPrepaymentTopupFromOwnerClearing(
  database: D1Database,
  input: {
    entryDate: Date;
    amountMyr: number;
    invoiceRef: string;
    supplierKey: string;
    description?: string;
    processingFeeMyr?: number;
    paymentChannel?: string;
    createdBy?: string | null;
  },
) {
  const amount = round2(Number(input.amountMyr));
  const fee = round2(Number(input.processingFeeMyr) || 0);
  const supplierKey = input.supplierKey.trim().toLowerCase();
  const invoiceRef = input.invoiceRef.trim();
  if (!Number.isFinite(amount) || amount <= 0 || !Number.isFinite(fee) || fee < 0) {
    throw new Error("OWNER_CLEARING_TOPUP_AMOUNT_INVALID");
  }
  if (!supplierKey || !invoiceRef || invoiceRef.length > 160) {
    throw new Error("OWNER_CLEARING_TOPUP_REFERENCE_REQUIRED");
  }
  if (Number.isNaN(input.entryDate.getTime())) throw new Error("OWNER_CLEARING_TOPUP_DATE_INVALID");

  const db = createDrizzleDb(database);
  const clearingAccountId = await ensureSystemAccount(database, "SYS-OWNER-CLEARING");
  const prepaidAccountId = await ensureSystemAccount(database, "SYS-SUPPLIER-PREPAID");
  const feeAccountId = fee > 0 ? await ensureSystemAccount(database, "SYS-GATEWAY-FEE") : null;
  const sourceId = supplierKey + ":" + invoiceRef.toLowerCase();
  const [existing] = await db.select({ entryId: acctJournalEntry.entryId })
    .from(acctJournalEntry)
    .where(and(
      eq(acctJournalEntry.sourceType, "OWNER_CLEARING_SUPPLIER_TOPUP"),
      eq(acctJournalEntry.sourceId, sourceId),
    )).limit(1);

  if (existing) {
    const lines = await db.select().from(acctJournalLine)
      .where(eq(acctJournalLine.entryId, existing.entryId));
    const prepaidLine = lines.find((line) => line.accountId === prepaidAccountId);
    const clearingLine = lines.find((line) => line.accountId === clearingAccountId);
    const feeLine = feeAccountId ? lines.find((line) => line.accountId === feeAccountId) : null;
    const matches = Boolean(
      prepaidLine && clearingLine &&
      Math.abs(Number(prepaidLine.debitMyr) - amount) < 0.009 &&
      Number(prepaidLine.creditMyr) === 0 &&
      Math.abs(Number(clearingLine.creditMyr) - round2(amount + fee)) < 0.009 &&
      Number(clearingLine.debitMyr) === 0 &&
      (fee === 0
        ? !lines.some((line) => line.accountId === "SYS-GATEWAY-FEE" && Number(line.debitMyr) > 0)
        : feeLine && Math.abs(Number(feeLine.debitMyr) - fee) < 0.009 && Number(feeLine.creditMyr) === 0)
    );
    if (!matches) throw new Error("OWNER_CLEARING_TOPUP_REFERENCE_REUSED");
    const [glRow] = await db.select({ entryId: acctGeneralLedger.entryId })
      .from(acctGeneralLedger)
      .where(and(
        eq(acctGeneralLedger.journalEntryId, existing.entryId),
        eq(acctGeneralLedger.type, "Prepayment"),
      )).limit(1);
    if (!glRow) throw new Error("OWNER_CLEARING_TOPUP_INCOMPLETE");
    return {
      entryId: glRow.entryId,
      journalEntryId: existing.entryId,
      type: "Prepayment" as const,
      fundedBy: "owner-clearing" as const,
      amountMyr: -amount,
      feeEntryId: null,
      processingFeeMyr: -fee,
      ownerClearingUsedMyr: round2(amount + fee),
      alreadyRecorded: true,
    };
  }

  // Include activity dated on the selected top-up date when checking the
  // clearing balance, so a back-dated top-up cannot use a later transfer.
  const accounts = await listAccountingAccounts(database, new Date(input.entryDate.getTime() + 1));
  const available = round2(Number(accounts.find((account) => account.accountId === clearingAccountId)?.balanceMyr ?? 0));
  const clearingUsed = round2(amount + fee);
  if (clearingUsed > available + 0.009) {
    throw new Error("OWNER_CLEARING_INSUFFICIENT_FUNDS");
  }

  const entryId = "GL-" + crypto.randomUUID();
  const feeEntryId = fee > 0 ? "GL-" + crypto.randomUUID() : null;
  const journalEntryId = "JRN-" + crypto.randomUUID();
  const now = new Date();
  const channelTag = input.paymentChannel?.trim()
    ? " [channel:" + input.paymentChannel.trim().toLowerCase() + "]"
    : "";
  const description = (
    (input.description?.trim() || "Supplier prepayment top-up Invoice " + invoiceRef) +
    " [supplier:" + supplierKey + "] [funded:owner-clearing]" +
    channelTag
  ).slice(0, 500);
  const feeDescription = (
    "Top-up processing fee Invoice " + invoiceRef +
    " [supplier:" + supplierKey + "] [Topup_Processing_Fee] [funded:owner-clearing]" +
    channelTag
  ).slice(0, 500);

  const statements: D1PreparedStatement[] = [
    database.prepare(
      "INSERT INTO acctJournalEntry (entryId, entryDate, sourceType, sourceId, description, createdAt, createdBy) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).bind(
      journalEntryId,
      input.entryDate.getTime(),
      "OWNER_CLEARING_SUPPLIER_TOPUP",
      sourceId,
      "Supplier prepayment from owner clearing — " + supplierKey + " / " + invoiceRef,
      now.getTime(),
      input.createdBy ?? null,
    ),
    database.prepare(
      "INSERT INTO acctJournalLine (entryId, accountId, debitMyr, creditMyr, memo) VALUES (?, ?, ?, 0, ?)",
    ).bind(journalEntryId, prepaidAccountId, amount, "Supplier wallet top-up " + invoiceRef),
  ];
  if (fee > 0 && feeAccountId) {
    statements.push(database.prepare(
      "INSERT INTO acctJournalLine (entryId, accountId, debitMyr, creditMyr, memo) VALUES (?, ?, ?, 0, ?)",
    ).bind(journalEntryId, feeAccountId, fee, "Top-up payment processing fee " + invoiceRef));
  }
  statements.push(
    database.prepare(
      "INSERT INTO acctJournalLine (entryId, accountId, debitMyr, creditMyr, memo) VALUES (?, ?, 0, ?, ?)",
    ).bind(journalEntryId, clearingAccountId, clearingUsed, "Clear business funds paid through proprietor's personal account"),
    database.prepare(
      "INSERT INTO acctGeneralLedger (entryId, entryDate, type, description, bankAccountId, journalEntryId, amountMyr, isTaxDeductible, createdAt, createdBy, updatedAt) VALUES (?, ?, 'Prepayment', ?, NULL, ?, ?, 0, ?, ?, ?)",
    ).bind(entryId, input.entryDate.getTime(), description, journalEntryId, -amount, now.getTime(), input.createdBy ?? null, now.getTime()),
  );
  if (fee > 0 && feeEntryId) {
    statements.push(database.prepare(
      "INSERT INTO acctGeneralLedger (entryId, entryDate, type, description, bankAccountId, journalEntryId, amountMyr, isTaxDeductible, createdAt, createdBy, updatedAt) VALUES (?, ?, 'Expense', ?, NULL, NULL, ?, 1, ?, ?, ?)",
    ).bind(feeEntryId, input.entryDate.getTime(), feeDescription, -fee, now.getTime(), input.createdBy ?? null, now.getTime()));
  }
  await database.batch(statements);

  return {
    entryId,
    journalEntryId,
    type: "Prepayment" as const,
    fundedBy: "owner-clearing" as const,
    amountMyr: -amount,
    feeEntryId,
    processingFeeMyr: -fee,
    ownerClearingUsedMyr: clearingUsed,
    ownerClearingBalanceMyr: round2(available - clearingUsed),
    alreadyRecorded: false,
  };
}

export async function recordSupplierWalletRefund(
  database: D1Database,
  input: {
    entryDate: Date;
    amountMyr: number;
    supplierKey: string;
    /** Upstream order / ticket / credit note id */
    refundRef?: string;
    description?: string;
    createdBy?: string | null;
  },
) {
  const db = createDrizzleDb(database);
  const amount = round2(Number(input.amountMyr));
  const supplierKey = input.supplierKey.trim().toLowerCase();
  const refundRef = input.refundRef?.trim().replaceAll("[", "").replaceAll("]", "").slice(0, 160) || "";
  if (!Number.isFinite(amount) || amount <= 0) throw new Error("GL_AMOUNT_INVALID");
  if (!/^[a-z0-9_-]{1,40}$/.test(supplierKey) || !refundRef) throw new Error("SUPPLIER_WALLET_REFUND_REFERENCE_REQUIRED");
  if (Number.isNaN(input.entryDate.getTime())) throw new Error("SUPPLIER_WALLET_REFUND_DATE_INVALID");
  // Positive = credit into prepaid asset (wallet ↑); supplier + credit-note is the idempotency key.
  const signed = amount;
  const entryId = `GL-SUPPLIER-REFUND-${supplierKey}-${encodeURIComponent(refundRef.toLowerCase())}`;
  const now = new Date();
  const refTag = ` [refund-ref:${refundRef.toLowerCase()}]`;
  const [existing] = await db.select().from(acctGeneralLedger).where(eq(acctGeneralLedger.entryId, entryId)).limit(1);
  if (existing) {
    if (existing.type !== "Prepayment_Refund" || Math.abs(Number(existing.amountMyr) - signed) >= 0.005
      || !existing.description.includes(`[supplier:${supplierKey}]`)) {
      throw new Error("SUPPLIER_WALLET_REFUND_REF_CONFLICT");
    }
    return { entryId, type: "Prepayment_Refund" as const, amountMyr: signed, alreadyRecorded: true as const };
  }
  const desc =
    (input.description?.trim().slice(0, 220) || "Supplier prepaid wallet refund") +
    ` ref ${refundRef}` +
    ` [supplier:${supplierKey}]` +
    refTag +
    " [Prepayment_Refund]";
  await db.insert(acctGeneralLedger).values({
    entryId,
    entryDate: input.entryDate,
    type: "Prepayment_Refund",
    description: desc.slice(0, 500),
    amountMyr: signed,
    isTaxDeductible: false,
    createdAt: now,
    createdBy: input.createdBy ?? null,
    updatedAt: now,
  });
  return { entryId, type: "Prepayment_Refund" as const, amountMyr: signed, alreadyRecorded: false as const };
}

/**
 * Record an operator-submitted supplier portal purchase against a local order.
 * The upstream reference is the idempotency key, so a retried admin request
 * cannot deduct the same supplier transaction twice.
 */
export async function recordSupplierWalletManualDeduction(
  database: D1Database,
  input: {
    entryDate: Date;
    amountMyr: number;
    supplierKey: string;
    supplierOrderRef: string;
    orderId: number;
    createdBy?: string | null;
  },
) {
  const db = createDrizzleDb(database);
  const amount = round2(Number(input.amountMyr));
  const supplierKey = input.supplierKey.trim().toLowerCase();
  const supplierOrderRef = input.supplierOrderRef.trim().replaceAll("[", "").replaceAll("]", "").slice(0, 160);
  if (!Number.isFinite(amount) || amount <= 0 || !Number.isInteger(input.orderId) || input.orderId <= 0) {
    throw new Error("SUPPLIER_MANUAL_DEDUCTION_INVALID");
  }
  if (!/^[a-z0-9_-]{1,40}$/.test(supplierKey) || !supplierOrderRef) {
    throw new Error("SUPPLIER_MANUAL_DEDUCTION_INVALID");
  }

  // Provider + normalized upstream reference gives this debit a stable,
  // supplier-wide idempotency key (not merely a per-browser-submit token).
  const entryId = `GL-MANUAL-SUPPLIER-${supplierKey}-${encodeURIComponent(supplierOrderRef.toLowerCase())}`;
  const orderTag = `[manual-order:${input.orderId}]`;
  const description = (
    `Manual supplier portal purchase for local order ${input.orderId}, upstream ref ${supplierOrderRef} ` +
    `[supplier:${supplierKey}] [manual-supplier-deduction] ${orderTag} ` +
    `[manual-order-ref:${supplierOrderRef.toLowerCase()}]`
  ).slice(0, 500);

  const [existing] = await db.select({
    entryId: acctGeneralLedger.entryId,
    amountMyr: acctGeneralLedger.amountMyr,
    description: acctGeneralLedger.description,
  }).from(acctGeneralLedger).where(eq(acctGeneralLedger.entryId, entryId)).limit(1);

  if (existing) {
    const sameOrder = existing.description.includes(orderTag);
    const sameAmount = Math.abs(Number(existing.amountMyr) + amount) < 0.005;
    if (!sameOrder || !sameAmount) throw new Error("SUPPLIER_MANUAL_REF_ALREADY_USED");
    const totalMyrForOrder = await sumManualSupplierDeductionsForOrder(database, input.orderId);
    return { entryId, amountMyr: -amount, totalMyrForOrder, alreadyRecorded: true as const };
  }

  const now = new Date();
  await db.insert(acctGeneralLedger).values({
    entryId,
    entryDate: input.entryDate,
    type: "Prepayment_Consumption",
    description,
    amountMyr: -amount,
    isTaxDeductible: false,
    createdAt: now,
    createdBy: input.createdBy ?? null,
    updatedAt: now,
  });

  const totalMyrForOrder = await sumManualSupplierDeductionsForOrder(database, input.orderId);
  return { entryId, amountMyr: -amount, totalMyrForOrder, alreadyRecorded: false as const };
}

async function sumManualSupplierDeductionsForOrder(database: D1Database, orderId: number): Promise<number> {
  const db = createDrizzleDb(database);
  const rows = await db.select({ amountMyr: acctGeneralLedger.amountMyr })
    .from(acctGeneralLedger)
    .where(and(
      eq(acctGeneralLedger.type, "Prepayment_Consumption"),
      sql`instr(lower(${acctGeneralLedger.description}), ${`[manual-order:${orderId}]`}) > 0`,
    ));
  return round2(rows.reduce((sum, row) => sum + Math.abs(Number(row.amountMyr) || 0), 0));
}

export async function recordPlatformFeeFromWallet(
  database: D1Database,
  input: {
    entryDate: Date;
    amountMyr: number;
    supplierKey: string;
    description?: string;
    createdBy?: string | null;
  },
) {
  const db = createDrizzleDb(database);
  const amount = round2(input.amountMyr);
  const signed = amount > 0 ? -amount : amount;
  const entryId = `GL-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const now = new Date();
  const desc =
    (input.description?.trim() || "Monthly membership / platform fee from wallet") +
    ` [supplier:${input.supplierKey.trim().toLowerCase()}] [Platform_Fee]`;
  await db.insert(acctGeneralLedger).values({
    entryId,
    entryDate: input.entryDate,
    type: "Expense",
    description: desc.slice(0, 500),
    amountMyr: signed,
    isTaxDeductible: true,
    createdAt: now,
    createdBy: input.createdBy ?? null,
    updatedAt: now,
  });
  return { entryId, amountMyr: signed };
}

async function sumGl(
  database: D1Database,
  yearMonth: string,
  supplierKey: string,
  kind: "topup" | "platform_fee" | "all_prepay" | "refund" | "manual_deduction",
): Promise<number> {
  const db = createDrizzleDb(database);
  const { from, to } = monthBounds(yearMonth);
  const rows = await db
    .select({
      type: acctGeneralLedger.type,
      amountMyr: acctGeneralLedger.amountMyr,
      description: acctGeneralLedger.description,
    })
    .from(acctGeneralLedger)
    .where(
      and(
        gte(acctGeneralLedger.entryDate, from),
        lt(acctGeneralLedger.entryDate, to),
        supplierMatchSql(supplierKey),
      ),
    );

  return sumGlRows(rows, kind);
}

export function sumGlRows(
  rows: Array<{ type: string; amountMyr: number; description: string }>,
  kind: "topup" | "platform_fee" | "all_prepay" | "refund" | "manual_deduction",
): number {
  let sum = 0;
  for (const r of rows) {
    const d = (r.description || "").toLowerCase();
    const isPlatform = d.includes("[platform_fee]") || d.includes("membership") || d.includes("platform fee");
    if (kind === "topup") {
      if (
        (r.type === "Prepayment" || r.type === "Prepayment_Personal_Advance") &&
        !isPlatform
      ) {
        sum += Math.abs(Number(r.amountMyr) || 0);
      }
    } else if (kind === "refund") {
      if (r.type === "Prepayment_Refund") sum += Math.abs(Number(r.amountMyr) || 0);
    } else if (kind === "platform_fee") {
      if (r.type === "Expense" && isPlatform) sum += Math.abs(Number(r.amountMyr) || 0);
    } else if (kind === "manual_deduction") {
      if (r.type === "Prepayment_Consumption") sum += Math.abs(Number(r.amountMyr) || 0);
    } else if (kind === "all_prepay") {
      if (
        r.type === "Prepayment" ||
        r.type === "Prepayment_Personal_Advance" ||
        r.type === "Prepayment_Refund" ||
        r.type === "Prepayment_Consumption"
      ) {
        sum += Math.abs(Number(r.amountMyr) || 0);
      }
    }
  }
  return round2(sum);
}

async function sumGlBefore(
  database: D1Database,
  cutoff: Date,
  supplierKey: string,
  kind: "topup" | "platform_fee" | "all_prepay" | "refund" | "manual_deduction",
): Promise<number> {
  const db = createDrizzleDb(database);
  const rows = await db
    .select({
      type: acctGeneralLedger.type,
      amountMyr: acctGeneralLedger.amountMyr,
      description: acctGeneralLedger.description,
    })
    .from(acctGeneralLedger)
    .where(
      and(
        lt(acctGeneralLedger.entryDate, cutoff),
        supplierMatchSql(supplierKey),
      ),
    );
  return sumGlRows(rows, kind);
}

/**
 * COGS deducted from a supplier wallet. Match the selected supplier account
 * through supplierOrder instead of assigning every local-prepaid order to
 * every supplier's statement.
 *
 * Wallet top-ups are recorded in MYR, so only LOCAL_PREPAID order costs are
 * deducted here. Cross-border COGS need their own currency-converted wallet
 * accounting before they can be included safely.
 */
async function sumApiCogsMyr(
  database: D1Database,
  supplierKey: string,
  range: { from?: Date; to: Date },
): Promise<number> {
  const db = createDrizzleDb(database);
  const key = supplierKey.trim().toLowerCase();
  const conditions = [lt(order.paidAt, range.to)];
  if (range.from) conditions.push(gte(order.paidAt, range.from));

  const rows = await db
    .select({
      cogsAmountMyrCents: order.cogsAmountMyrCents,
      cogsSource: order.cogsSource,
      fulfillmentModeSnapshot: order.fulfillmentModeSnapshot,
      provider: supplierBinding.provider,
    })
    .from(supplierOrder)
    .innerJoin(order, eq(order.id, supplierOrder.orderId))
    .innerJoin(supplierBinding, eq(supplierBinding.id, supplierOrder.supplierBindingId))
    .where(and(...conditions));

  let sum = 0;
  for (const row of rows) {
    if (key !== "all" && row.provider.toLowerCase() !== key) continue;
    // A supplier task left behind by a safe MANUAL override is not an API debit.
    // Other AUTO states remain included because the supplier may already have charged.
    if (row.fulfillmentModeSnapshot === "MANUAL") continue;
    if (row.cogsSource !== "LOCAL_PREPAID") continue;
    const cents = Number(row.cogsAmountMyrCents ?? 0);
    if (Number.isFinite(cents) && cents > 0) sum += cents / 100;
  }
  return round2(sum);
}

async function calculateWalletBalanceBefore(
  database: D1Database,
  cutoff: Date,
  supplierKey: string,
): Promise<number> {
  const [topups, refunds, platformFees, apiDeductions, manualDeductions] = await Promise.all([
    sumGlBefore(database, cutoff, supplierKey, "topup"),
    sumGlBefore(database, cutoff, supplierKey, "refund"),
    sumGlBefore(database, cutoff, supplierKey, "platform_fee"),
    sumApiCogsMyr(database, supplierKey, { to: cutoff }),
    sumGlBefore(database, cutoff, supplierKey, "manual_deduction"),
  ]);
  return round2(topups + refunds - platformFees - apiDeductions - manualDeductions);
}

export type WalletStatement = {
  yearMonth: string;
  supplierKey: string;
  openingBalanceMyr: number;
  topupMyr: number;
  refundsMyr: number;
  apiDeductionsMyr: number;
  manualDeductionsMyr: number;
  platformFeesMyr: number;
  closingBalanceMyr: number;
  formula: string;
};

export async function buildSupplierWalletStatement(
  database: D1Database,
  yearMonth: string,
  supplierKey: string,
  openingBalanceOverride?: number | null,
): Promise<WalletStatement> {
  const { from, to } = monthBounds(yearMonth);
  const opening =
    openingBalanceOverride != null && Number.isFinite(openingBalanceOverride)
      ? round2(openingBalanceOverride)
      : await calculateWalletBalanceBefore(database, from, supplierKey);

  const topupMyr = await sumGl(database, yearMonth, supplierKey, "topup");
  const refundsMyr = await sumGl(database, yearMonth, supplierKey, "refund");
  const platformFeesMyr = await sumGl(database, yearMonth, supplierKey, "platform_fee");
  const apiDeductionsMyr = await sumApiCogsMyr(database, supplierKey, { from, to });
  const manualDeductionsMyr = await sumGl(database, yearMonth, supplierKey, "manual_deduction");
  const closingBalanceMyr = round2(opening + topupMyr + refundsMyr - apiDeductionsMyr - manualDeductionsMyr - platformFeesMyr);

  return {
    yearMonth,
    supplierKey,
    openingBalanceMyr: opening,
    topupMyr,
    refundsMyr,
    apiDeductionsMyr,
    manualDeductionsMyr,
    platformFeesMyr,
    closingBalanceMyr,
    formula: "Closing = Opening + Top-ups + Refunds - API COGS - Manual portal deductions - Platform fees",
  };
}

export async function buildStatementWithOpening(
  database: D1Database,
  yearMonth: string,
  supplierKey: string,
  openingBalanceMyr?: number | null,
) {
  return buildSupplierWalletStatement(database, yearMonth, supplierKey, openingBalanceMyr);
}

export async function exportMonthlySupplierCogsCsv(
  database: D1Database,
  yearMonth: string,
): Promise<string> {
  const db = createDrizzleDb(database);
  const { from, to } = monthBounds(yearMonth);

  const rows = await db
    .select({
      orderNo: order.orderNo,
      invoiceNo: order.invoiceNo,
      paidAt: order.paidAt,
      productId: order.productId,
      cogsAmountMyrCents: order.cogsAmountMyrCents,
      cogsSource: order.cogsSource,
    })
    .from(order)
    .where(and(gte(order.paidAt, from), lt(order.paidAt, to)));

  const lines = ["Order_ID,Date,Product_ID,Deduction_Amount_MYR,COGS_Source"];
  for (const r of rows) {
    const cents = r.cogsAmountMyrCents ?? 0;
    if (cents <= 0) continue;
    if (r.cogsSource && r.cogsSource !== "LOCAL_PREPAID") continue;
    const id = (r.invoiceNo || r.orderNo || "").replace(/"/g, '""');
    const date = r.paidAt ? new Date(r.paidAt).toISOString() : "";
    const desc = String(r.productId ?? "").replace(/"/g, '""');
    const amt = (cents / 100).toFixed(2);
    lines.push(`"${id}","${date}","${desc}",${amt},"${r.cogsSource || ""}"`);
  }
  return lines.join("\n");
}

export function formatWalletStatementText(s: WalletStatement): string {
  const label = s.supplierKey.toUpperCase();
  return [
    `${label} Wallet Statement (Month: ${s.yearMonth})`,
    `Opening Balance,${s.openingBalanceMyr.toFixed(2)}`,
    `(+) Top-up,${s.topupMyr.toFixed(2)}`,
    `(+) Refunds,${s.refundsMyr.toFixed(2)}`,
    `(-) API Deductions (COGS),${s.apiDeductionsMyr.toFixed(2)}`,
    `(-) Manual Supplier Portal Deductions,${s.manualDeductionsMyr.toFixed(2)}`,
    `(-) Platform / Membership Fees,${s.platformFeesMyr.toFixed(2)}`,
    `Closing Balance,${s.closingBalanceMyr.toFixed(2)}`,
    s.formula,
  ].join("\n");
}
