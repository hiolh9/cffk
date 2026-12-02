import assert from "node:assert/strict";

// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { test } from "bun:test";
import {
  createAccountingAccount,
  createOwnerClearingTransfer,
  ensureSystemAccount,
  listAccountingAccounts,
} from "../../server/accounting/accounts.ts";
import { applySupplierCostToOrder } from "../../server/order/cogs.ts";
import { recordAcctSaleFromPaidOrder } from "../../server/accounting/settlement.ts";
import {
  buildSupplierWalletStatement,
  recordPrepaymentTopup,
  recordPrepaymentTopupFromOwnerClearing,
  recordSupplierWalletManualDeduction,
  recordSupplierWalletRefund,
} from "../../server/accounting/supplier-wallet.ts";
import { createTestDatabase } from "../helpers/sqlite-d1";

test("legacy supplier GL movements reconcile to Supplier Prepaid and the selected company bank without double counting journal-linked top-ups", async () => {
  const { database, sqlite, close } = createTestDatabase({ fullAccountingSchema: true });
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

    // One API order reduces supplier prepaid by the applied local wallet COGS.
    // A MANUAL-mode order is deliberately excluded from API wallet deductions.
    const now = Date.now();
    sqlite.query(
      `INSERT INTO "product_v2" (name, slug, createdAt, updatedAt)
       VALUES (?, ?, ?, ?)`,
    ).run("Supplier test product", "supplier-wallet-test", now, now);
    const product = sqlite.query(
      `SELECT id FROM "product_v2" WHERE slug = ?`,
    ).get("supplier-wallet-test") as { id: number };
    sqlite.query(
      `INSERT INTO "productSku" (productId, name, price, fulfillmentSource, deliveryType, createdAt, updatedAt)
       VALUES (?, ?, ?, 'SUPPLIER', 'SUPPLIER', ?, ?)`,
    ).run(product.id, "Supplier test SKU", 1000, now, now);
    const sku = sqlite.query(
      `SELECT id FROM "productSku" WHERE productId = ?`,
    ).get(product.id) as { id: number };
    sqlite.query(
      `INSERT INTO supplierBinding (
        productSkuId, provider, normalizedApiOrigin, protocolVersion,
        upstreamProductId, upstreamSkuId, upstreamProductName, upstreamSkuName,
        referenceCostMinor, maxCostMinor, enabled, createdAt, updatedAt
      ) VALUES (?, 'moogold', 'https://api.moogold.com', 'v1', 'P1', 'S1',
        'Supplier test product', 'Supplier test SKU', '2500', '3000', 1, ?, ?)`,
    ).run(sku.id, now, now);
    const binding = sqlite.query(
      "SELECT id FROM supplierBinding WHERE productSkuId = ?",
    ).get(sku.id) as { id: number };
    const apiOrderAt = new Date("2026-11-16T00:00:00.000Z").getTime();
    sqlite.query(
      `INSERT INTO "order" (
        orderNo, productNameSnapshot, unitPrice, quantity, amount, paymentProvider,
        fulfillmentModeSnapshot, fulfillmentSourceSnapshot, deliveryTypeSnapshot,
        status, paymentStatus, paidAt, cogsSource, cogsAmountMyrCents, createdAt, updatedAt
      ) VALUES (?, ?, 2500, 1, 2500, 'PAYMEGATE', 'AUTO', 'SUPPLIER', 'SUPPLIER',
        'DELIVERED', 'PAID', ?, 'LOCAL_PREPAID', 0, ?, ?)`,
    ).run("ORD-API-COGS-01", "Supplier API order", apiOrderAt, now, now);
    const apiOrder = sqlite.query(
      `SELECT id FROM "order" WHERE orderNo = ?`,
    ).get("ORD-API-COGS-01") as { id: number };
    sqlite.query(
      `INSERT INTO supplierOrder (
        orderId, productSkuId, supplierBindingId, quantity, quotedUnitCostMinor,
        totalCostMinor, currency, bindingSnapshotJson, state, createdAt, updatedAt
      ) VALUES (?, ?, ?, 1, '2500', '2500', 'MYR', '{}', 'supplied', ?, ?)`,
    ).run(apiOrder.id, sku.id, binding.id, now, now);

    // Simulate the normal timing: the customer payment creates acctSale first,
    // then the supplier API returns the actual cost after fulfillment.
    await recordAcctSaleFromPaidOrder(database, apiOrder.id);
    await applySupplierCostToOrder(database, {
      orderId: apiOrder.id,
      totalCostMinor: "2500",
      currency: "MYR",
      currencyDecimals: 2,
      provider: "moogold",
    });
    const recordedSale = sqlite.query(
      "SELECT cogsMyr FROM acctSale WHERE orderId = ?",
    ).get("ORD-API-COGS-01") as { cogsMyr: number };
    assert.equal(Number(recordedSale.cogsMyr), 25);

    const manualOrderAt = new Date("2026-11-17T00:00:00.000Z").getTime();
    sqlite.query(
      `INSERT INTO "order" (
        orderNo, productNameSnapshot, unitPrice, quantity, amount, paymentProvider,
        fulfillmentModeSnapshot, fulfillmentSourceSnapshot, deliveryTypeSnapshot,
        status, paymentStatus, paidAt, cogsSource, cogsAmountMyrCents, createdAt, updatedAt
      ) VALUES (?, ?, 1000, 1, 1000, 'ADMIN_MANUAL', 'MANUAL', 'SUPPLIER', 'SUPPLIER',
        'DELIVERED', 'PAID', ?, 'LOCAL_PREPAID', 1000, ?, ?)`,
    ).run("ORD-MANUAL-COGS-01", "Manual supplier order", manualOrderAt, now, now);
    const manualOrder = sqlite.query(
      `SELECT id FROM "order" WHERE orderNo = ?`,
    ).get("ORD-MANUAL-COGS-01") as { id: number };
    sqlite.query(
      `INSERT INTO supplierOrder (
        orderId, productSkuId, supplierBindingId, quantity, quotedUnitCostMinor,
        totalCostMinor, currency, bindingSnapshotJson, state, createdAt, updatedAt
      ) VALUES (?, ?, ?, 1, '1000', '1000', 'MYR', '{}', 'supplied', ?, ?)`,
    ).run(manualOrder.id, sku.id, binding.id, now, now);

    const items = await listAccountingAccounts(database);
    const balance = (accountId: string) => Number(items.find((item) => item.accountId === accountId)?.balanceMyr ?? 0);
    assert.equal(balance(bank.accountId), 398.5);
    assert.equal(balance("SYS-SUPPLIER-PREPAID"), 669.47);
    assert.equal(balance("SYS-OWNER-CURRENT"), 1102);
    assert.equal(balance("SYS-OWNER-CLEARING"), 40);

    const statement = await buildSupplierWalletStatement(database, "2026-11", "moogold");
    assert.equal(statement.closingBalanceMyr, 669.47);
    assert.equal(statement.apiDeductionsMyr, 25);
    assert.equal(statement.closingBalanceMyr, balance("SYS-SUPPLIER-PREPAID"));
  } finally {
    close();
  }
});
