// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";

import { createDrizzleDb } from "../../database/drizzle";
import { category, order, productSku, productV2, supplierAccount, supplierBinding } from "../../database/drizzle/schema";
import { importSupplierProduct } from "../../server/supplier/import";
import { confirmOrderPayment } from "../../server/order/service";
import { recordAcctSaleFromPaidOrder } from "../../server/accounting/settlement";
import { acctSale } from "../../database/drizzle/schema-settlement";
import { assertSupplierSkuOrderable, assertSupplierSkuPublishable } from "../../server/supplier/eligibility";
import { getPublicProductDetail } from "../../server/catalog/public";
import { createOrder } from "../../server/order/service";
import { createTestDatabase } from "../helpers/sqlite-d1";

const source = {
  provider: "acg" as const,
  normalizedApiOrigin: "https://supplier.example",
  protocolVersion: "acg_v3.1.2_plus",
};

const catalogProduct = {
  id: "product-1",
  name: "Supplier product",
  description: "Imported product",
  active: true,
  categoryNames: [],
  imageUrls: [],
  skus: [{ id: "sku-1", name: "Supplier SKU", costMinor: "100", stockQuantity: 5, active: true }],
};

async function createDefaultCategory(db: ReturnType<typeof createDrizzleDb>, now: Date) {
  await db.insert(category).values({
    name: "Default",
    slug: "default",
    status: "ACTIVE",
    createdAt: now,
    updatedAt: now,
  });
}

function mockSupplierPublicationRefresh(balance: string, stock: number) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const path = new URL(String(input)).pathname;
    const data = path.endsWith("/authentication/connect")
      ? { username: "ACG", balance }
      : path.endsWith("/commodity/item")
        ? { code: "sku-1", name: "Supplier SKU", factory_price: "1", stock, status: 1 }
        : path.endsWith("/commodity/valuation")
          ? { price: "1.00" }
          : { stock };
    return new Response(JSON.stringify({ code: 200, data }), { status: 200, headers: { "content-type": "application/json" } });
  };
  return () => { globalThis.fetch = originalFetch; };
}

describe("supplier import", () => {
  test("accounts for a verified payment received after an unpaid order was closed", async () => {
    const { database, sqlite, close } = createTestDatabase({ fullAccountingSchema: true });
    try {
      const now = Date.now();
      sqlite.query("INSERT INTO product_v2 (id, categoryId, name, slug, status, sort, createdAt, updatedAt) VALUES (1, NULL, 'Local product', 'local-product', 'ACTIVE', 0, ?, ?)").run(now, now);
      sqlite.query("INSERT INTO productSku (id, productId, name, price, status, fulfillmentSource, deliveryType, physicalStock, minBuy, maxBuy, sort, createdAt, updatedAt) VALUES (1, 1, 'SKU', 100, 'ACTIVE', 'LOCAL', 'MANUAL', 1, 1, 10, 0, ?, ?)").run(now, now);
      sqlite.query("INSERT INTO `order` (id, orderNo, productId, productSkuId, productNameSnapshot, productSkuNameSnapshot, unitPrice, quantity, amount, contactType, paymentProvider, fulfillmentSourceSnapshot, deliveryTypeSnapshot, status, paymentStatus, deliveryStatus, createdAt, updatedAt) VALUES (1, 'ORDER-LATE-CLOSED-1', 1, 1, 'Local product', 'SKU', 100, 1, 100, 'EMAIL', 'ALIPAY', 'LOCAL', 'MANUAL', 'CLOSED', 'UNPAID', 'FAILED', ?, ?)").run(now, now);

      const result = await confirmOrderPayment(database, 1);
      await recordAcctSaleFromPaidOrder(database, 1);

      const paidOrder = sqlite.query("SELECT status, paymentStatus, deliveryStatus FROM `order` WHERE id = 1").get() as {
        status: string;
        paymentStatus: string;
        deliveryStatus: string;
      };
      const sales = sqlite.query("SELECT orderId FROM acctSale WHERE sourceOrderPk = 1").all();

      expect(result).toEqual({ outcome: "PAYMENT_EXCEPTION", deliveryError: "ORDER_CLOSED_BEFORE_PAYMENT" });
      expect(paidOrder).toEqual({ status: "CLOSED", paymentStatus: "PAID", deliveryStatus: "FAILED" });
      expect(sales).toHaveLength(1);
    } finally {
      close();
    }
  });

  test("blocks customer checkout when an admin-disabled SKU is opened directly", async () => {
    const { database, sqlite, close } = createTestDatabase({ fullAccountingSchema: true });
    try {
      const now = Date.now();
      sqlite.query("INSERT INTO product_v2 (id, categoryId, name, slug, status, sort, createdAt, updatedAt) VALUES (1, NULL, 'Local product', 'local-product', 'ACTIVE', 0, ?, ?)").run(now, now);
      sqlite.query("INSERT INTO productSku (id, productId, name, price, status, fulfillmentSource, deliveryType, physicalStock, minBuy, maxBuy, sort, createdAt, updatedAt) VALUES (1, 1, 'Disabled SKU', 100, 'INACTIVE', 'LOCAL', 'MANUAL', 1, 1, 10, 0, ?, ?)").run(now, now);

      await expect(createOrder(database, {
        productId: 1,
        productSkuId: 1,
        quantity: 1,
        paymentProvider: "ALIPAY",
        contactType: "EMAIL",
        contactValue: "buyer@example.com",
        allowPendingPayment: true,
      }, null)).rejects.toMatchObject({ code: "PRODUCT_SKU_NOT_AVAILABLE" });
    } finally {
      close();
    }
  });

  test("records payment as an exception when supplier binding was disabled before payment", async () => {
    const { database, sqlite, close } = createTestDatabase({ fullAccountingSchema: true });
    try {
      const now = Date.now();
      sqlite.query("INSERT INTO product_v2 (id, categoryId, name, slug, status, sort, createdAt, updatedAt) VALUES (1, NULL, 'Supplier product', 'supplier-product', 'ACTIVE', 0, ?, ?)").run(now, now);
      sqlite.query("INSERT INTO productSku (id, productId, name, price, status, fulfillmentSource, deliveryType, physicalStock, minBuy, maxBuy, sort, createdAt, updatedAt) VALUES (1, 1, 'SKU', 100, 'ACTIVE', 'SUPPLIER', 'SUPPLIER', NULL, 1, 10, 0, ?, ?)").run(now, now);
      sqlite.query("INSERT INTO supplierBinding (id, productSkuId, provider, normalizedApiOrigin, protocolVersion, upstreamProductId, upstreamSkuId, upstreamProductName, upstreamSkuName, referenceCostMinor, maxCostMinor, remoteStatus, enabled, createdAt, updatedAt) VALUES (1, 1, 'moogold', 'https://moogold.com', 'moogold_v1', 'product-1', 'sku-1', 'Supplier product', 'SKU', '100', '200', 'active', 0, ?, ?)").run(now, now);
      sqlite.query("INSERT INTO `order` (id, orderNo, productId, productSkuId, productNameSnapshot, productSkuNameSnapshot, unitPrice, quantity, amount, contactType, paymentProvider, fulfillmentSourceSnapshot, deliveryTypeSnapshot, status, paymentStatus, deliveryStatus, createdAt, updatedAt) VALUES (1, 'ORDER-BINDING-1', 1, 1, 'Supplier product', 'SKU', 100, 1, 100, 'EMAIL', 'ALIPAY', 'SUPPLIER', 'SUPPLIER', 'PENDING', 'UNPAID', 'NOT_DELIVERED', ?, ?)").run(now, now);

      const result = await confirmOrderPayment(database, 1);
      await recordAcctSaleFromPaidOrder(database, 1);

      const paidOrder = sqlite.query("SELECT status, paymentStatus, deliveryStatus FROM `order` WHERE id = 1").get() as {
        status: string;
        paymentStatus: string;
        deliveryStatus: string;
      };
      const sales = sqlite.query("SELECT orderId FROM acctSale WHERE sourceOrderPk = 1").all();

      expect(result).toEqual({ outcome: "PAYMENT_EXCEPTION", deliveryError: "PRODUCT_OR_SKU_DISABLED" });
      expect(paidOrder).toEqual({ status: "CLOSED", paymentStatus: "PAID", deliveryStatus: "FAILED" });
      expect(sales).toHaveLength(1);
      expect(sqlite.query("SELECT id FROM supplierOrder WHERE orderId = 1").all()).toHaveLength(0);
    } finally {
      close();
    }
  });

  test("records a verified late payment as a closed exception after SKU deactivation", async () => {
    const { database, sqlite, close } = createTestDatabase({ fullAccountingSchema: true });
    try {
      const now = Date.now();
      sqlite.query("INSERT INTO product_v2 (id, categoryId, name, slug, status, sort, createdAt, updatedAt) VALUES (1, NULL, 'Supplier product', 'supplier-product', 'INACTIVE', 0, ?, ?)").run(now, now);
      sqlite.query("INSERT INTO productSku (id, productId, name, price, status, fulfillmentSource, deliveryType, physicalStock, minBuy, maxBuy, sort, createdAt, updatedAt) VALUES (1, 1, 'SKU', 100, 'ACTIVE', 'SUPPLIER', 'SUPPLIER', NULL, 1, 10, 0, ?, ?)").run(now, now);
      sqlite.query("INSERT INTO `order` (id, orderNo, productId, productSkuId, productNameSnapshot, productSkuNameSnapshot, unitPrice, quantity, amount, contactType, paymentProvider, fulfillmentSourceSnapshot, deliveryTypeSnapshot, status, paymentStatus, deliveryStatus, createdAt, updatedAt) VALUES (1, 'ORDER-LATE-1', 1, 1, 'Supplier product', 'SKU', 100, 1, 100, 'EMAIL', 'ALIPAY', 'SUPPLIER', 'SUPPLIER', 'PENDING', 'UNPAID', 'NOT_DELIVERED', ?, ?)").run(now, now);

      const first = await confirmOrderPayment(database, 1);
      expect(first).toEqual({ outcome: "PAYMENT_EXCEPTION", deliveryError: "PRODUCT_OR_SKU_DISABLED" });

      const second = await confirmOrderPayment(database, 1);
      expect(second).toEqual({ outcome: "PAYMENT_EXCEPTION", deliveryError: "PRODUCT_OR_SKU_DISABLED" });

      await recordAcctSaleFromPaidOrder(database, 1);
      const db = createDrizzleDb(database);
      const [paidOrder] = await db.select({
        status: order.status,
        paymentStatus: order.paymentStatus,
        deliveryStatus: order.deliveryStatus,
      }).from(order).where(eq(order.id, 1));
      const [sale] = await db.select({
        orderId: acctSale.orderId,
        revenueMyr: acctSale.revenueMyr,
      }).from(acctSale).where(eq(acctSale.sourceOrderPk, 1));

      expect(paidOrder).toEqual({ status: "CLOSED", paymentStatus: "PAID", deliveryStatus: "FAILED" });
      expect(sale?.revenueMyr).toBe(1);
      expect(sale?.orderId).toMatch(/^INV-\d{4}-\d{6}$/);
      expect(sqlite.query("SELECT id FROM supplierOrder WHERE orderId = 1").all()).toHaveLength(0);
    } finally {
      close();
    }
  });

  test("imports supplier SKUs as a draft with explicit fulfillment", async () => {
    const { database, close } = createTestDatabase({ fullAccountingSchema: true });
    try {
      const db = createDrizzleDb(database);
      const now = new Date();
      await createDefaultCategory(db, now);
      await db.insert(supplierAccount).values({
        id: "account-1",
        ...source,
        baseUrl: source.normalizedApiOrigin,
        name: "Primary account",
        credentialsJson: "{}",
        enabled: true,
        balanceMinor: "1000",
        healthStatus: "healthy",
        createdAt: now,
        updatedAt: now,
      });

      const result = await importSupplierProduct(db, { ...source, productId: "product-1", skuIds: ["sku-1"], fixedMarkupMinor: "10", markupBps: 0, publish: false }, catalogProduct);
      const [product] = await db.select().from(productV2);
      const [sku] = await db.select().from(productSku);
      const [binding] = await db.select().from(supplierBinding);

      expect(result).toMatchObject({ productId: product?.id, imported: 1 });
      expect(product).toMatchObject({ status: "DRAFT", categoryId: 1 });
      expect(sku).toMatchObject({ fulfillmentSource: "SUPPLIER", deliveryType: "SUPPLIER", status: "INACTIVE", physicalStock: null });
      expect(binding).toMatchObject({ productSkuId: sku?.id, upstreamProductId: "product-1", upstreamSkuId: "sku-1", remoteStatus: "active", referenceCostMinor: "100", maxCostMinor: "110" });
    } finally {
      close();
    }
  });

  test("persists distinct product and variation buyer fields when importing MooGold SKUs", async () => {
    const { database, close } = createTestDatabase({ fullAccountingSchema: true });
    try {
      const db = createDrizzleDb(database);
      const now = new Date();
      await createDefaultCategory(db, now);
      const moogoldSource = {
        provider: "moogold" as const,
        normalizedApiOrigin: "https://moogold.example",
        protocolVersion: "moogold_v1",
      };
      await db.insert(supplierAccount).values({
        id: "moogold-account-1",
        ...moogoldSource,
        baseUrl: moogoldSource.normalizedApiOrigin,
        name: "MooGold",
        credentialsJson: JSON.stringify({ partnerId: "partner", secretKey: "secret", categoryIds: [993] }),
        enabled: true,
        balanceMinor: "1000",
        healthStatus: "healthy",
        createdAt: now,
        updatedAt: now,
      });

      const productFields = [
        {
          key: "account_email",
          label: "Account Email",
          type: "email" as const,
          required: true,
          supplierKey: "Account Email",
          passToSupplier: true,
          autoGenerated: true,
        },
      ];
      const product = {
        ...catalogProduct,
        id: "moogold-product-variation-fields",
        buyerFields: productFields,
        skus: [
          {
            ...catalogProduct.skus[0]!,
            id: "moogold-variation-asia",
            name: "Asia",
            purchaseContext: { code: "993", widget: { category: "993" } },
            buyerFields: [{
              key: "server",
              label: "Server",
              type: "select" as const,
              required: true,
              supplierKey: "Server",
              passToSupplier: true,
              options: [{ label: "Asia", value: "asia" }],
              autoGenerated: true,
            }],
          },
          {
            ...catalogProduct.skus[0]!,
            id: "moogold-variation-europe",
            name: "Europe",
            purchaseContext: { code: "993", widget: { category: "993" } },
            buyerFields: [{
              key: "region_code",
              label: "Region Code",
              type: "number" as const,
              required: true,
              supplierKey: "Region Code",
              passToSupplier: true,
              autoGenerated: true,
            }],
          },
        ],
      };

      const result = await importSupplierProduct(
        db,
        {
          ...moogoldSource,
          productId: product.id,
          skuIds: ["moogold-variation-asia", "moogold-variation-europe"],
          fixedMarkupMinor: "10",
          markupBps: 0,
          publish: false,
        },
        product,
      );
      const [localProduct] = await db.select().from(productV2).where(eq(productV2.id, result.productId));
      const localSkus = await db.select().from(productSku).where(eq(productSku.productId, result.productId));
      const productForm = JSON.parse(localProduct?.buyerFormJson ?? "{}") as {
        fields?: Array<{ key: string; supplierKey?: string }>;
      };
      const formsByName = new Map(localSkus.map((sku) => [
        sku.name,
        JSON.parse(sku.buyerFormJson ?? "{}") as { fields?: Array<{ key: string; supplierKey?: string }> },
      ]));

      expect(productForm.fields).toMatchObject([
        { key: "account_email", supplierKey: "Account Email" },
      ]);
      expect(formsByName.get("Asia")?.fields).toMatchObject([
        { key: "account_email", supplierKey: "Account Email" },
        { key: "server", supplierKey: "Server" },
      ]);
      expect(formsByName.get("Europe")?.fields).toMatchObject([
        { key: "account_email", supplierKey: "Account Email" },
        { key: "region_code", supplierKey: "Region Code" },
      ]);
      expect(formsByName.get("Asia")?.fields?.some((field) => field.key === "region_code")).toBe(false);
      expect(formsByName.get("Europe")?.fields?.some((field) => field.key === "server")).toBe(false);
    } finally {
      close();
    }
  });

  test("allows publication when the supplier wallet balance is zero", async () => {
    const { database, close } = createTestDatabase({ fullAccountingSchema: true });
    try {
      const db = createDrizzleDb(database);
      const now = new Date();
      await createDefaultCategory(db, now);
      await db.insert(supplierAccount).values({ id: "account-1", ...source, baseUrl: source.normalizedApiOrigin, name: "Primary account", credentialsJson: '{"apiId":"test","appKey":"test"}', enabled: true, balanceMinor: "0", healthStatus: "healthy", createdAt: now, updatedAt: now });
      await importSupplierProduct(db, { ...source, productId: "product-1", skuIds: ["sku-1"], fixedMarkupMinor: "0", markupBps: 0, publish: false }, catalogProduct);
      const [sku] = await db.select().from(productSku);
      const restoreFetch = mockSupplierPublicationRefresh("0.00", 5);

      try {
        await expect(assertSupplierSkuPublishable(db, sku!.id)).resolves.toMatchObject({ binding: { stockQuantity: 5 } });
        const [account] = await db.select().from(supplierAccount).where(eq(supplierAccount.id, "account-1"));
        expect(account?.balanceMinor).toBe("0");
      } finally {
        restoreFetch();
      }
    } finally {
      close();
    }
  });

  test("checks supplier wallet balance when an order is placed", async () => {
    const { database, close } = createTestDatabase({ fullAccountingSchema: true });
    try {
      const db = createDrizzleDb(database);
      const now = new Date();
      await createDefaultCategory(db, now);
      await db.insert(supplierAccount).values({ id: "account-1", ...source, baseUrl: source.normalizedApiOrigin, name: "Primary account", credentialsJson: '{"apiId":"test","appKey":"test"}', enabled: true, balanceMinor: "0", healthStatus: "healthy", createdAt: now, updatedAt: now });
      await importSupplierProduct(db, { ...source, productId: "product-1", skuIds: ["sku-1"], fixedMarkupMinor: "0", markupBps: 0, publish: false }, catalogProduct);
      const [sku] = await db.select().from(productSku);
      const restoreFetch = mockSupplierPublicationRefresh("0.00", 5);

      try {
        await expect(assertSupplierSkuOrderable(database, sku!.id)).rejects.toMatchObject({ code: "SUPPLIER_BALANCE_INSUFFICIENT" });
      } finally {
        restoreFetch();
      }
    } finally {
      close();
    }
  });

  test("rejects publication when the upstream SKU is out of stock", async () => {
    const { database, close } = createTestDatabase({ fullAccountingSchema: true });
    try {
      const db = createDrizzleDb(database);
      const now = new Date();
      await createDefaultCategory(db, now);
      await db.insert(supplierAccount).values({ id: "account-1", ...source, baseUrl: source.normalizedApiOrigin, name: "Primary account", credentialsJson: '{"apiId":"test","appKey":"test"}', enabled: true, balanceMinor: "1000", healthStatus: "healthy", createdAt: now, updatedAt: now });
      await importSupplierProduct(db, { ...source, productId: "product-1", skuIds: ["sku-1"], fixedMarkupMinor: "0", markupBps: 0, publish: false }, catalogProduct);
      const [sku] = await db.select().from(productSku);
      const restoreFetch = mockSupplierPublicationRefresh("10.00", 0);

      await expect(assertSupplierSkuPublishable(db, sku!.id)).rejects.toMatchObject({ code: "SUPPLIER_STOCK_NOT_ENOUGH" });
      restoreFetch();
    } finally {
      close();
    }
  });

  test("publishes supplier products without local stock limits and creates supplier orders", async () => {
    const { database, close } = createTestDatabase({ fullAccountingSchema: true });
    try {
      const db = createDrizzleDb(database);
      const now = new Date();
      await createDefaultCategory(db, now);
      await db.insert(supplierAccount).values({ id: "account-1", ...source, baseUrl: source.normalizedApiOrigin, name: "Primary account", credentialsJson: '{"apiId":"test","appKey":"test"}', enabled: true, balanceMinor: "1000", healthStatus: "healthy", createdAt: now, updatedAt: now });
      await importSupplierProduct(db, { ...source, productId: "product-1", skuIds: ["sku-1"], fixedMarkupMinor: "10", markupBps: 0, publish: false }, catalogProduct);
      const [item] = await db.select().from(productV2);
      const [sku] = await db.select().from(productSku);
      await db.update(productV2).set({ status: "ACTIVE", updatedAt: now }).where(eq(productV2.id, item!.id));
      await db.update(productSku).set({ status: "ACTIVE", updatedAt: now }).where(eq(productSku.id, sku!.id));

      const detail = await getPublicProductDetail(database, item!.slug);
      expect(detail?.skus[0]).toMatchObject({ id: sku!.id, deliveryType: "SUPPLIER", availableStock: null });
      const restoreFetch = mockSupplierPublicationRefresh("10.00", 5);
      const created = await createOrder(database, { productId: item!.id, productSkuId: sku!.id, quantity: 1, paymentProvider: "ALIPAY", contactType: "EMAIL", contactValue: "buyer@example.com", allowPendingPayment: true }, null);
      restoreFetch();
      const [savedOrder] = await db.select().from(order).where(eq(order.id, created.id));
      expect(savedOrder).toMatchObject({ fulfillmentSourceSnapshot: "SUPPLIER", deliveryTypeSnapshot: "SUPPLIER", quantity: 1, paymentStatus: "UNPAID" });
    } finally {
      close();
    }
  });

  test("re-import refreshes the existing supplier SKU without changing its local identity", async () => {
    const { database, close } = createTestDatabase({ fullAccountingSchema: true });
    try {
      const db = createDrizzleDb(database);
      const now = new Date();
      await createDefaultCategory(db, now);
      await db.insert(supplierAccount).values({ id: "account-1", ...source, baseUrl: source.normalizedApiOrigin, name: "Primary account", credentialsJson: "{}", enabled: true, balanceMinor: "1000", healthStatus: "healthy", createdAt: now, updatedAt: now });
      await importSupplierProduct(db, { ...source, productId: "product-1", skuIds: ["sku-1"], fixedMarkupMinor: "10", markupBps: 0, publish: false }, catalogProduct);
      const [beforeSku] = await db.select().from(productSku);
      const [beforeBinding] = await db.select().from(supplierBinding);
      const updatedCatalog = { ...catalogProduct, name: "Supplier product updated", skus: [{ ...catalogProduct.skus[0]!, name: "Updated SKU", costMinor: "200", stockQuantity: 8 }] };
      const result = await importSupplierProduct(db, { ...source, productId: "product-1", skuIds: ["sku-1"], fixedMarkupMinor: "20", markupBps: 0, publish: false }, updatedCatalog);
      const [afterSku] = await db.select().from(productSku);
      const [afterBinding] = await db.select().from(supplierBinding);
      expect(result).toMatchObject({ productId: beforeSku?.productId, imported: 1 });
      expect(afterSku).toMatchObject({ id: beforeSku?.id, price: 220, name: "Updated SKU" });
      expect(afterBinding).toMatchObject({ id: beforeBinding?.id, productSkuId: beforeSku?.id, referenceCostMinor: "200", maxCostMinor: "220", stockQuantity: 8, upstreamProductName: "Supplier product updated" });
    } finally {
      close();
    }
  });

  test("imports multiple upstream SKUs into one local product across D1 insert chunks", async () => {
    const { database, close } = createTestDatabase({ fullAccountingSchema: true });
    try {
      const db = createDrizzleDb(database);
      const now = new Date();
      await createDefaultCategory(db, now);
      await db.insert(supplierAccount).values({ id: "account-1", ...source, baseUrl: source.normalizedApiOrigin, name: "Primary account", credentialsJson: "{}", enabled: true, balanceMinor: "1000", healthStatus: "healthy", createdAt: now, updatedAt: now });
      const multiSkuProduct = { ...catalogProduct, name: "哈喽", skus: [
        { id: "sku-a", name: "哈喽 · A", costMinor: "2000", stockQuantity: 123, active: true, purchaseContext: { code: "product-1", race: "A" } },
        { id: "sku-b", name: "哈喽 · B", costMinor: "7000", stockQuantity: 123, active: true, purchaseContext: { code: "product-1", race: "B" } },
        { id: "sku-c", name: "哈喽 · C", costMinor: "15000", stockQuantity: 123, active: true, purchaseContext: { code: "product-1", race: "C" } },
        { id: "sku-d", name: "哈喽 · D", costMinor: "18000", stockQuantity: 123, active: true, purchaseContext: { code: "product-1", race: "D" } },
        { id: "sku-e", name: "哈喽 · E", costMinor: "22000", stockQuantity: 123, active: true, purchaseContext: { code: "product-1", race: "E" } },
        { id: "sku-f", name: "哈喽 · F", costMinor: "30000", stockQuantity: 123, active: true, purchaseContext: { code: "product-1", race: "F" } },
      ] };
      const skuIds = multiSkuProduct.skus.map((sku) => sku.id);
      const result = await importSupplierProduct(db, { ...source, productId: "product-1", skuIds, fixedMarkupMinor: "100", markupBps: 0, publish: false }, multiSkuProduct);
      const localProducts = await db.select().from(productV2);
      const localSkus = await db.select().from(productSku).orderBy(productSku.sort);
      const bindings = await db.select().from(supplierBinding).orderBy(supplierBinding.id);
      expect(result).toMatchObject({ imported: 6 });
      expect(localProducts).toHaveLength(1);
      expect(localSkus.map((sku) => [sku.productId, sku.name, sku.price])).toEqual([
        [localProducts[0]!.id, "哈喽 · A", 2100],
        [localProducts[0]!.id, "哈喽 · B", 7100],
        [localProducts[0]!.id, "哈喽 · C", 15100],
        [localProducts[0]!.id, "哈喽 · D", 18100],
        [localProducts[0]!.id, "哈喽 · E", 22100],
        [localProducts[0]!.id, "哈喽 · F", 30100],
      ]);
      expect(bindings.map((binding) => [binding.productSkuId, binding.upstreamSkuId])).toEqual(
        localSkus.map((sku, index) => [sku.id, skuIds[index]]),
      );
    } finally {
      close();
    }
  });

  test("bulk import reuses disabled bindings and deactivates SKUs that were not selected", async () => {
    const { database, close } = createTestDatabase({ fullAccountingSchema: true });
    try {
      const db = createDrizzleDb(database);
      const now = new Date();
      await createDefaultCategory(db, now);
      await db.insert(supplierAccount).values({
        id: "account-bulk-reimport",
        ...source,
        baseUrl: source.normalizedApiOrigin,
        name: "Primary account",
        credentialsJson: "{}",
        enabled: true,
        balanceMinor: "1000",
        healthStatus: "healthy",
        createdAt: now,
        updatedAt: now,
      });

      const multiSkuProduct = {
        ...catalogProduct,
        skus: [
          { id: "sku-a", name: "SKU A", costMinor: "100", stockQuantity: 5, active: true },
          { id: "sku-b", name: "SKU B", costMinor: "200", stockQuantity: 5, active: true },
          { id: "sku-c", name: "SKU C", costMinor: "300", stockQuantity: 5, active: true },
        ],
      };
      await importSupplierProduct(
        db,
        { ...source, productId: "product-1", skuIds: ["sku-a", "sku-b", "sku-c"], fixedMarkupMinor: "0", markupBps: 0, publish: false },
        multiSkuProduct,
      );
      const before = await db.select().from(supplierBinding);

      await importSupplierProduct(
        db,
        { ...source, productId: "product-1", skuIds: ["sku-b"], fixedMarkupMinor: "10", markupBps: 0, publish: false },
        multiSkuProduct,
      );

      let bindings = await db.select().from(supplierBinding);
      expect(bindings.find((binding) => binding.upstreamSkuId === "sku-a")).toMatchObject({ enabled: false });
      expect(bindings.find((binding) => binding.upstreamSkuId === "sku-b")).toMatchObject({ enabled: true, maxCostMinor: "210" });
      expect(bindings.find((binding) => binding.upstreamSkuId === "sku-c")).toMatchObject({ enabled: false });

      await importSupplierProduct(
        db,
        { ...source, productId: "product-1", skuIds: ["sku-c"], fixedMarkupMinor: "20", markupBps: 0, publish: false },
        multiSkuProduct,
      );

      bindings = await db.select().from(supplierBinding);
      expect(bindings).toHaveLength(3);
      expect(bindings.find((binding) => binding.upstreamSkuId === "sku-c")).toMatchObject({
        id: before.find((binding) => binding.upstreamSkuId === "sku-c")?.id,
        enabled: true,
        maxCostMinor: "320",
      });
    } finally {
      close();
    }
  });

  test("rejects an import when the supplier source has no enabled account", async () => {
    const { database, close } = createTestDatabase({ fullAccountingSchema: true });
    try {
      const db = createDrizzleDb(database);
      await expect(importSupplierProduct(db, { ...source, productId: "product-1", skuIds: ["sku-1"], fixedMarkupMinor: "0", markupBps: 0, publish: false }, catalogProduct)).rejects.toMatchObject({ code: "SUPPLIER_SOURCE_NO_ACCOUNT" });
      expect(await db.select().from(productV2)).toHaveLength(0);
    } finally {
      close();
    }
  });
});
