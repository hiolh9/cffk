import assert from "node:assert/strict";

// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { test } from "bun:test";
import { listAccountingAccounts } from "../../server/accounting/accounts.ts";
import { createGlEntry, computeMonthlyPnL } from "../../server/accounting/pnl.ts";
import { createPersonalPurchase as createOrderPersonalPurchase } from "../../server/accounting/personal-purchases.ts";
import { reimbursePersonalPurchase as reimburseOrderPersonalPurchase } from "../../server/accounting/personal-purchases.ts";
import { recordPrepaymentTopup } from "../../server/accounting/supplier-wallet.ts";
import { createTestDatabase } from "../helpers/sqlite-d1";

test("personal funds permanently contributed to supplier prepaid create equity, not Owner Advance", async () => {
  const { database, sqlite, close } = createTestDatabase({ fullAccountingSchema: true });
  try {
    const date = new Date("2026-12-05T02:00:00.000Z");
    const input = {
      entryDate: date,
      amountMyr: 500,
      invoiceRef: "MOO-CAPITAL-001",
      supplierKey: "moogold",
      fundedBy: "owner-capital" as const,
      processingFeeMyr: 1.5,
      paymentChannel: "personal-bank",
    };

    const first = await recordPrepaymentTopup(database, input);
    assert.equal(first.type, "Prepayment");
    assert.equal(first.fundedBy, "owner-capital");
    assert.equal(first.ownerAdvanceIncreaseMyr, 0);
    assert.equal(first.alreadyRecorded, false);

    const retry = await recordPrepaymentTopup(database, input);
    assert.equal(retry.alreadyRecorded, true);
    assert.equal(retry.journalEntryId, first.journalEntryId);
    await assert.rejects(
      () => recordPrepaymentTopup(database, { ...input, fundedBy: "owner" }),
      /SUPPLIER_PREPAYMENT_TOPUP_REF_CONFLICT/,
    );

    const rows = sqlite.query(
      "SELECT entryId, type, amountMyr, description, journalEntryId FROM acctGeneralLedger ORDER BY entryId",
    ).all() as Array<{ entryId: string; type: string; amountMyr: number; description: string; journalEntryId: string | null }>;
    assert.equal(rows.length, 2);
    const principal = rows.find(row => row.entryId === first.entryId);
    const fee = rows.find(row => row.entryId === first.feeEntryId);
    assert.equal(principal?.type, "Prepayment");
    assert.equal(principal?.amountMyr, -500);
    assert.match(principal?.description ?? "", /\[funded:owner-capital\]/);
    assert.ok(principal?.journalEntryId);
    assert.equal(fee?.type, "Expense");
    assert.equal(fee?.amountMyr, -1.5);
    assert.match(fee?.description ?? "", /\[funded:owner-capital\]/);
    assert.ok(fee?.journalEntryId);

    const accounts = await listAccountingAccounts(database);
    const balance = (id: string) => Number(accounts.find(account => account.accountId === id)?.balanceMyr ?? 0);
    assert.equal(balance("SYS-SUPPLIER-PREPAID"), 500);
    assert.equal(balance("SYS-OWNER-CAPITAL"), 501.5);
    assert.equal(balance("SYS-OWNER-CURRENT"), 0);
    assert.equal(balance("SYS-GATEWAY-FEE"), 1.5);

    const topupJournalLines = sqlite.query(
      `SELECT l.accountId, l.debitMyr, l.creditMyr
       FROM acctJournalLine l INNER JOIN acctJournalEntry e ON e.entryId = l.entryId
       WHERE e.sourceType = 'OWNER_CAPITAL_FUNDED_SUPPLIER_TOPUP'`,
    ).all() as Array<{ accountId: string; debitMyr: number; creditMyr: number }>;
    assert.equal(Number(topupJournalLines.find(line => line.accountId === "SYS-SUPPLIER-PREPAID")?.debitMyr), 500);
    assert.equal(Number(topupJournalLines.find(line => line.accountId === "SYS-OWNER-CAPITAL")?.creditMyr), 500);
    assert.equal(topupJournalLines.some(line => line.accountId === "SYS-OWNER-CURRENT"), false);

    const pnl = await computeMonthlyPnL(database, "2026-12");
    assert.equal(pnl.excluded.prepaymentsMyr, 500);
    assert.equal(pnl.excluded.ownerAdvanceMyr, 0);
    assert.equal(pnl.glExpensesMyr, 1.5);
  } finally {
    close();
  }
});

test("personal Taobao COGS paid with permanent owner capital does not create a repayable advance", async () => {
  const { database, sqlite, close } = createTestDatabase({ fullAccountingSchema: true });
  try {
    const now = Date.UTC(2026, 11, 5, 3, 0, 0);
    sqlite.query(
      `INSERT INTO "order" (
        "orderNo", "invoiceNo", "productNameSnapshot", "unitPrice", "quantity",
        "amount", "paymentProvider", "deliveryTypeSnapshot", "status",
        "paymentStatus", "paidAt", "createdAt", "updatedAt"
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "ORD-OWNER-CAPITAL", "INV-OWNER-CAPITAL", "Taobao digital product", 10000, 1,
      10000, "ADMIN_MANUAL", "MANUAL", "PAID", "PAID", now, now, now,
    );
    const orderRow = sqlite.query(
      `SELECT id FROM "order" WHERE "orderNo" = ?`,
    ).get("ORD-OWNER-CAPITAL") as { id: number };

    const purchase = await createOrderPersonalPurchase(database, {
      sourceOrderPk: orderRow.id,
      supplierName: "Taobao",
      supplierOrderRef: "TB-OWNER-CAPITAL-001",
      purchaseDate: new Date(now),
      currency: "CNY",
      originalAmount: 100,
      amountMyr: 70,
      paymentFeeMyr: 2,
      paidBy: "OWNER_CAPITAL",
      paymentChannel: "personal-bank",
      isTaxDeductible: true,
    });
    assert.equal(purchase.paidBy, "OWNER_CAPITAL");
    assert.equal(purchase.productAmountMyr, 68);

    const cogs = sqlite.query(
      `SELECT cogsAmountMyrCents FROM "order" WHERE id = ?`,
    ).get(orderRow.id) as { cogsAmountMyrCents: number };
    assert.equal(cogs.cogsAmountMyrCents, 6800);

    const journalLines = sqlite.query(
      `SELECT l.accountId, SUM(l.debitMyr) AS debitMyr, SUM(l.creditMyr) AS creditMyr
       FROM acctJournalLine l INNER JOIN acctJournalEntry e ON e.entryId = l.entryId
       WHERE e.sourceType = 'PERSONAL_TAOBAO_PURCHASE'
       GROUP BY l.accountId`,
    ).all() as Array<{ accountId: string; debitMyr: number; creditMyr: number }>;
    assert.equal(Number(journalLines.find(line => line.accountId === "SYS-COGS")?.debitMyr), 68);
    assert.equal(Number(journalLines.find(line => line.accountId === "SYS-PAYMENT-FEE")?.debitMyr), 2);
    assert.equal(Number(journalLines.find(line => line.accountId === "SYS-OWNER-CAPITAL")?.creditMyr), 70);
    assert.equal(journalLines.some(line => line.accountId === "SYS-OWNER-CURRENT"), false);

    await assert.rejects(
      () => reimburseOrderPersonalPurchase(database, {
        purchaseId: purchase.purchaseId,
        bankAccountId: "BANK-NOT-USED",
        amountMyr: 70,
        reimbursementDate: new Date(now + 1000),
        reference: "OWNER-CAPITAL-NO-REIMBURSE",
      }),
      /PERSONAL_PURCHASE_NOT_FOUND/,
    );

    const pnl = await computeMonthlyPnL(database, "2026-12");
    assert.equal(pnl.cogsMyr, 68);
    assert.equal(pnl.cogsPersonalAdvanceMyr, 0);
    assert.equal(pnl.glExpensesMyr, 2);
    assert.equal(pnl.excluded.ownerAdvanceMyr, 0);
  } finally {
    close();
  }
});

test("Capital Injection posts to Owner Capital equity, not Owner Current liability", async () => {
  const { database, sqlite, close } = createTestDatabase({ fullAccountingSchema: true });
  try {
    const now = Date.now();
    sqlite.query(
      `INSERT INTO acctAccount (
        accountId, accountType, accountName, currency, openingBalanceMyr,
        isSystem, isActive, createdAt, updatedAt
      ) VALUES (?, 'BANK', ?, 'MYR', 1000, 0, 1, ?, ?)`,
    ).run("BANK-OWNER-CAPITAL", "Owner capital deposit bank", now, now);

    const result = await createGlEntry(database, {
      entryId: "GL-CAPITAL-EQUITY-TEST",
      entryDateMs: now,
      type: "Capital_Injection",
      description: "Owner capital introduced to business bank",
      amountMyr: 250,
      bankAccountId: "BANK-OWNER-CAPITAL",
    });
    assert.equal(result.journalEntryId, "JRN-GL-CAPITAL-EQUITY-TEST");

    const lines = sqlite.query(
      "SELECT accountId, debitMyr, creditMyr FROM acctJournalLine WHERE entryId = ?",
    ).all(result.journalEntryId) as Array<{ accountId: string; debitMyr: number; creditMyr: number }>;
    assert.equal(Number(lines.find(line => line.accountId === "BANK-OWNER-CAPITAL")?.debitMyr), 250);
    assert.equal(Number(lines.find(line => line.accountId === "SYS-OWNER-CAPITAL")?.creditMyr), 250);
    assert.equal(lines.some(line => line.accountId === "SYS-OWNER-CURRENT"), false);

    const accounts = await listAccountingAccounts(database);
    assert.equal(Number(accounts.find(account => account.accountId === "SYS-OWNER-CAPITAL")?.balanceMyr), 250);
    assert.equal(Number(accounts.find(account => account.accountId === "SYS-OWNER-CURRENT")?.balanceMyr ?? 0), 0);
  } finally {
    close();
  }
});
