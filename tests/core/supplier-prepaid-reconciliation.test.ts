import assert from "node:assert/strict";

// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { test } from "bun:test";
import {
  createAccountingAccount,
  createOwnerClearingTransfer,
  ensureSystemAccount,
  listAccountingAccounts,
} from "../../server/accounting/accounts.ts";
import {
  buildSupplierWalletStatement,
  recordPrepaymentTopup,
  recordPrepaymentTopupFromOwnerClearing,
  recordSupplierWalletManualDeduction,
  recordSupplierWalletRefund,
} from "../../server/accounting/supplier-wallet.ts";
import { createTestDatabase } from "../helpers/sqlite-d1";

test("legacy supplier GL movements reconcile to Supplier Prepaid and the selected company bank without double counting journal-linked top-ups", async () => {
  const { database, close } = createTestDatabase({ fullAccountingSchema: true });
  try {
    const bank = await createAccountingAccount(database, {
      accountType: "BANK",
      accountName: "Business Maybank",
      openingBalanceMyr: 1000,
      openingBalanceDate: new Date("2026-11-01T00:00:00.000Z"),
    });
    await ensureSystemAccount(database, "SYS-SUPPLIER-PREPAID");

    const companyTopup = {
      entryDate: new Date("2026-11-10T00:00:00.000Z"),
      amountMyr: 500,
      invoiceRef: "MOO-COMPANY-500",
      supplierKey: "moogold",
      fundedBy: "company" as const,
      bankAccountId: bank.accountId,
      processingFeeMyr: 1.5,
    };
    const first = await recordPrepaymentTopup(database, companyTopup);
    assert.equal(first.alreadyRecorded, false);
    const retry = await recordPrepaymentTopup(database, companyTopup);
    assert.equal(retry.alreadyRecorded, true);

    await assert.rejects(
      () => recordPrepaymentTopup(database, { ...companyTopup, amountMyr: 501 }),
      /SUPPLIER_PREPAYMENT_TOPUP_REF_CONFLICT/,
    );

    await recordPrepaymentTopup(database, {
      entryDate: new Date("2026-11-11T00:00:00.000Z"),
      amountMyr: 100,
      invoiceRef: "MOO-OWNER-100",
      supplierKey: "moogold",
      fundedBy: "owner",
      processingFeeMyr: 2,
    });

    await recordSupplierWalletRefund(database, {
      entryDate: new Date("2026-11-12T00:00:00.000Z"),
      amountMyr: 42.75,
      supplierKey: "moogold",
      refundRef: "MOO-CREDIT-42",
    });

    await recordSupplierWalletManualDeduction(database, {
      entryDate: new Date("2026-11-13T00:00:00.000Z"),
      amountMyr: 8.28,
      supplierKey: "moogold",
      supplierOrderRef: "MOO-MANUAL-ORDER-42",
      orderId: 42,
    });

    const ownerClearing = await createOwnerClearingTransfer(database, {
      bankAccountId: bank.accountId,
      amountMyr: 100,
      transferDate: new Date("2026-11-14T00:00:00.000Z"),
      bankReference: "MBB-CLEARING-100",
    });
    assert.equal(ownerClearing.alreadyRecorded, false);

    const clearingTopup = await recordPrepaymentTopupFromOwnerClearing(database, {
      entryDate: new Date("2026-11-15T00:00:00.000Z"),
      amountMyr: 60,
      invoiceRef: "MOO-CLEARING-60",
      supplierKey: "moogold",
    });
    assert.equal(clearingTopup.alreadyRecorded, false);

    const items = await listAccountingAccounts(database);
    const balance = (accountId: string) => Number(items.find((item) => item.accountId === accountId)?.balanceMyr ?? 0);
    assert.equal(balance(bank.accountId), 398.5);
    assert.equal(balance("SYS-SUPPLIER-PREPAID"), 694.47);
    assert.equal(balance("SYS-OWNER-CURRENT"), 1102);
    assert.equal(balance("SYS-OWNER-CLEARING"), 40);

    const statement = await buildSupplierWalletStatement(database, "2026-11", "moogold");
    assert.equal(statement.closingBalanceMyr, 694.47);
    assert.equal(statement.closingBalanceMyr, balance("SYS-SUPPLIER-PREPAID"));
  } finally {
    close();
  }
});
