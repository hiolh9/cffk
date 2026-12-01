import assert from "node:assert/strict";

// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { test } from "bun:test";
import { confirmUncertainSupplierOrderManualFulfilment } from "../../server/supplier/manual-fulfilment.ts";
import { createTestDatabase } from "../helpers/sqlite-d1";

function createAccountingTables(sqlite: ReturnType<typeof createTestDatabase>["sqlite"]) {
  sqlite.run("CREATE TABLE acctGeneralLedger (entryId TEXT PRIMARY KEY NOT NULL, entryDate INTEGER NOT NULL, type TEXT NOT NULL, description TEXT NOT NULL, bankAccountId TEXT, journalEntryId TEXT, amountMyr REAL NOT NULL, isTaxDeductible INTEGER NOT NULL DEFAULT 0, createdAt INTEGER NOT NULL, createdBy TEXT, updatedAt INTEGER NOT NULL)");
  sqlite.run("CREATE TABLE acctSale (orderId TEXT PRIMARY KEY NOT NULL, cogsMyr REAL NOT NULL DEFAULT 0, updatedAt INTEGER NOT NULL)");
}

function addCurrentOrderColumns(sqlite: ReturnType<typeof createTestDatabase>["sqlite"]) {
  // The shared lightweight test DB only runs legacy migrations 0000–0004.
  // Add order fields introduced by later production migrations for this focused test.
  sqlite.run("ALTER TABLE `order` ADD COLUMN fulfillmentModeSnapshot TEXT NOT NULL DEFAULT 'AUTO'");
  sqlite.run("ALTER TABLE `order` ADD COLUMN manualFulfillmentReference TEXT");
  sqlite.run("ALTER TABLE `order` ADD COLUMN manualFulfillmentNote TEXT");
  sqlite.run("ALTER TABLE `order` ADD COLUMN cogsSource TEXT");
  sqlite.run("ALTER TABLE `order` ADD COLUMN cogsAmountMyrCents INTEGER NOT NULL DEFAULT 0");
  sqlite.run("ALTER TABLE `order` ADD COLUMN cogsOriginalCurrency TEXT");
  sqlite.run("ALTER TABLE `order` ADD COLUMN cogsOriginalAmountMinor TEXT");
  sqlite.run("ALTER TABLE `order` ADD COLUMN exchangeRateUsed TEXT");
  sqlite.run("ALTER TABLE `order` ADD COLUMN fxDifferenceCents INTEGER NOT NULL DEFAULT 0");
}

function createSupplierOrderFixture(sqlite: ReturnType<typeof createTestDatabase>["sqlite"]) {
  const now = Date.now();
  sqlite.query("INSERT INTO product_v2 (id, categoryId, name, slug, status, sort, createdAt, updatedAt) VALUES (1, NULL, 'Douyin diamonds', 'douyin-diamonds', 'ACTIVE', 0, ?, ?)").run(now, now);
  sqlite.query("INSERT INTO productSku (id, productId, name, price, status, fulfillmentSource, deliveryType, physicalStock, minBuy, maxBuy, sort, createdAt, updatedAt) VALUES (1, 1, '60 diamonds', 500, 'ACTIVE', 'SUPPLIER', 'SUPPLIER', NULL, 1, 100, 0, ?, ?)").run(now, now);
  sqlite.query("INSERT INTO `order` (id, orderNo, productId, productSkuId, productNameSnapshot, productSkuNameSnapshot, unitPrice, quantity, amount, contactType, paymentProvider, fulfillmentModeSnapshot, fulfillmentSourceSnapshot, deliveryTypeSnapshot, status, paymentStatus, deliveryStatus, paidAt, createdAt, updatedAt) VALUES (1, 'ORDER-MANUAL-UNCERTAIN', 1, 1, 'Douyin diamonds', '60 diamonds', 500, 1, 500, 'EMAIL', 'TEST', 'AUTO', 'SUPPLIER', 'SUPPLIER', 'PAID', 'PAID', 'NOT_DELIVERED', ?, ?, ?)").run(now, now, now);
  sqlite.query("INSERT INTO supplierBinding (id, productSkuId, provider, normalizedApiOrigin, protocolVersion, upstreamProductId, upstreamSkuId, upstreamProductName, upstreamSkuName, referenceCostMinor, maxCostMinor, remoteStatus, createdAt, updatedAt) VALUES (1, 1, 'moogold', 'https://moogold.com', 'moogold_v1', 'p-1', 'sku-1', 'Douyin diamonds', '60 diamonds', '800', '1200', 'active', ?, ?)").run(now, now);
  sqlite.query("INSERT INTO supplierAccount (id, provider, baseUrl, normalizedApiOrigin, protocolVersion, name, currency, credentialsJson, createdAt, updatedAt) VALUES ('account-1', 'moogold', 'https://moogold.com', 'https://moogold.com', 'moogold_v1', 'MooGold', 'MYR', '{}', ?, ?)").run(now, now);
  sqlite.query("INSERT INTO supplierOrder (id, orderId, productSkuId, supplierBindingId, selectedAccountId, providerRequestNo, upstreamOrderId, quantity, totalCostMinor, currency, bindingSnapshotJson, state, attemptCount, submittedAt, nextRetryAt, lastErrorCode, createdAt, updatedAt) VALUES (1, 1, 1, 1, 'account-1', 'request-1', NULL, 1, '800', 'MYR', '{\"provider\":\"moogold\",\"upstreamSkuId\":\"sku-1\"}', 'uncertain', 1, ?, ?, 'supplier_submission_uncertain_no_order_id', ?, ?)").run(now, now + 30 * 60_000, now, now);
  sqlite.query("INSERT INTO acctSale (orderId, cogsMyr, updatedAt) VALUES ('ORDER-MANUAL-UNCERTAIN', 0, ?)").run(now);
}

test("manual supplier confirmation closes uncertain task without submitting another API order", async () => {
  const { database, sqlite, close } = createTestDatabase();
  try {
    createAccountingTables(sqlite);
    addCurrentOrderColumns(sqlite);
    createSupplierOrderFixture(sqlite);

    const input = {
      supplierOrderId: 1,
      supplierOrderReference: "MOO-MANUAL-RECEIPT-001",
      actualSupplierDebitMyr: 8.28,
      supplierPurchaseDate: new Date("2026-12-01T00:00:00.000Z"),
      deliveryContent: "已通过 MooGold 供应商后台人工充值完成。",
      note: "Operator verified top-up in portal",
      createdBy: "admin-1",
    };

    const result = await confirmUncertainSupplierOrderManualFulfilment(database, input);
    assert.equal(result.state, "supplied");
    assert.equal(result.alreadyCompleted, false);
    assert.equal(result.createdDelivery, true);
    assert.equal(result.actualSupplierDebitMyr, 8.28);

    const [task] = sqlite.query("SELECT state, upstreamOrderId, nextRetryAt, lastErrorCode, deliveryRecordId FROM supplierOrder WHERE id = 1").get() as {
      state: string;
      upstreamOrderId: string | null;
      nextRetryAt: number | null;
      lastErrorCode: string;
      deliveryRecordId: number | null;
    };
    assert.equal(task.state, "supplied");
    assert.equal(task.upstreamOrderId, null);
    assert.equal(task.nextRetryAt, null);
    assert.equal(task.lastErrorCode, "manual_supplier_fulfilled_no_api_order_id");
    assert.ok(task.deliveryRecordId);

    const [localOrder] = sqlite.query("SELECT fulfillmentModeSnapshot, status, deliveryStatus, cogsSource, cogsAmountMyrCents, manualFulfillmentReference FROM `order` WHERE id = 1").get() as {
      fulfillmentModeSnapshot: string;
      status: string;
      deliveryStatus: string;
      cogsSource: string;
      cogsAmountMyrCents: number;
      manualFulfillmentReference: string;
    };
    assert.deepEqual(localOrder, {
      fulfillmentModeSnapshot: "MANUAL",
      status: "DELIVERED",
      deliveryStatus: "DELIVERED",
      cogsSource: "LOCAL_PREPAID",
      cogsAmountMyrCents: 828,
      manualFulfillmentReference: "MOO-MANUAL-RECEIPT-001",
    });

    const deliveries = sqlite.query("SELECT id, deliveryType, status, contentSnapshot FROM orderDelivery WHERE orderId = 1").all() as Array<{
      id: number;
      deliveryType: string;
      status: string;
      contentSnapshot: string;
    }>;
    assert.equal(deliveries.length, 1);
    assert.equal(deliveries[0]?.deliveryType, "MANUAL");
    assert.equal(deliveries[0]?.status, "SUCCESS");
    assert.equal(deliveries[0]?.contentSnapshot, input.deliveryContent);

    const debits = sqlite.query("SELECT type, amountMyr, description FROM acctGeneralLedger").all() as Array<{
      type: string;
      amountMyr: number;
      description: string;
    }>;
    assert.equal(debits.length, 1);
    assert.equal(debits[0]?.type, "Prepayment_Consumption");
    assert.equal(debits[0]?.amountMyr, -8.28);
    assert.ok(debits[0]?.description.includes("[supplier:moogold]"));

    const retry = await confirmUncertainSupplierOrderManualFulfilment(database, input);
    assert.equal(retry.alreadyCompleted, true);
    assert.equal(sqlite.query("SELECT COUNT(*) AS total FROM orderDelivery WHERE orderId = 1").get()?.total, 1);
    assert.equal(sqlite.query("SELECT COUNT(*) AS total FROM acctGeneralLedger").get()?.total, 1);
  } finally {
    close();
  }
});
