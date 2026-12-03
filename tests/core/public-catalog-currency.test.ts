// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";
import { getPublicCatalog, getPublicProductDetail } from "../../server/catalog/public";
import { createTestDatabase } from "../helpers/sqlite-d1";

describe("public catalog regional SKU prices", () => {
  test("uses a configured USD SKU as representative price while keeping unpriced SKUs in MYR", async () => {
    const context = createTestDatabase();
    try {
      const now = Date.now();
      context.sqlite.query("INSERT INTO product_v2 (name, slug, status, sort, createdAt, updatedAt) VALUES ('Currency product', 'currency-product', 'ACTIVE', 0, ?, ?)").run(now, now);
      const product = context.sqlite.query("SELECT id FROM product_v2 WHERE slug = 'currency-product'").get() as { id: number };
      context.sqlite.query("INSERT INTO productSku (productId, name, price, regionalPricesJson, status, fulfillmentSource, deliveryType, minBuy, maxBuy, sort, createdAt, updatedAt) VALUES (?, 'MYR only', 1200, NULL, 'ACTIVE', 'LOCAL', 'MANUAL', 1, 1, 0, ?, ?)").run(product.id, now, now);
      context.sqlite.query("INSERT INTO productSku (productId, name, price, regionalPricesJson, status, fulfillmentSource, deliveryType, minBuy, maxBuy, sort, createdAt, updatedAt) VALUES (?, 'USD priced', 2500, ?, 'ACTIVE', 'LOCAL', 'MANUAL', 1, 1, 1, ?, ?)").run(product.id, JSON.stringify({ USD: 1800 }), now, now);

      const detail = await getPublicProductDetail(context.database, "currency-product", "USD");
      expect(detail?.currency).toBe("USD");
      expect(detail?.price).toBe("18.00");
      expect(detail?.skus.map((sku) => sku.name)).toEqual(["USD priced", "MYR only"]);
      expect(detail?.skus[1]).toMatchObject({ price: "12.00", currency: "MYR" });
      const catalog = await getPublicCatalog(context.database, "USD");
      expect(catalog.products[0]).toMatchObject({ currency: "USD", price: "18.00" });
    } finally {
      context.close();
    }
  });

  test("does not invent or convert a USD price when no SKU has a USD override", async () => {
    const context = createTestDatabase();
    try {
      const now = Date.now();
      context.sqlite.query("INSERT INTO product_v2 (name, slug, status, sort, createdAt, updatedAt) VALUES ('MYR product', 'myr-product', 'ACTIVE', 0, ?, ?)").run(now, now);
      const product = context.sqlite.query("SELECT id FROM product_v2 WHERE slug = 'myr-product'").get() as { id: number };
      context.sqlite.query("INSERT INTO productSku (productId, name, price, status, fulfillmentSource, deliveryType, minBuy, maxBuy, sort, createdAt, updatedAt) VALUES (?, 'MYR SKU', 1234, 'ACTIVE', 'LOCAL', 'MANUAL', 1, 1, 0, ?, ?)").run(product.id, now, now);
      const detail = await getPublicProductDetail(context.database, "myr-product", "USD");
      expect(detail).toMatchObject({ currency: "MYR", price: "12.34" });
      const catalog = await getPublicCatalog(context.database, "USD");
      expect(catalog.products[0]).toMatchObject({ currency: "MYR", price: "12.34" });
    } finally {
      context.close();
    }
  });
});
