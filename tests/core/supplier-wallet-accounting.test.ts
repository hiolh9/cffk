import assert from "node:assert/strict";

// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { test } from "bun:test";
import {
  recordPrepaymentTopup,
  recordSupplierWalletRefund,
  recordSupplierWalletManualDeduction,
  sumDigitalAssetSupplierTopups,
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

    const rows = sqlite.query(
      "SELECT type, description, amountMyr, isTaxDeductible FROM acctGeneralLedger ORDER BY rowid",
    ).all() as Array<{ type: string; description: string; amountMyr: number; isTaxDeductible: number }>;

    assert.equal(rows.length, 2);
    assert.equal(rows[0]?.type, "Prepayment_Personal_Advance");
    assert.equal(rows[0]?.amountMyr, -500);
    assert.equal(rows[0]?.isTaxDeductible, 0);
    assert.match(rows[0]?.description ?? "", /\[supplier:moogold\]/);
    assert.match(rows[0]?.description ?? "", /\[funded:owner\]/);

    assert.equal(rows[1]?.type, "Expense_Personal_Advance");
    assert.equal(rows[1]?.amountMyr, -1.5);
    assert.equal(rows[1]?.isTaxDeductible, 1);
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


function createDigitalAssetEventTable(sqlite: ReturnType<typeof createTestDatabase>["sqlite"]) {
  sqlite.run(`
    CREATE TABLE acctDigitalAssetEvent (
      eventId TEXT PRIMARY KEY NOT NULL,
      eventDate INTEGER NOT NULL,
      eventType TEXT NOT NULL,
      outputValueMyr REAL NOT NULL DEFAULT 0,
      supplierKey TEXT,
      supplierReference TEXT
    )
  `);
}

test("MooGold crypto reloads appear in the supplier prepaid statement by MYR value and supplier reference", async () => {
  const { database, sqlite, close } = createTestDatabase();
  try {
    createDigitalAssetEventTable(sqlite);
    sqlite.query("INSERT INTO acctDigitalAssetEvent (eventId, eventDate, eventType, outputValueMyr, supplierKey, supplierReference) VALUES (?, ?, 'SUPPLIER_TOPUP', ?, ?, ?)").run(
      "DAE-MOO-1", new Date("2026-12-01T10:00:00.000Z").getTime(), 4400, "moogold", "3914381",
    );
    sqlite.query("INSERT INTO acctDigitalAssetEvent (eventId, eventDate, eventType, outputValueMyr, supplierKey, supplierReference) VALUES (?, ?, 'SUPPLIER_TOPUP', ?, ?, ?)").run(
      "DAE-OTHER-1", new Date("2026-12-01T10:00:00.000Z").getTime(), 900, "other-supplier", "OTHER-1",
    );
    sqlite.query("INSERT INTO acctDigitalAssetEvent (eventId, eventDate, eventType, outputValueMyr, supplierKey, supplierReference) VALUES (?, ?, 'SUPPLIER_TOPUP', ?, ?, ?)").run(
      "DAE-MOO-OLD", new Date("2026-11-30T23:59:59.000Z").getTime(), 300, "moogold", "OLD-1",
    );

    const month = await sumDigitalAssetSupplierTopups(database, "moogold", {
      from: new Date("2026-12-01T00:00:00.000Z"),
      to: new Date("2027-01-01T00:00:00.000Z"),
    });
    const yearToDate = await sumDigitalAssetSupplierTopups(database, "moogold", {
      to: new Date("2027-01-01T00:00:00.000Z"),
    });

    assert.equal(month, 4400);
    assert.equal(yearToDate, 4700);
  } finally {
    close();
  }
});
