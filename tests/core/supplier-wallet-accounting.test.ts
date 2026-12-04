import assert from "node:assert/strict";

// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { test } from "bun:test";
import {
  recordPrepaymentTopup,
  recordSupplierWalletRefund,
  recordSupplierWalletManualDeduction,
} from "../../server/accounting/supplier-wallet.ts";
import { createTestDatabase } from "../helpers/sqlite-d1";

function createLedgerTable(sqlite: ReturnType<typeof createTestDatabase>["sqlite"]) {
  sqlite.run(`
    CREATE TABLE acctGeneralLedger (
      entryId TEXT PRIMARY KEY NOT NULL,
      entryDate INTEGER NOT NULL,
      type TEXT NOT NULL,
      description TEXT NOT NULL,
      bankAccountId TEXT,
      journalEntryId TEXT,
      amountMyr REAL NOT NULL,
      isTaxDeductible INTEGER NOT NULL DEFAULT 0,
      createdAt INTEGER NOT NULL,
      createdBy TEXT,
      updatedAt INTEGER NOT NULL
    )
  `);
  sqlite.run(`
    CREATE TABLE acctAccount (
      accountId TEXT PRIMARY KEY NOT NULL,
      accountType TEXT NOT NULL,
      accountName TEXT NOT NULL,
      providerKey TEXT,
      custodianKey TEXT,
      assetSymbol TEXT,
      network TEXT,
      walletAddress TEXT,
      tokenContractAddress TEXT,
      currency TEXT NOT NULL DEFAULT 'MYR',
      openingBalanceMyr REAL NOT NULL DEFAULT 0,
      openingBalanceDate INTEGER,
      isSystem INTEGER NOT NULL DEFAULT 0,
      isActive INTEGER NOT NULL DEFAULT 1,
      notes TEXT,
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL
    )
  `);
  sqlite.run(`
    CREATE TABLE acctJournalEntry (
      entryId TEXT PRIMARY KEY NOT NULL,
      entryDate INTEGER NOT NULL,
      sourceType TEXT NOT NULL,
      sourceId TEXT NOT NULL,
      description TEXT NOT NULL,
      createdAt INTEGER NOT NULL,
      createdBy TEXT
    )
  `);
  sqlite.run("CREATE UNIQUE INDEX acctJournalEntry_source_unique ON acctJournalEntry(sourceType, sourceId)");
  sqlite.run(`
    CREATE TABLE acctJournalLine (
      lineId INTEGER PRIMARY KEY AUTOINCREMENT,
      entryId TEXT NOT NULL,
      accountId TEXT NOT NULL,
      debitMyr REAL NOT NULL DEFAULT 0,
      creditMyr REAL NOT NULL DEFAULT 0,
      memo TEXT
    )
  `);
  sqlite.run("CREATE UNIQUE INDEX acctGeneralLedger_journalEntry_unique ON acctGeneralLedger(journalEntryId) WHERE journalEntryId IS NOT NULL");
}

test("owner-funded supplier top-up records prepaid asset and owner advance without expensing the top-up", async () => {
  const { database, sqlite, close } = createTestDatabase();
  try {
    createLedgerTable(sqlite);
    const result = await recordPrepaymentTopup(database, {
      entryDate: new Date("2026-11-28T00:00:00.000Z"),
      amountMyr: 500,
      invoiceRef: "MOO-INV-1",
      supplierKey: "moogold",
      fundedBy: "owner",
      processingFeeMyr: 1.5,
      paymentChannel: "tng",
      createdBy: "admin-1",
    });

    assert.equal(result.type, "Prepayment_Personal_Advance");
    assert.equal(result.fundedBy, "owner");
    assert.equal(result.amountMyr, -500);
    assert.equal(result.ownerAdvanceIncreaseMyr, 501.5);
    assert.equal(result.alreadyRecorded, false);
    const retry = await recordPrepaymentTopup(database, {
      entryDate: new Date("2026-11-28T00:00:00.000Z"),
      amountMyr: 500,
      invoiceRef: "MOO-INV-1",
      supplierKey: "moogold",
      fundedBy: "owner",
      processingFeeMyr: 1.5,
      paymentChannel: "tng",
      createdBy: "admin-1",
    });
    assert.equal(retry.alreadyRecorded, true);
    await assert.rejects(
      () => recordPrepaymentTopup(database, {
        entryDate: new Date("2026-11-28T00:00:00.000Z"),
        amountMyr: 500,
        invoiceRef: "MOO-INV-1",
        supplierKey: "moogold",
        fundedBy: "owner",
        processingFeeMyr: 0,
      }),
      /SUPPLIER_PREPAYMENT_TOPUP_REF_CONFLICT/,
    );
    await assert.rejects(
      () => recordPrepaymentTopup(database, {
        entryDate: new Date("2026-11-28T00:00:00.000Z"),
        amountMyr: 501,
        invoiceRef: "MOO-INV-1",
        supplierKey: "moogold",
        fundedBy: "owner",
        processingFeeMyr: 1.5,
      }),
      /SUPPLIER_PREPAYMENT_TOPUP_REF_CONFLICT/,
    );

    const rows = sqlite.query(
      "SELECT type, description, amountMyr, isTaxDeductible, journalEntryId FROM acctGeneralLedger ORDER BY rowid",
    ).all() as Array<{ type: string; description: string; amountMyr: number; isTaxDeductible: number; journalEntryId: string | null }>;

    assert.equal(rows.length, 2);
    assert.equal(rows[0]?.type, "Prepayment_Personal_Advance");
    assert.equal(rows[0]?.amountMyr, -500);
    assert.equal(rows[0]?.isTaxDeductible, 0);
    assert.match(rows[0]?.description ?? "", /\[supplier:moogold\]/);
    assert.match(rows[0]?.description ?? "", /\[funded:owner\]/);

    assert.equal(rows[1]?.type, "Expense_Personal_Advance");
    assert.equal(rows[1]?.amountMyr, -1.5);
    assert.equal(rows[1]?.isTaxDeductible, 1);
    assert.ok(rows[0]?.journalEntryId, "supplier prepayment GL row must link to its balanced journal");
    assert.ok(rows[1]?.journalEntryId, "owner-paid fee GL row must link to its own balanced journal");
    assert.notEqual(rows[0]?.journalEntryId, rows[1]?.journalEntryId);

    const journals = sqlite.query(
      "SELECT entryId, sourceType FROM acctJournalEntry ORDER BY rowid",
    ).all() as Array<{ entryId: string; sourceType: string }>;
    assert.equal(journals.length, 2);
    assert.deepEqual(journals.map((row) => row.sourceType).sort(), [
      "OWNER_FUNDED_SUPPLIER_TOPUP",
      "OWNER_FUNDED_SUPPLIER_TOPUP_FEE",
    ]);

    const journalLines = sqlite.query(
      "SELECT accountId, debitMyr, creditMyr FROM acctJournalLine ORDER BY entryId, lineId",
    ).all() as Array<{ accountId: string; debitMyr: number; creditMyr: number }>;
    assert.equal(journalLines.length, 4);
    for (const journal of journals) {
      const lines = sqlite.query(
        "SELECT debitMyr, creditMyr FROM acctJournalLine WHERE entryId = ?",
      ).all(journal.entryId) as Array<{ debitMyr: number; creditMyr: number }>;
      const debits = lines.reduce((sum, line) => sum + line.debitMyr, 0);
      const credits = lines.reduce((sum, line) => sum + line.creditMyr, 0);
      assert.equal(debits, credits, "every owner-funded journal must balance");
    }
  } finally {
    close();
  }
});

test("legacy owner-funded supplier top-up is linked to balanced journals on a safe retry", async () => {
  const { database, sqlite, close } = createTestDatabase();
  try {
    createLedgerTable(sqlite);
    const date = new Date("2026-11-27T00:00:00.000Z").getTime();
    const now = Date.now();
    sqlite.run(
      "INSERT INTO acctGeneralLedger (entryId, entryDate, type, description, bankAccountId, journalEntryId, amountMyr, isTaxDeductible, createdAt, createdBy, updatedAt) VALUES (?, ?, 'Prepayment_Personal_Advance', ?, NULL, NULL, -500, 0, ?, 'admin-1', ?)",
      "GL-PREPAYMENT-moogold-moo-legacy-1",
      date,
      "Owner-funded prepayment [supplier:moogold] [invoice-ref:moo-legacy-1] [funded:owner]",
      now,
      now,
    );
    sqlite.run(
      "INSERT INTO acctGeneralLedger (entryId, entryDate, type, description, bankAccountId, journalEntryId, amountMyr, isTaxDeductible, createdAt, createdBy, updatedAt) VALUES (?, ?, 'Expense_Personal_Advance', ?, NULL, NULL, -1.5, 1, ?, 'admin-1', ?)",
      "GL-PREPAYMENT-moogold-moo-legacy-1-FEE",
      date,
      "Top-up processing fee [supplier:moogold] [Topup_Processing_Fee] [funded:owner]",
      now,
      now,
    );

    const result = await recordPrepaymentTopup(database, {
      entryDate: new Date(date),
      amountMyr: 500,
      invoiceRef: "MOO-LEGACY-1",
      supplierKey: "moogold",
      fundedBy: "owner",
      processingFeeMyr: 1.5,
    });
    assert.equal(result.alreadyRecorded, true);

    const rows = sqlite.query(
      "SELECT journalEntryId FROM acctGeneralLedger ORDER BY entryId",
    ).all() as Array<{ journalEntryId: string | null }>;
    assert.equal(rows.length, 2);
    assert.ok(rows.every((row) => Boolean(row.journalEntryId)));

    const journals = sqlite.query(
      "SELECT entryId FROM acctJournalEntry ORDER BY entryId",
    ).all() as Array<{ entryId: string }>;
    assert.equal(journals.length, 2);
    for (const journal of journals) {
      const totals = sqlite.query(
        "SELECT SUM(debitMyr) AS debits, SUM(creditMyr) AS credits FROM acctJournalLine WHERE entryId = ?",
      ).get(journal.entryId) as { debits: number; credits: number };
      assert.equal(totals.debits, totals.credits);
    }
  } finally {
    close();
  }
});

test("supplier wallet refund is recorded as a positive prepaid asset credit and keeps its reference", async () => {
  const { database, sqlite, close } = createTestDatabase();
  try {
    createLedgerTable(sqlite);
    const result = await recordSupplierWalletRefund(database, {
      entryDate: new Date("2026-11-28T00:00:00.000Z"),
      amountMyr: 42.75,
      supplierKey: "moogold",
      refundRef: "CREDIT-42",
      description: "Refund for failed upstream order",
      createdBy: "admin-1",
    });

    assert.equal(result.type, "Prepayment_Refund");
    assert.equal(result.amountMyr, 42.75);
    assert.equal(result.alreadyRecorded, false);
    const retry = await recordSupplierWalletRefund(database, {
      entryDate: new Date("2026-11-28T00:00:00.000Z"),
      amountMyr: 42.75,
      supplierKey: "moogold",
      refundRef: "CREDIT-42",
      description: "Refund for failed upstream order",
      createdBy: "admin-1",
    });
    assert.equal(retry.alreadyRecorded, true);
    await assert.rejects(
      () => recordSupplierWalletRefund(database, {
        entryDate: new Date("2026-11-28T00:00:00.000Z"),
        amountMyr: 43,
        supplierKey: "moogold",
        refundRef: "CREDIT-42",
      }),
      /SUPPLIER_WALLET_REFUND_REF_CONFLICT/,
    );
    await assert.rejects(
      () => recordSupplierWalletRefund(database, {
        entryDate: new Date("2026-11-28T00:00:00.000Z"),
        amountMyr: 10,
        supplierKey: "moogold",
      }),
      /SUPPLIER_WALLET_REFUND_REFERENCE_REQUIRED/,
    );

    const [row] = sqlite.query(
      "SELECT type, description, amountMyr, isTaxDeductible FROM acctGeneralLedger",
    ).all() as Array<{ type: string; description: string; amountMyr: number; isTaxDeductible: number }>;

    assert.equal(row?.type, "Prepayment_Refund");
    assert.equal(row?.amountMyr, 42.75);
    assert.equal(row?.isTaxDeductible, 0);
    assert.match(row?.description ?? "", /\[supplier:moogold\]/);
    assert.match(row?.description ?? "", /\[refund-ref:credit-42\]/);
    assert.match(row?.description ?? "", /CREDIT-42/);
  } finally {
    close();
  }
});

test("manual supplier portal debit reduces the prepaid wallet once per upstream reference", async () => {
  const { database, sqlite, close } = createTestDatabase();
  try {
    createLedgerTable(sqlite);
    const input = {
      entryDate: new Date("2026-11-30T12:00:00.000Z"),
      amountMyr: 8.28,
      supplierKey: "moogold",
      supplierOrderRef: "MOO-ORDER-42",
      orderId: 42,
      createdBy: "admin-1",
    };

    const first = await recordSupplierWalletManualDeduction(database, input);
    const retry = await recordSupplierWalletManualDeduction(database, input);

    assert.equal(first.amountMyr, -8.28);
    assert.equal(first.totalMyrForOrder, 8.28);
    assert.equal(first.alreadyRecorded, false);
    assert.equal(retry.amountMyr, -8.28);
    assert.equal(retry.totalMyrForOrder, 8.28);
    assert.equal(retry.alreadyRecorded, true);

    const rows = sqlite.query(
      "SELECT entryId, type, description, amountMyr, isTaxDeductible FROM acctGeneralLedger",
    ).all() as Array<{ entryId: string; type: string; description: string; amountMyr: number; isTaxDeductible: number }>;

    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.type, "Prepayment_Consumption");
    assert.equal(rows[0]?.amountMyr, -8.28);
    assert.equal(rows[0]?.isTaxDeductible, 0);
    assert.ok(rows[0]?.description.includes("[supplier:moogold]"));
    assert.ok(rows[0]?.description.includes("[manual-order:42]"));

    await assert.rejects(
      () => recordSupplierWalletManualDeduction(database, { ...input, orderId: 43 }),
      /SUPPLIER_MANUAL_REF_ALREADY_USED/,
    );
  } finally {
    close();
  }
});
