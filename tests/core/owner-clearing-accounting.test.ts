import assert from "node:assert/strict";

// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { test } from "bun:test";
import {
  createOwnerClearingTransfer,
  listAccountingAccounts,
} from "../../server/accounting/accounts.ts";
import {
  recordPrepaymentTopupFromOwnerClearing,
} from "../../server/accounting/supplier-wallet.ts";
import { createTestDatabase } from "../helpers/sqlite-d1";

function createAccountingTables(sqlite: ReturnType<typeof createTestDatabase>["sqlite"]) {
  sqlite.run("CREATE TABLE acctAccount (accountId TEXT PRIMARY KEY NOT NULL, accountType TEXT NOT NULL, accountName TEXT NOT NULL, providerKey TEXT, assetSymbol TEXT, network TEXT, walletAddress TEXT, currency TEXT NOT NULL DEFAULT 'MYR', openingBalanceMyr REAL NOT NULL DEFAULT 0, openingBalanceDate INTEGER, isSystem INTEGER NOT NULL DEFAULT 0, isActive INTEGER NOT NULL DEFAULT 1, notes TEXT, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL)");
  sqlite.run("CREATE TABLE acctJournalEntry (entryId TEXT PRIMARY KEY NOT NULL, entryDate INTEGER NOT NULL, sourceType TEXT NOT NULL, sourceId TEXT NOT NULL, description TEXT NOT NULL, createdAt INTEGER NOT NULL, createdBy TEXT)");
  sqlite.run("CREATE UNIQUE INDEX acctJournalEntry_source_unique ON acctJournalEntry(sourceType, sourceId)");
  sqlite.run("CREATE TABLE acctJournalLine (lineId INTEGER PRIMARY KEY AUTOINCREMENT, entryId TEXT NOT NULL, accountId TEXT NOT NULL, debitMyr REAL NOT NULL DEFAULT 0, creditMyr REAL NOT NULL DEFAULT 0, memo TEXT)");
  sqlite.run("CREATE TABLE acctGeneralLedger (entryId TEXT PRIMARY KEY NOT NULL, entryDate INTEGER NOT NULL, type TEXT NOT NULL, description TEXT NOT NULL, bankAccountId TEXT, journalEntryId TEXT, amountMyr REAL NOT NULL, isTaxDeductible INTEGER NOT NULL DEFAULT 0, createdAt INTEGER NOT NULL, createdBy TEXT, updatedAt INTEGER NOT NULL)");
  sqlite.run("CREATE UNIQUE INDEX acctGeneralLedger_journalEntry_unique ON acctGeneralLedger(journalEntryId) WHERE journalEntryId IS NOT NULL");

  // Account balances also reconcile supplier API wallet COGS from the supplier
  // task ledger. This legacy test database uses the pre-COGS base schema, so
  // add only the columns / empty join tables needed by that read-only query.
  sqlite.run('ALTER TABLE "order" ADD COLUMN cogsSource TEXT');
  sqlite.run('ALTER TABLE "order" ADD COLUMN cogsAmountMyrCents INTEGER NOT NULL DEFAULT 0');
  sqlite.run('ALTER TABLE "order" ADD COLUMN fulfillmentModeSnapshot TEXT NOT NULL DEFAULT "AUTO"');
  sqlite.run("CREATE TABLE supplierBinding (id INTEGER PRIMARY KEY, provider TEXT NOT NULL)");
  sqlite.run("CREATE TABLE supplierOrder (id INTEGER PRIMARY KEY, orderId INTEGER NOT NULL, supplierBindingId INTEGER NOT NULL)");
}

test("company-to-owner clearing transfer is not a drawing and supplier top-up clears it into normal prepayment", async () => {
  const { database, sqlite, close } = createTestDatabase();
  try {
    createAccountingTables(sqlite);
    sqlite.run(
      "INSERT INTO acctAccount (accountId, accountType, accountName, currency, openingBalanceMyr, openingBalanceDate, isSystem, isActive, createdAt, updatedAt) VALUES ('BANK-MAYBANK', 'BANK', 'Business Maybank', 'MYR', 1000, 1793491200000, 0, 1, 1, 1)",
    );

    const transferInput = {
      bankAccountId: "BANK-MAYBANK",
      amountMyr: 1000,
      transferDate: new Date("2026-11-20T00:00:00.000Z"),
      bankReference: "MB-OWNER-TRANSFER-001",
      notes: "Transferred to personal Maybank for supplier payment",
      createdBy: "admin-1",
    };
    const transfer = await createOwnerClearingTransfer(database, transferInput);
    assert.equal(transfer.amountMyr, 1000);
    assert.equal(transfer.alreadyRecorded, false);

    const transferRetry = await createOwnerClearingTransfer(database, transferInput);
    assert.equal(transferRetry.alreadyRecorded, true);
    assert.equal(transferRetry.journalEntryId, transfer.journalEntryId);

    await assert.rejects(
      () => createOwnerClearingTransfer(database, { ...transferInput, amountMyr: 900 }),
      /OWNER_CLEARING_TRANSFER_REFERENCE_REUSED/,
    );

    const topupInput = {
      entryDate: new Date("2026-11-21T00:00:00.000Z"),
      amountMyr: 600,
      invoiceRef: "MOO-INV-600",
      supplierKey: "moogold",
      processingFeeMyr: 1.5,
      paymentChannel: "tng",
      createdBy: "admin-1",
    };
    const topup = await recordPrepaymentTopupFromOwnerClearing(database, topupInput);
    assert.equal(topup.type, "Prepayment");
    assert.equal(topup.fundedBy, "owner-clearing");
    assert.equal(topup.amountMyr, -600);
    assert.equal(topup.processingFeeMyr, -1.5);
    assert.equal(topup.ownerClearingUsedMyr, 601.5);
    assert.equal(topup.alreadyRecorded, false);

    const retry = await recordPrepaymentTopupFromOwnerClearing(database, topupInput);
    assert.equal(retry.alreadyRecorded, true);
    assert.equal(retry.entryId, topup.entryId);

    const accounts = await listAccountingAccounts(database);
    const balance = (type: string) => Number(accounts.find((account) => account.accountType === type)?.balanceMyr ?? 0);
    assert.equal(balance("OWNER_CLEARING"), 398.5);
    assert.equal(balance("SUPPLIER_PREPAID"), 600);
    assert.equal(balance("GATEWAY_FEE"), 1.5);
    assert.equal(balance("BANK"), 0);

    const glRows = sqlite.query(
      "SELECT type, description, amountMyr, journalEntryId, isTaxDeductible FROM acctGeneralLedger ORDER BY rowid",
    ).all() as Array<{ type: string; description: string; amountMyr: number; journalEntryId: string | null; isTaxDeductible: number }>;
    assert.equal(glRows.length, 2);
    assert.equal(glRows[0]?.type, "Prepayment");
    assert.equal(glRows[0]?.amountMyr, -600);
    assert.ok(glRows[0]?.description.includes("[funded:owner-clearing]"));
    assert.ok(glRows[0]?.journalEntryId);
    assert.equal(glRows[1]?.type, "Expense");
    assert.equal(glRows[1]?.amountMyr, -1.5);
    assert.equal(glRows[1]?.isTaxDeductible, 1);

    const personalAdvanceRows = sqlite.query(
      "SELECT COUNT(*) AS total FROM acctGeneralLedger WHERE type = 'Prepayment_Personal_Advance'",
    ).all() as Array<{ total: number }>;
    assert.equal(personalAdvanceRows[0]?.total, 0);

    await assert.rejects(
      () => recordPrepaymentTopupFromOwnerClearing(database, {
        ...topupInput,
        invoiceRef: "MOO-INV-TOO-MUCH",
        amountMyr: 400,
        processingFeeMyr: 0,
      }),
      /OWNER_CLEARING_INSUFFICIENT_FUNDS/,
    );
  } finally {
    close();
  }
});
