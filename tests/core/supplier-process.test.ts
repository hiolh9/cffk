// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";
import { createDrizzleDb } from "../../database/drizzle";
import { eq } from "drizzle-orm";
import { order, orderDelivery, orderEvent, supplierOrder } from "../../database/drizzle/schema";
import { completeSupplierOrderFromCallback, processSupplierOrder } from "../../server/supplier/process";
import { createSupplierOrder } from "../../server/supplier/purchase";
import { refundAdminOrder } from "../../server/order/refund";
import { createTestDatabase } from "../helpers/sqlite-d1";

describe("supplier fulfillment", () => {
  test("queues a paid supplier order even when no supplier account is currently enabled", async () => {
    const { database, sqlite, close } = createTestDatabase({ fullAccountingSchema: true });
    try {
      const now = Date.now();
      sqlite.query("INSERT INTO product_v2 (id, categoryId, name, slug, status, sort, createdAt, updatedAt) VALUES (1, NULL, 'Supplier product', 'supplier-product', 'ACTIVE', 0, ?, ?)").run(now, now);
      sqlite.query("INSERT INTO productSku (id, productId, name, price, status, fulfillmentSource, deliveryType, physicalStock, minBuy, maxBuy, sort, createdAt, updatedAt) VALUES (1, 1, 'SKU', 100, 'ACTIVE', 'SUPPLIER', 'SUPPLIER', NULL, 1, 10, 0, ?, ?)").run(now, now);
      sqlite.query("INSERT INTO `order` (id, orderNo, productId, productSkuId, productNameSnapshot, productSkuNameSnapshot, unitPrice, quantity, amount, contactType, paymentProvider, fulfillmentSourceSnapshot, deliveryTypeSnapshot, status, paymentStatus, deliveryStatus, createdAt, updatedAt) VALUES (1, 'ORDER-QUEUE-1', 1, 1, 'Supplier product', 'SKU', 100, 1, 100, 'EMAIL', 'ALIPAY', 'SUPPLIER', 'SUPPLIER', 'PAID', 'PAID', 'NOT_DELIVERED', ?, ?)").run(now, now);
      sqlite.query("INSERT INTO supplierBinding (id, productSkuId, provider, normalizedApiOrigin, protocolVersion, upstreamProductId, upstreamSkuId, upstreamProductName, upstreamSkuName, referenceCostMinor, maxCostMinor, remoteStatus, createdAt, updatedAt) VALUES (1, 1, 'moogold', 'https://moogold.com', 'moogold_v1', 'product-1', 'sku-1', 'Supplier product', 'SKU', '100', '200', 'active', ?, ?)").run(now, now);

      const created = await createSupplierOrder(database, 1);
      expect(created).toMatchObject({ created: true, state: "pending" });
      const task = sqlite.query("SELECT orderId, supplierBindingId, state FROM supplierOrder WHERE orderId = 1").get();
      expect(task).toMatchObject({ orderId: 1, supplierBindingId: 1, state: "pending" });
    } finally {
      close();
    }
  });

  test("holds paid MooGold supplier orders until a settled reload is reconciled into Supplier Prepaid", async () => {
    const { database, sqlite, close } = createTestDatabase({ fullAccountingSchema: true });
    try {
      const now = Date.now();
      sqlite.query("INSERT INTO product_v2 (id, categoryId, name, slug, status, sort, createdAt, updatedAt) VALUES (1, NULL, 'Supplier product', 'supplier-product', 'ACTIVE', 0, ?, ?)").run(now, now);
      sqlite.query("INSERT INTO productSku (id, productId, name, price, status, fulfillmentSource, deliveryType, physicalStock, minBuy, maxBuy, sort, createdAt, updatedAt) VALUES (1, 1, 'SKU', 100, 'ACTIVE', 'SUPPLIER', 'SUPPLIER', NULL, 1, 10, 0, ?, ?)").run(now, now);
      sqlite.query('INSERT INTO "order" (id, orderNo, productId, productSkuId, productNameSnapshot, productSkuNameSnapshot, unitPrice, quantity, amount, currency, contactType, paymentProvider, fulfillmentSourceSnapshot, deliveryTypeSnapshot, status, paymentStatus, deliveryStatus, createdAt, updatedAt) VALUES (1, "ORDER-RELOAD-HOLD-1", 1, 1, "Supplier product", "SKU", 100, 1, 100, "MYR", "EMAIL", "TEST", "SUPPLIER", "SUPPLIER", "PAID", "PAID", "NOT_DELIVERED", ?, ?)').run(now, now);
      sqlite.query("INSERT INTO supplierAccount (id, provider, baseUrl, normalizedApiOrigin, protocolVersion, name, currency, credentialsJson, enabled, createdAt, updatedAt) VALUES ('moogold-account', 'moogold', 'https://moogold.com', 'https://moogold.com', 'moogold_v1', 'MooGold', 'MYR', '{}', 1, ?, ?)").run(now, now);
      sqlite.query("INSERT INTO supplierBinding (id, productSkuId, provider, normalizedApiOrigin, protocolVersion, upstreamProductId, upstreamSkuId, upstreamProductName, upstreamSkuName, referenceCostMinor, maxCostMinor, remoteStatus, createdAt, updatedAt) VALUES (1, 1, 'moogold', 'https://moogold.com', 'moogold_v1', 'product-1', 'sku-1', 'Supplier product', 'SKU', '100', '200', 'active', ?, ?)").run(now, now);
      const snapshot = JSON.stringify({
        provider: "moogold",
        normalizedApiOrigin: "https://moogold.com",
        protocolVersion: "moogold_v1",
        upstreamProductId: "product-1",
        upstreamSkuId: "sku-1",
        referenceCostMinor: "100",
        maxCostMinor: "200",
      });
      sqlite.query("INSERT INTO supplierOrder (id, orderId, productSkuId, supplierBindingId, selectedAccountId, quantity, totalCostMinor, currency, bindingSnapshotJson, state, createdAt, updatedAt) VALUES (1, 1, 1, 1, 'moogold-account', 1, '100', 'MYR', ?, 'pending', ?, ?)").run(snapshot, now, now);
      sqlite.query("INSERT INTO sideShiftSupplierReload (reloadId, supplierAccountId, moogoldOrderId, moogoldPaymentAddress, moogoldAmount, walletCurrency, status, createdAt, updatedAt) VALUES ('reload-reconcile-hold', 'moogold-account', 'mg-order-1', 'TMockAddress', '1.00', 'USDT', 'SETTLED_PENDING_CONFIRMATION', ?, ?)").run(now, now);

      const result = await processSupplierOrder(database, 1, {});
      const task = sqlite.query("SELECT state, providerRequestNo, upstreamOrderId, lastErrorCode FROM supplierOrder WHERE id = 1").get() as {
        state: string;
        providerRequestNo: string | null;
        upstreamOrderId: string | null;
        lastErrorCode: string | null;
      };

      expect(result).toEqual({ status: "pending", errorCode: "supplier_prepaid_reload_reconciliation_pending" });
      expect(task).toMatchObject({
        state: "pending",
        providerRequestNo: null,
        upstreamOrderId: null,
        lastErrorCode: "supplier_prepaid_reload_reconciliation_pending",
      });
    } finally {
      close();
    }
  });

  test("blocks refunds while an upstream supplier purchase is unresolved", async () => {
    const { database, sqlite, close } = createTestDatabase({ fullAccountingSchema: true });
    try {
      const now = Date.now();
      sqlite.query("INSERT INTO product_v2 (id, categoryId, name, slug, status, sort, createdAt, updatedAt) VALUES (1, NULL, 'Supplier product', 'supplier-product', 'ACTIVE', 0, ?, ?)").run(now, now);
      sqlite.query("INSERT INTO productSku (id, productId, name, price, status, fulfillmentSource, deliveryType, physicalStock, minBuy, maxBuy, sort, createdAt, updatedAt) VALUES (1, 1, 'SKU', 100, 'ACTIVE', 'SUPPLIER', 'SUPPLIER', NULL, 1, 10, 0, ?, ?)").run(now, now);
      sqlite.query("INSERT INTO `order` (id, orderNo, productId, productSkuId, productNameSnapshot, productSkuNameSnapshot, unitPrice, quantity, amount, currency, contactType, paymentProvider, fulfillmentSourceSnapshot, deliveryTypeSnapshot, status, paymentStatus, deliveryStatus, createdAt, updatedAt) VALUES (1, 'ORDER-REFUND-1', 1, 1, 'Supplier product', 'SKU', 100, 1, 100, 'MYR', 'EMAIL', 'TEST', 'SUPPLIER', 'SUPPLIER', 'PAID', 'PAID', 'NOT_DELIVERED', ?, ?)").run(now, now);
      sqlite.query("INSERT INTO supplierBinding (id, productSkuId, provider, normalizedApiOrigin, protocolVersion, upstreamProductId, upstreamSkuId, upstreamProductName, upstreamSkuName, referenceCostMinor, maxCostMinor, remoteStatus, createdAt, updatedAt) VALUES (1, 1, 'moogold', 'https://moogold.com', 'moogold_v1', 'product-1', 'sku-1', 'Supplier product', 'SKU', '100', '200', 'active', ?, ?)").run(now, now);
      sqlite.query("INSERT INTO supplierOrder (id, orderId, productSkuId, supplierBindingId, quantity, totalCostMinor, currency, bindingSnapshotJson, state, createdAt, updatedAt) VALUES (1, 1, 1, 1, 1, '100', 'MYR', '{\"upstreamSkuId\":\"sku-1\"}', 'processing', ?, ?)").run(now, now);

      await expect(refundAdminOrder(database, { orderId: 1, refundAmountMajor: 1, adminUserId: "admin", skipAccounting: true }))
        .rejects.toMatchObject({ code: "SUPPLIER_ORDER_RECONCILIATION_REQUIRED" });

      const current = sqlite.query("SELECT paymentStatus, status FROM `order` WHERE id = 1").get() as {
        paymentStatus: string;
        status: string;
      };
      expect(current).toEqual({ paymentStatus: "PAID", status: "PAID" });
    } finally {
      close();
    }
  });

  test("full refund cancels a supplier task that has not been submitted", async () => {
    const { database, sqlite, close } = createTestDatabase({ fullAccountingSchema: true });
    try {
      const now = Date.now();
      sqlite.query("INSERT INTO product_v2 (id, categoryId, name, slug, status, sort, createdAt, updatedAt) VALUES (1, NULL, 'Supplier product', 'supplier-product', 'ACTIVE', 0, ?, ?)").run(now, now);
      sqlite.query("INSERT INTO productSku (id, productId, name, price, status, fulfillmentSource, deliveryType, physicalStock, minBuy, maxBuy, sort, createdAt, updatedAt) VALUES (1, 1, 'SKU', 100, 'ACTIVE', 'SUPPLIER', 'SUPPLIER', NULL, 1, 10, 0, ?, ?)").run(now, now);
      sqlite.query("INSERT INTO `order` (id, orderNo, productId, productSkuId, productNameSnapshot, productSkuNameSnapshot, unitPrice, quantity, amount, currency, contactType, paymentProvider, fulfillmentSourceSnapshot, deliveryTypeSnapshot, status, paymentStatus, deliveryStatus, createdAt, updatedAt) VALUES (1, 'ORDER-REFUND-2', 1, 1, 'Supplier product', 'SKU', 100, 1, 100, 'MYR', 'EMAIL', 'TEST', 'SUPPLIER', 'SUPPLIER', 'PAID', 'PAID', 'NOT_DELIVERED', ?, ?)").run(now, now);
      sqlite.query("INSERT INTO supplierBinding (id, productSkuId, provider, normalizedApiOrigin, protocolVersion, upstreamProductId, upstreamSkuId, upstreamProductName, upstreamSkuName, referenceCostMinor, maxCostMinor, remoteStatus, createdAt, updatedAt) VALUES (1, 1, 'moogold', 'https://moogold.com', 'moogold_v1', 'product-1', 'sku-1', 'Supplier product', 'SKU', '100', '200', 'active', ?, ?)").run(now, now);
      sqlite.query("INSERT INTO supplierOrder (id, orderId, productSkuId, supplierBindingId, quantity, totalCostMinor, currency, bindingSnapshotJson, state, createdAt, updatedAt) VALUES (1, 1, 1, 1, 1, '100', 'MYR', '{\"upstreamSkuId\":\"sku-1\"}', 'pending', ?, ?)").run(now, now);

      const result = await refundAdminOrder(database, { orderId: 1, refundAmountMajor: 1, adminUserId: "admin", skipAccounting: true });
      const task = sqlite.query("SELECT state FROM supplierOrder WHERE id = 1").get() as { state: string };
      const current = sqlite.query("SELECT paymentStatus, status FROM `order` WHERE id = 1").get() as {
        paymentStatus: string;
        status: string;
      };

      expect(result).toMatchObject({ paymentStatus: "REFUNDED", isFull: true });
      expect(task?.state).toBe("refunded");
      expect(current).toEqual({ paymentStatus: "REFUNDED", status: "CLOSED" });
    } finally {
      close();
    }
  });

  test("callback fulfillment is idempotent and stores the delivery record", async () => {
    const { database, sqlite, close } = createTestDatabase({ fullAccountingSchema: true });
    try {
      const now = Date.now();
      sqlite.query("INSERT INTO product_v2 (id, categoryId, name, slug, status, sort, createdAt, updatedAt) VALUES (1, NULL, 'Supplier product', 'supplier-product', 'ACTIVE', 0, ?, ?)").run(now, now);
      sqlite.query("INSERT INTO productSku (id, productId, name, price, status, fulfillmentSource, deliveryType, physicalStock, minBuy, maxBuy, sort, createdAt, updatedAt) VALUES (1, 1, 'SKU', 100, 'ACTIVE', 'SUPPLIER', 'SUPPLIER', NULL, 1, 10, 0, ?, ?)").run(now, now);
      sqlite.query("INSERT INTO `order` (id, orderNo, productId, productSkuId, productNameSnapshot, productSkuNameSnapshot, unitPrice, quantity, amount, contactType, paymentProvider, fulfillmentSourceSnapshot, deliveryTypeSnapshot, status, paymentStatus, deliveryStatus, createdAt, updatedAt) VALUES (1, 'ORDER-1', 1, 1, 'Supplier product', 'SKU', 100, 1, 100, 'EMAIL', 'TEST', 'SUPPLIER', 'SUPPLIER', 'PAID', 'PAID', 'NOT_DELIVERED', ?, ?)").run(now, now);
      sqlite.query("INSERT INTO supplierAccount (id, provider, baseUrl, normalizedApiOrigin, protocolVersion, name, currency, credentialsJson, createdAt, updatedAt) VALUES ('account-1', 'dujiao_next', 'https://supplier.example', 'https://supplier.example', '1.3.1-upstream-v1', 'Account', 'MYR', '{}', ?, ?)").run(now, now);
      sqlite.query("INSERT INTO supplierBinding (id, productSkuId, provider, normalizedApiOrigin, protocolVersion, upstreamProductId, upstreamSkuId, upstreamProductName, upstreamSkuName, referenceCostMinor, maxCostMinor, remoteStatus, createdAt, updatedAt) VALUES (1, 1, 'dujiao_next', 'https://supplier.example', '1.3.1-upstream-v1', 'product-1', 'sku-1', 'Supplier product', 'SKU', '10', '20', 'active', ?, ?)").run(now, now);
      sqlite.query("INSERT INTO supplierOrder (id, orderId, productSkuId, supplierBindingId, deliveryRecordId, selectedAccountId, providerRequestNo, upstreamOrderId, quantity, totalCostMinor, currency, bindingSnapshotJson, state, createdAt, updatedAt) VALUES (1, 1, 1, 1, NULL, 'account-1', 'request-1', NULL, 1, '1000', 'MYR', '{\"upstreamSkuId\":\"sku-1\"}', 'processing', ?, ?)").run(now, now);

      const first = await completeSupplierOrderFromCallback(database, 1, "upstream-1", ["CARD-1"]);
      const second = await completeSupplierOrderFromCallback(database, 1, "upstream-1", ["CARD-1"]);
      const db = createDrizzleDb(database);
      const [task] = await db.select({ state: supplierOrder.state, deliveryRecordId: supplierOrder.deliveryRecordId }).from(supplierOrder).where(eq(supplierOrder.id, 1));
      const deliveries = await db.select({ id: orderDelivery.id, content: orderDelivery.contentSnapshot }).from(orderDelivery);
      const [localOrder] = await db.select({ status: order.status, deliveryStatus: order.deliveryStatus, cogsAmountMyrCents: order.cogsAmountMyrCents }).from(order);
      const events = await db.select({ eventKey: orderEvent.eventKey, scene: orderEvent.scene, status: orderEvent.status }).from(orderEvent);

      expect(first).toEqual({ status: "supplied", duplicate: false });
      expect(second).toEqual({ status: "supplied", duplicate: true });
      expect(task?.state).toBe("supplied");
      expect(task?.deliveryRecordId).toBe(deliveries[0]?.id);
      expect(deliveries).toHaveLength(1);
      expect(deliveries[0]?.content).toBe(JSON.stringify(["CARD-1"]));
      expect(localOrder).toEqual({ status: "DELIVERED", deliveryStatus: "DELIVERED", cogsAmountMyrCents: 1000 });
      expect(events).toEqual([{ eventKey: "delivery-success:supplier:1", scene: "DELIVERY_SUCCESS", status: "PENDING" }]);
    } finally {
      close();
    }
  });

  test("callback rejects a supplier task attached to a local order", async () => {
    const { database, sqlite, close } = createTestDatabase({ fullAccountingSchema: true });
    try {
      const now = Date.now();
      sqlite.query("INSERT INTO product_v2 (id, categoryId, name, slug, status, sort, createdAt, updatedAt) VALUES (1, NULL, 'Local product', 'local-product', 'ACTIVE', 0, ?, ?)").run(now, now);
      sqlite.query("INSERT INTO productSku (id, productId, name, price, status, fulfillmentSource, deliveryType, physicalStock, minBuy, maxBuy, sort, createdAt, updatedAt) VALUES (1, 1, 'SKU', 100, 'ACTIVE', 'LOCAL', 'MANUAL', 1, 1, 10, 0, ?, ?)").run(now, now);
      sqlite.query("INSERT INTO `order` (id, orderNo, productId, productSkuId, productNameSnapshot, productSkuNameSnapshot, unitPrice, quantity, amount, contactType, paymentProvider, fulfillmentSourceSnapshot, deliveryTypeSnapshot, status, paymentStatus, deliveryStatus, createdAt, updatedAt) VALUES (1, 'ORDER-1', 1, 1, 'Local product', 'SKU', 100, 1, 100, 'EMAIL', 'TEST', 'LOCAL', 'MANUAL', 'PAID', 'PAID', 'NOT_DELIVERED', ?, ?)").run(now, now);
      sqlite.query("INSERT INTO supplierAccount (id, provider, baseUrl, normalizedApiOrigin, protocolVersion, name, credentialsJson, createdAt, updatedAt) VALUES ('account-1', 'dujiao_next', 'https://supplier.example', 'https://supplier.example', '1.3.1-upstream-v1', 'Account', '{}', ?, ?)").run(now, now);
      sqlite.query("INSERT INTO supplierBinding (id, productSkuId, provider, normalizedApiOrigin, protocolVersion, upstreamProductId, upstreamSkuId, upstreamProductName, upstreamSkuName, referenceCostMinor, maxCostMinor, remoteStatus, createdAt, updatedAt) VALUES (1, 1, 'dujiao_next', 'https://supplier.example', '1.3.1-upstream-v1', 'product-1', 'sku-1', 'Local product', 'SKU', '10', '20', 'active', ?, ?)").run(now, now);
      sqlite.query("INSERT INTO supplierOrder (id, orderId, productSkuId, supplierBindingId, selectedAccountId, quantity, bindingSnapshotJson, state, createdAt, updatedAt) VALUES (1, 1, 1, 1, 'account-1', 1, '{\"upstreamSkuId\":\"sku-1\"}', 'processing', ?, ?)").run(now, now);

      await expect(completeSupplierOrderFromCallback(database, 1, "upstream-1", ["CARD-1"])).rejects.toThrow("supplier_order_fulfillment_invalid");
      const localOrder = sqlite.query("SELECT status, deliveryStatus FROM `order` WHERE id = 1").get();
      expect(localOrder).toMatchObject({ status: "PAID", deliveryStatus: "NOT_DELIVERED" });
    } finally {
      close();
    }
  });

  test("invalid binding snapshots become terminal failures", async () => {
    const { database, sqlite, close } = createTestDatabase({ fullAccountingSchema: true });
    try {
      const now = Date.now();
      sqlite.query("INSERT INTO product_v2 (id, categoryId, name, slug, status, sort, createdAt, updatedAt) VALUES (1, NULL, 'Supplier product', 'supplier-product', 'ACTIVE', 0, ?, ?)").run(now, now);
      sqlite.query("INSERT INTO productSku (id, productId, name, price, status, fulfillmentSource, deliveryType, physicalStock, minBuy, maxBuy, sort, createdAt, updatedAt) VALUES (1, 1, 'SKU', 100, 'ACTIVE', 'SUPPLIER', 'SUPPLIER', NULL, 1, 10, 0, ?, ?)").run(now, now);
      sqlite.query("INSERT INTO `order` (id, orderNo, productId, productSkuId, productNameSnapshot, productSkuNameSnapshot, unitPrice, quantity, amount, contactType, paymentProvider, fulfillmentSourceSnapshot, deliveryTypeSnapshot, status, paymentStatus, deliveryStatus, createdAt, updatedAt) VALUES (1, 'ORDER-1', 1, 1, 'Supplier product', 'SKU', 100, 1, 100, 'EMAIL', 'TEST', 'SUPPLIER', 'SUPPLIER', 'PAID', 'PAID', 'NOT_DELIVERED', ?, ?)").run(now, now);
      sqlite.query("INSERT INTO supplierAccount (id, provider, baseUrl, normalizedApiOrigin, protocolVersion, name, credentialsJson, enabled, createdAt, updatedAt) VALUES ('account-1', 'dujiao_next', 'https://supplier.example', 'https://supplier.example', '1.3.1-upstream-v1', 'Account', '{\"apiKey\":\"key\",\"apiSecret\":\"secret\"}', 1, ?, ?)").run(now, now);
      sqlite.query("INSERT INTO supplierBinding (id, productSkuId, provider, normalizedApiOrigin, protocolVersion, upstreamProductId, upstreamSkuId, upstreamProductName, upstreamSkuName, referenceCostMinor, maxCostMinor, stockQuantity, remoteStatus, createdAt, updatedAt) VALUES (1, 1, 'dujiao_next', 'https://supplier.example', '1.3.1-upstream-v1', 'product-1', 'sku-1', 'Supplier product', 'SKU', '10', '20', 1, 'active', ?, ?)").run(now, now);
      sqlite.query("INSERT INTO supplierOrder (id, orderId, productSkuId, supplierBindingId, selectedAccountId, upstreamOrderId, quantity, bindingSnapshotJson, state, createdAt, updatedAt) VALUES (1, 1, 1, 1, 'account-1', 'upstream-1', 1, '{\"broken\":true}', 'processing', ?, ?)").run(now, now);

      await expect(processSupplierOrder(database, 1)).resolves.toEqual({ status: "failed", errorCode: "supplier_binding_snapshot_invalid" });
      const task = sqlite.query("SELECT state, nextRetryAt, lastErrorCode FROM supplierOrder WHERE id = 1").get() as { state: string; nextRetryAt: unknown; lastErrorCode: string };
      expect(task).toMatchObject({ state: "failed", nextRetryAt: null, lastErrorCode: "supplier_binding_snapshot_invalid" });
    } finally {
      close();
    }
  });
});
