import assert from "node:assert/strict";

// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { test } from "bun:test";
import { createBankTransfer, createOwnerClearingTransfer, derivePersonalPurchaseAmounts, listAccountingAccounts } from "../../server/accounting/accounts.ts";
import { computeMonthlyPnL } from "../../server/accounting/pnl.ts";
import {
  createPersonalPurchase as createOrderPersonalPurchase,
  reimbursePersonalPurchase as reimburseOrderPersonalPurchase,
} from "../../server/accounting/personal-purchases.ts";
import { createTestDatabase } from "../helpers/sqlite-d1";

test("CNY purchase separates the MYR payment fee from goods cost and derives goods FX", () => {
  const result = derivePersonalPurchaseAmounts({
    currency: "CNY",
    originalAmount: 500,
    amountMyr: 330,
    paymentFeeMyr: 5,
  });
  assert.deepEqual(result, {
    currency: "CNY",
    originalAmount: 500,
    exchangeRateToMyr: 0.65,
    productAmountMyr: 325,
    paymentFeeMyr: 5,
    amountMyr: 330,
  });
});

test("MYR purchase keeps local goods value separate from a MYR payment fee", () => {
  const result = derivePersonalPurchaseAmounts({
    currency: "MYR",
    originalAmount: 100,
    amountMyr: 105,
    paymentFeeMyr: 5,
  });
  assert.equal(result.productAmountMyr, 100);
  assert.equal(result.exchangeRateToMyr, 1);
  assert.equal(result.amountMyr, 105);
});

test("rejects a fee that consumes the entire payment and mismatched MYR goods value", () => {
  assert.throws(() => derivePersonalPurchaseAmounts({
    currency: "CNY",
    originalAmount: 500,
    amountMyr: 5,
    paymentFeeMyr: 5,
  }), /PERSONAL_PURCHASE_AMOUNT_INVALID/);

  assert.throws(() => derivePersonalPurchaseAmounts({
    currency: "MYR",
    originalAmount: 100,
    amountMyr: 105,
    paymentFeeMyr: 4,
  }), /PERSONAL_PURCHASE_MYR_AMOUNT_MISMATCH/);
});


test("the order-admin purchase path separates MYR fees from COGS and reimbursement retries are idempotent", async () => {
  const { database, sqlite, close } = createTestDatabase({ fullAccountingSchema: true });
  try {
    const now = Date.now();
    sqlite.query(
      `INSERT INTO "order" (
        "orderNo", "invoiceNo", "productNameSnapshot", "unitPrice", "quantity",
        "amount", "paymentProvider", "deliveryTypeSnapshot", "status",
        "paymentStatus", "paidAt", "createdAt", "updatedAt"
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      "ORD-ACCOUNTING-TEST", "INV-ACCOUNTING-TEST", "Digital top-up", 10000, 1,
      10000, "ADMIN_MANUAL", "MANUAL", "PAID", "PAID", now, now, now,
    );
    const orderRow = sqlite.query(
      `SELECT id FROM "order" WHERE "orderNo" = ?`,
    ).get("ORD-ACCOUNTING-TEST") as { id: number };

    const purchase = await createOrderPersonalPurchase(database, {
      sourceOrderPk: orderRow.id,
      supplierName: "Taobao",
      supplierOrderRef: "TB-ACCOUNTING-TEST-001",
      purchaseDate: new Date(now),
      currency: "CNY",
      originalAmount: 500,
      amountMyr: 330,
      paymentFeeMyr: 5,
      paidBy: "OWNER",
      isTaxDeductible: true,
    });
    assert.equal(purchase.productAmountMyr, 325);
    assert.equal(purchase.paymentFeeMyr, 5);

    const storedPurchase = sqlite.query(
      "SELECT amountMyr, paymentFeeMyr FROM acctPersonalPurchase WHERE purchaseId = ?",
    ).get(purchase.purchaseId) as { amountMyr: number; paymentFeeMyr: number };
    assert.equal(storedPurchase.amountMyr, 330);
    assert.equal(storedPurchase.paymentFeeMyr, 5);

    const cogsOrder = sqlite.query(
      `SELECT cogsAmountMyrCents FROM "order" WHERE id = ?`,
    ).get(orderRow.id) as { cogsAmountMyrCents: number };
    assert.equal(cogsOrder.cogsAmountMyrCents, 32500);

    const journalAmounts = sqlite.query(
      `SELECT a.accountId, SUM(l.debitMyr) AS debitMyr, SUM(l.creditMyr) AS creditMyr
       FROM acctJournalLine l INNER JOIN acctAccount a ON a.accountId = l.accountId
       INNER JOIN acctJournalEntry e ON e.entryId = l.entryId
       WHERE e.sourceType = 'PERSONAL_TAOBAO_PURCHASE' GROUP BY a.accountId`,
    ).all() as Array<{ accountId: string; debitMyr: number; creditMyr: number }>;
    assert.equal(Number(journalAmounts.find((row) => row.accountId === "SYS-COGS")?.debitMyr), 325);
    assert.equal(Number(journalAmounts.find((row) => row.accountId === "SYS-PAYMENT-FEE")?.debitMyr), 5);
    assert.equal(Number(journalAmounts.find((row) => row.accountId === "SYS-OWNER-CURRENT")?.creditMyr), 330);

    const yearMonth = new Date(now).toISOString().slice(0, 7);
    const pnlBeforeReimbursement = await computeMonthlyPnL(database, yearMonth);
    assert.equal(pnlBeforeReimbursement.cogsMyr, 325);
    assert.equal(pnlBeforeReimbursement.cogsPersonalAdvanceMyr, 325);
    assert.equal(pnlBeforeReimbursement.glExpensesMyr, 5);
    assert.equal(pnlBeforeReimbursement.excluded.ownerAdvanceMyr, 330);

    const bankNow = Date.now();
    sqlite.query(
      `INSERT INTO acctAccount (
        accountId, accountType, accountName, currency, openingBalanceMyr,
        isSystem, isActive, createdAt, updatedAt
      ) VALUES (?, 'BANK', ?, 'MYR', 1000, 0, 1, ?, ?)`,
    ).run("BANK-TEST-MAYBANK", "Test Maybank", bankNow, bankNow);

    const reimbursementInput = {
      purchaseId: purchase.purchaseId,
      bankAccountId: "BANK-TEST-MAYBANK",
      amountMyr: 100,
      reimbursementDate: new Date(now + 1000),
      reference: "MBB-REIMBURSE-001",
    };
    const first = await reimburseOrderPersonalPurchase(database, reimbursementInput);
    assert.equal(first.reimbursedMyr, 100);
    assert.equal(first.outstandingMyr, 230);
    assert.equal(first.alreadyRecorded, false);

    const retry = await reimburseOrderPersonalPurchase(database, {
      ...reimbursementInput,
      reimbursementDate: new Date(now + 5000),
    });
    assert.equal(retry.alreadyRecorded, true);
    assert.equal(retry.reimbursedMyr, 100);
    assert.equal(retry.outstandingMyr, 230);

    const pnlAfterPartialReimbursement = await computeMonthlyPnL(database, yearMonth);
    assert.equal(pnlAfterPartialReimbursement.cogsMyr, 325);
    assert.equal(pnlAfterPartialReimbursement.glExpensesMyr, 5);
    assert.equal(pnlAfterPartialReimbursement.excluded.ownerAdvanceMyr, 230);

    await assert.rejects(
      () => reimburseOrderPersonalPurchase(database, { ...reimbursementInput, amountMyr: 110 }),
      /PERSONAL_PURCHASE_REIMBURSEMENT_REFERENCE_REUSED/,
    );

    const finalPayment = await reimburseOrderPersonalPurchase(database, {
      ...reimbursementInput,
      amountMyr: 230,
      reimbursementDate: new Date(now + 2000),
      reference: "MBB-REIMBURSE-002",
    });
    assert.equal(finalPayment.reimbursedMyr, 330);
    assert.equal(finalPayment.outstandingMyr, 0);
    assert.equal(finalPayment.alreadyRecorded, false);

    const pnlAfterFullReimbursement = await computeMonthlyPnL(database, yearMonth);
    assert.equal(pnlAfterFullReimbursement.cogsMyr, 325);
    assert.equal(pnlAfterFullReimbursement.glExpensesMyr, 5);
    assert.equal(pnlAfterFullReimbursement.excluded.ownerAdvanceMyr, 0);

    const journalCount = sqlite.query(
      "SELECT COUNT(*) AS total FROM acctJournalEntry WHERE sourceType = 'PERSONAL_PURCHASE_REIMBURSEMENT'",
    ).get() as { total: number };
    assert.equal(journalCount.total, 2);
  } finally {
    close();
  }
});


test("bank transfer retries use the source account and reference, and reject changed amounts", async () => {
  const { database, sqlite, close } = createTestDatabase({ fullAccountingSchema: true });
  try {
    const now = Date.now();
    for (const [accountId, accountName] of [
      ["BANK-TRANSFER-SOURCE", "Source bank"],
      ["BANK-TRANSFER-DESTINATION", "Destination bank"],
    ]) {
      sqlite.query(
        `INSERT INTO acctAccount (
          accountId, accountType, accountName, currency, openingBalanceMyr,
          isSystem, isActive, createdAt, updatedAt
        ) VALUES (?, 'BANK', ?, 'MYR', 0, 0, 1, ?, ?)`,
      ).run(accountId, accountName, now, now);
    }

    const input = {
      fromBankAccountId: "BANK-TRANSFER-SOURCE",
      toBankAccountId: "BANK-TRANSFER-DESTINATION",
      amountMyr: 250,
      transferDate: new Date(now),
      reference: "MBB-TRANSFER-001",
    };
    const first = await createBankTransfer(database, input);
    assert.equal(first.alreadyRecorded, false);
    const retry = await createBankTransfer(database, input);
    assert.equal(retry.alreadyRecorded, true);
    assert.equal(retry.journalEntryId, first.journalEntryId);

    await assert.rejects(
      () => createBankTransfer(database, { ...input, amountMyr: 300 }),
      /BANK_TRANSFER_REFERENCE_REUSED/,
    );

    const count = sqlite.query(
      "SELECT COUNT(*) AS total FROM acctJournalEntry WHERE sourceType = 'BANK_TRANSFER'",
    ).get() as { total: number };
    assert.equal(count.total, 1);
    const lines = sqlite.query(
      "SELECT COUNT(*) AS total FROM acctJournalLine WHERE entryId = ?",
    ).get(first.journalEntryId) as { total: number };
    assert.equal(lines.total, 2);
  } finally {
    close();
  }
});


test("Owner Clearing funded Taobao purchases consume business-held funds without creating an owner advance", async () => {
  const { database, sqlite, close } = createTestDatabase({ fullAccountingSchema: true });
  try {
    const now = Date.now();
    sqlite.query(
      `INSERT INTO acctAccount (
        accountId, accountType, accountName, currency, openingBalanceMyr,
        isSystem, isActive, createdAt, updatedAt
      ) VALUES (?, 'BANK', ?, 'MYR', 500, 0, 1, ?, ?)`,
    ).run("BANK-OWNER-CLEARING-TEST", "Owner Clearing source bank", now, now);

    await createOwnerClearingTransfer(database, {
      bankAccountId: "BANK-OWNER-CLEARING-TEST",
      amountMyr: 120,
      transferDate: new Date(now),
      bankReference: "MBB-OWNER-CLEARING-TEST-001",
    });

    const insertPaidOrder = (orderNo: string, invoiceNo: string) => {
      sqlite.query(
        `INSERT INTO "order" (
          "orderNo", "invoiceNo", "productNameSnapshot", "unitPrice", "quantity",
          "amount", "paymentProvider", "deliveryTypeSnapshot", "status",
          "paymentStatus", "paidAt", "createdAt", "updatedAt"
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        orderNo, invoiceNo, "Taobao digital product", 10000, 1,
        10000, "ADMIN_MANUAL", "MANUAL", "PAID", "PAID", now, now, now,
      );
      return sqlite.query(
        `SELECT id FROM "order" WHERE "orderNo" = ?`,
      ).get(orderNo) as { id: number };
    };

    const successfulOrder = insertPaidOrder("ORD-OWNER-CLEARING-OK", "INV-OWNER-CLEARING-OK");
    const purchase = await createOrderPersonalPurchase(database, {
      sourceOrderPk: successfulOrder.id,
      supplierName: "Taobao",
      supplierOrderRef: "TB-OWNER-CLEARING-001",
      purchaseDate: new Date(now + 1000),
      currency: "CNY",
      originalAmount: 150,
      amountMyr: 105,
      paymentFeeMyr: 5,
      paidBy: "OWNER_CLEARING",
      isTaxDeductible: true,
    });

    assert.equal(purchase.paidBy, "OWNER_CLEARING");
    assert.equal(purchase.productAmountMyr, 100);
    const journalAmounts = sqlite.query(
      `SELECT l.accountId, SUM(l.debitMyr) AS debitMyr, SUM(l.creditMyr) AS creditMyr
       FROM acctJournalLine l
       INNER JOIN acctJournalEntry e ON e.entryId = l.entryId
       WHERE e.sourceType = 'PERSONAL_TAOBAO_PURCHASE'
       GROUP BY l.accountId`,
    ).all() as Array<{ accountId: string; debitMyr: number; creditMyr: number }>;
    assert.equal(Number(journalAmounts.find(row => row.accountId === "SYS-COGS")?.debitMyr), 100);
    assert.equal(Number(journalAmounts.find(row => row.accountId === "SYS-PAYMENT-FEE")?.debitMyr), 5);
    assert.equal(Number(journalAmounts.find(row => row.accountId === "SYS-OWNER-CLEARING")?.creditMyr), 105);
    assert.equal(journalAmounts.some(row => row.accountId === "SYS-OWNER-CURRENT"), false);

    const orderCogs = sqlite.query(
      `SELECT cogsAmountMyrCents FROM "order" WHERE id = ?`,
    ).get(successfulOrder.id) as { cogsAmountMyrCents: number };
    assert.equal(orderCogs.cogsAmountMyrCents, 10000);

    const accounts = await listAccountingAccounts(database);
    assert.equal(Number(accounts.find(account => account.accountId === "SYS-OWNER-CLEARING")?.balanceMyr), 15);

    const yearMonth = new Date(now).toISOString().slice(0, 7);
    const pnl = await computeMonthlyPnL(database, yearMonth);
    assert.equal(pnl.cogsMyr, 100);
    assert.equal(pnl.cogsPersonalAdvanceMyr, 0);
    assert.equal(pnl.glExpensesMyr, 5);
    assert.equal(pnl.excluded.ownerAdvanceMyr, 0);

    await assert.rejects(
      () => reimburseOrderPersonalPurchase(database, {
        purchaseId: purchase.purchaseId,
        bankAccountId: "BANK-OWNER-CLEARING-TEST",
        amountMyr: 105,
        reimbursementDate: new Date(now + 2000),
        reference: "MBB-INVALID-CLEARING-REIMBURSEMENT",
      }),
      /PERSONAL_PURCHASE_NOT_FOUND/,
    );

    const insufficientOrder = insertPaidOrder("ORD-OWNER-CLEARING-LOW", "INV-OWNER-CLEARING-LOW");
    await assert.rejects(
      () => createOrderPersonalPurchase(database, {
        sourceOrderPk: insufficientOrder.id,
        supplierName: "Taobao",
        supplierOrderRef: "TB-OWNER-CLEARING-002",
        purchaseDate: new Date(now + 3000),
        currency: "CNY",
        originalAmount: 30,
        amountMyr: 20,
        paidBy: "OWNER_CLEARING",
        isTaxDeductible: true,
      }),
      /PERSONAL_PURCHASE_OWNER_CLEARING_INSUFFICIENT/,
    );

    const failedOrderCogs = sqlite.query(
      `SELECT cogsAmountMyrCents FROM "order" WHERE id = ?`,
    ).get(insufficientOrder.id) as { cogsAmountMyrCents: number };
    assert.equal(Number(failedOrderCogs.cogsAmountMyrCents ?? 0), 0);
    const failedPurchaseCount = sqlite.query(
      "SELECT COUNT(*) AS total FROM acctPersonalPurchase WHERE supplierOrderRef = ?",
    ).get("TB-OWNER-CLEARING-002") as { total: number };
    assert.equal(failedPurchaseCount.total, 0);
    const purchaseJournalCount = sqlite.query(
      "SELECT COUNT(*) AS total FROM acctJournalEntry WHERE sourceType = 'PERSONAL_TAOBAO_PURCHASE'",
    ).get() as { total: number };
    assert.equal(purchaseJournalCount.total, 1);
  } finally {
    close();
  }
});
