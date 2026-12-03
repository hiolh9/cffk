import assert from "node:assert/strict";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { test } from "bun:test";
import { buildMonthlyExportPack } from "../../server/accounting/monthly-export";
import { createTestDatabase } from "../helpers/sqlite-d1";

test("monthly accounting pack filters invoice and receipt documents by Malaysia-local month", async () => {
  const { database, sqlite, close } = createTestDatabase({ fullAccountingSchema: true });

  try {
    // Document rows reference orders. The export only needs the document records,
    // so disable FK checks for these isolated date-boundary fixtures.
    sqlite.run("PRAGMA foreign_keys = OFF");

    const monthStart = Date.UTC(2025, 11, 31, 16, 0, 0);
    const monthEnd = Date.UTC(2026, 0, 31, 16, 0, 0);
    const fixtures = [
      { suffix: "before", issuedAt: monthStart - 1 },
      { suffix: "inside", issuedAt: monthStart },
      { suffix: "end", issuedAt: monthEnd },
    ];
    const now = Date.UTC(2026, 0, 15, 0, 0, 0);

    for (const fixture of fixtures) {
      const orderId = fixture.suffix === "before" ? 101 : fixture.suffix === "inside" ? 102 : 103;
      sqlite.query(`
        INSERT INTO acctInvoice (
          invoiceId, invoiceNo, orderId, issuedAt, amountMinor, currency,
          status, voidReason, snapshotJson, createdAt, createdBy
        ) VALUES (?, ?, ?, ?, 1000, 'MYR', 'ISSUED', NULL, '{}', ?, NULL)
      `).run(`invoice-${fixture.suffix}`, `INV-${fixture.suffix}`, orderId, fixture.issuedAt, now);

      sqlite.query(`
        INSERT INTO acctReceipt (
          receiptId, receiptNo, orderId, issuedAt, amountMinor, currency,
          paymentMethod, paymentReference, bankTransferReference, status,
          voidReason, snapshotJson, createdAt, createdBy
        ) VALUES (?, ?, ?, ?, 1000, 'MYR', 'FPX', NULL, NULL, 'ISSUED', NULL, '{}', ?, NULL)
      `).run(`receipt-${fixture.suffix}`, `RCT-${fixture.suffix}`, orderId, fixture.issuedAt, now);
    }

    const pack = await buildMonthlyExportPack(database, "2026-01");
    const invoices = pack.files.find((file) => file.filename.endsWith("_19_invoices.csv"));
    const receipts = pack.files.find((file) => file.filename.endsWith("_17_receipts.csv"));

    assert.ok(invoices, "invoice CSV should be present");
    assert.ok(receipts, "receipt CSV should be present");
    assert.equal(invoices.rowCount, 1);
    assert.equal(receipts.rowCount, 1);
    assert.match(invoices.content, /INV-inside/);
    assert.doesNotMatch(invoices.content, /INV-before|INV-end/);
    assert.match(receipts.content, /RCT-inside/);
    assert.doesNotMatch(receipts.content, /RCT-before|RCT-end/);
  } finally {
    close();
  }
});
