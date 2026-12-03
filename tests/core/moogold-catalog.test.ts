import { describe, expect, test } from "bun:test";
import { MoogoldAdapter } from "../../server/supplier/providers/moogold";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("MooGold catalog", () => {
  test("loads a lightweight directory for only the selected category without requesting product details", async () => {
    const listedCategories: number[] = [];
    let detailCalls = 0;
    const adapter = new MoogoldAdapter({
      baseUrl: "https://moogold-directory-only.example",
      partnerId: "partner-directory-only",
      secretKey: "secret-key",
      categoryIds: [50, 51, 993],
      currency: "USD",
      currencyDecimals: 2,
      fetcher: async (input, init) => {
        const path = new URL(String(input)).pathname;
        const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        if (path.endsWith("/product/list_product")) {
          listedCategories.push(Number(payload.category_id));
          return jsonResponse([
            { ID: "101", post_title: "Steam Wallet 10" },
            { ID: 102, post_title: "Steam Wallet 20" },
          ]);
        }
        if (path.endsWith("/product/product_detail")) {
          detailCalls += 1;
          throw new Error("Directory lookup must not hydrate product details");
        }
        throw new Error(`Unexpected MooGold endpoint: ${path}`);
      },
    });

    const result = await adapter.listProductDirectory({ categoryId: 993 });

    expect(listedCategories).toEqual([993]);
    expect(detailCalls).toBe(0);
    expect(result.total).toBe(2);
    expect(result.products).toEqual([
      { id: "101", name: "Steam Wallet 10", categoryId: 993 },
      { id: "102", name: "Steam Wallet 20", categoryId: 993 },
    ]);

    // The lightweight directory is cached across requests in a warm Worker isolate.
    const cached = await adapter.listProductDirectory({ categoryId: 993 });
    expect(cached).toEqual(result);
    expect(listedCategories).toEqual([993]);

    // An explicit refresh bypasses the cached category directory.
    await adapter.listProductDirectory({ categoryId: 993, forceRefresh: true });
    expect(listedCategories).toEqual([993, 993]);
  });

  test("lists only product categories enabled for the MooGold account", () => {
    const adapter = new MoogoldAdapter({
      baseUrl: "https://moogold-category-options.example",
      partnerId: "partner-category-options",
      secretKey: "secret-key",
      categoryIds: [50, 993],
      currency: "USD",
      currencyDecimals: 2,
    });

    expect(adapter.listProductCategories().map((category) => category.id)).toEqual([50, 993]);
  });

  test("rejects a directory request for a category outside the configured allowlist", async () => {
    const adapter = new MoogoldAdapter({
      baseUrl: "https://moogold-directory-invalid.example",
      partnerId: "partner-directory-invalid",
      secretKey: "secret-key",
      categoryIds: [50],
      currency: "USD",
      currencyDecimals: 2,
      fetcher: async () => {
        throw new Error("No upstream request should be made for an invalid category");
      },
    });

    await expect(adapter.listProductDirectory({ categoryId: 993 })).rejects.toMatchObject({
      code: "moogold_product_category_required",
      status: 400,
    });
  });


  test("loads only the requested page of product details and parses array-wrapped variations", async () => {
    const detailIds: number[] = [];
    let listCalls = 0;
    const adapter = new MoogoldAdapter({
      baseUrl: "https://moogold.example",
      partnerId: "partner-page-cache",
      secretKey: "secret-key",
      categoryIds: [50],
      currency: "USD",
      currencyDecimals: 2,
      fetcher: async (input, init) => {
        const path = new URL(String(input)).pathname;
        const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        if (path.endsWith("/product/list_product")) {
          listCalls += 1;
          return jsonResponse(
            Array.from({ length: 120 }, (_, index) => ({
              ID: String(index + 1),
              post_title: `Product ${index + 1}`,
            })),
          );
        }
        if (path.endsWith("/product/product_detail")) {
          const productId = Number(payload.product_id);
          detailIds.push(productId);
          return jsonResponse({
            data: [{
              Product_Name: `Product ${productId}`,
              Image_URL: `https://cdn.example/${productId}.jpg`,
              Variation: [{
                variation_name: "100 Diamonds",
                variation_id: 100_000 + productId,
                variation_price: 1.25,
                stock_status: "instock",
              }],
            }],
          });
        }
        throw new Error(`Unexpected MooGold endpoint: ${path}`);
      },
    });

    const page = await adapter.listProducts({ page: 2, pageSize: 2, includeInactive: true });
    expect(page.total).toBe(120);
    expect(page.products).toHaveLength(2);
    expect(page.products[0]).toMatchObject({
      id: "3",
      name: "Product 3",
      imageUrls: ["https://cdn.example/3.jpg"],
      skus: [{
        id: "100003",
        name: "100 Diamonds",
        costMinor: "125",
        active: true,
      }],
    });
    expect(detailIds.sort((a, b) => a - b)).toEqual(
      Array.from({ length: 2 }, (_, index) => index + 3),
    );

    // A new telefunc request creates a new adapter; the warm-isolate cache must
    // still reuse the category directory and previously loaded product details.
    const nextAdapter = new MoogoldAdapter({
      baseUrl: "https://moogold.example",
      partnerId: "partner-page-cache",
      secretKey: "secret-key",
      categoryIds: [50],
      currency: "USD",
      currencyDecimals: 2,
      fetcher: async (input, init) => {
        const path = new URL(String(input)).pathname;
        const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        if (path.endsWith("/product/list_product")) {
          listCalls += 1;
          return jsonResponse(Array.from({ length: 120 }, (_, index) => ({
            ID: String(index + 1), post_title: `Product ${index + 1}`,
          })));
        }
        if (path.endsWith("/product/product_detail")) {
          const productId = Number(payload.product_id);
          detailIds.push(productId);
          return jsonResponse({
            data: [{ Product_Name: `Product ${productId}`, Image_URL: `https://cdn.example/${productId}.jpg`, Variation: [{
              variation_name: "100 Diamonds", variation_id: 100_000 + productId,
              variation_price: 1.25, stock_status: "instock",
            }] }],
          });
        }
        throw new Error(`Unexpected MooGold endpoint: ${path}`);
      },
    });
    await nextAdapter.listProducts({ page: 3, pageSize: 2, includeInactive: true });
    expect(listCalls).toBe(1);
    expect(detailIds).toHaveLength(4);
  });

  test("fetches one selected product directly for supplier import without reloading the catalog", async () => {
    let listCalls = 0;
    let detailCalls = 0;
    let requestedProductId = "";
    const adapter = new MoogoldAdapter({
      baseUrl: "https://moogold-targeted-import.example",
      partnerId: "partner-targeted-import",
      secretKey: "secret-key",
      categoryIds: [50, 51],
      currency: "USD",
      currencyDecimals: 2,
      fetcher: async (input, init) => {
        const path = new URL(String(input)).pathname;
        const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        if (path.endsWith("/product/list_product")) {
          listCalls += 1;
          throw new Error("The targeted import path must not reload product lists");
        }
        if (path.endsWith("/product/product_detail")) {
          detailCalls += 1;
          requestedProductId = String(payload.product_id);
          return jsonResponse({
            Product_Name: "Selected product",
            Image_URL: "https://cdn.example/selected.jpg",
            Variation: [{
              variation_id: "selected-sku",
              variation_name: "Selected SKU",
              variation_price: "3.25",
              stock_status: "instock",
            }],
          });
        }
        throw new Error(`Unexpected MooGold endpoint: ${path}`);
      },
    });

    const product = await adapter.getProduct("44263357", 50);

    expect(listCalls).toBe(0);
    expect(detailCalls).toBe(1);
    expect(requestedProductId).toBe("44263357");
    await adapter.getProduct("44263357", 50);
    expect(detailCalls).toBe(1);
    await adapter.getProduct("44263357", 50, { forceRefresh: true });
    expect(detailCalls).toBe(2);
    expect(product).toMatchObject({
      id: "44263357",
      name: "Selected product",
      categoryNames: ["50"],
      skus: [{
        id: "selected-sku",
        costMinor: "325",
        purchaseContext: { code: "50", widget: { category: "50" } },
      }],
    });
  });

  test("rejects a targeted import with a category outside the configured MooGold categories", async () => {
    const adapter = new MoogoldAdapter({
      baseUrl: "https://moogold-targeted-import-invalid.example",
      partnerId: "partner-targeted-import-invalid",
      secretKey: "secret-key",
      categoryIds: [50],
      currency: "USD",
      currencyDecimals: 2,
      fetcher: async () => {
        throw new Error("No upstream request should be made for an invalid category");
      },
    });

    await expect(adapter.getProduct("44263357", 9999)).rejects.toMatchObject({
      code: "moogold_product_category_required",
      status: 400,
    });
  });

  test("detects Product Details fields and enriches a Server field from Server List", async () => {
    const adapter = new MoogoldAdapter({
      baseUrl: "https://moogold-dynamic-fields.example",
      partnerId: "partner-dynamic-fields",
      secretKey: "secret-key",
      categoryIds: [993],
      currency: "USD",
      currencyDecimals: 2,
      fetcher: async (input) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith("/product/product_detail")) {
          return jsonResponse({
            Product_Name: "Dynamic-field product",
            fields: [
              { name: "User ID", type: "string" },
              { name: "Server", type: "string" },
              { name: "Region Code", type: "number", required: false },
            ],
            Variation: [{
              variation_id: 99301,
              variation_name: "Standard",
              variation_price: "2.50",
              stock_status: "instock",
            }],
          });
        }
        if (path.endsWith("/product/server_list")) {
          return jsonResponse({ Asia: "asia", Europe: "europe" });
        }
        throw new Error("Unexpected MooGold endpoint: " + path);
      },
    });

    const product = await adapter.getProduct("993-product-1", 993);
    expect(product.buyerFields).toMatchObject([
      {
        key: "user_id",
        label: "User ID",
        type: "text",
        required: true,
        supplierKey: "User ID",
        passToSupplier: true,
        autoGenerated: true,
      },
      {
        key: "server",
        label: "Server",
        type: "select",
        required: true,
        supplierKey: "Server",
        options: [
          { label: "Asia", value: "asia" },
          { label: "Europe", value: "europe" },
        ],
        passToSupplier: true,
        autoGenerated: true,
      },
      {
        key: "region_code",
        label: "Region Code",
        type: "number",
        required: false,
        supplierKey: "Region Code",
        passToSupplier: true,
        autoGenerated: true,
      },
    ]);
  });

  test("keeps the legacy User ID fallback when a category 50 detail has no fields metadata", async () => {
    const adapter = new MoogoldAdapter({
      baseUrl: "https://moogold-fields-fallback.example",
      partnerId: "partner-fields-fallback",
      secretKey: "secret-key",
      categoryIds: [50],
      currency: "USD",
      currencyDecimals: 2,
      fetcher: async (input) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith("/product/product_detail")) {
          return jsonResponse({
            Product_Name: "Legacy direct top-up",
            Variation: [{
              variation_id: 50001,
              variation_name: "Small pack",
              variation_price: "1.00",
              stock_status: "instock",
            }],
          });
        }
        if (path.endsWith("/product/server_list")) return jsonResponse({});
        throw new Error("Unexpected MooGold endpoint: " + path);
      },
    });

    const product = await adapter.getProduct("legacy-50-1", 50);
    expect(product.buyerFields).toMatchObject([
      { key: "user_id", label: "User ID", supplierKey: "User ID", required: true, autoGenerated: true },
    ]);
  });

  test("detects distinct buyer fields attached to each Product Details variation", async () => {
    const adapter = new MoogoldAdapter({
      baseUrl: "https://moogold-variation-fields.example",
      partnerId: "partner-variation-fields",
      secretKey: "secret-key",
      categoryIds: [50],
      currency: "USD",
      currencyDecimals: 2,
      fetcher: async (input) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith("/product/product_detail")) {
          return jsonResponse({
            Product_Name: "Variation field product",
            Variation: [
              {
                variation_id: 7001,
                variation_name: "Asia pack",
                variation_price: "1.00",
                stock_status: "instock",
                fields: [
                  { name: "User ID", type: "string" },
                  { name: "Server", type: "string" },
                ],
              },
              {
                variation_id: 7002,
                variation_name: "Voucher pack",
                variation_price: "2.00",
                stock_status: "instock",
                fields: [
                  { name: "Account Email", type: "string" },
                  { name: "Region Code", type: "number" },
                ],
              },
            ],
          });
        }
        if (path.endsWith("/product/server_list")) {
          return jsonResponse({ Asia: "asia", Europe: "europe" });
        }
        throw new Error("Unexpected MooGold endpoint: " + path);
      },
    });

    const product = await adapter.getProduct("variation-field-product", 50);

    expect(product.buyerFields).toEqual([]);
    expect(product.skus[0]?.buyerFields).toMatchObject([
      { key: "user_id", label: "User ID", type: "text", supplierKey: "User ID", autoGenerated: true },
      {
        key: "server",
        label: "Server",
        type: "select",
        supplierKey: "Server",
        options: [
          { label: "Asia", value: "asia" },
          { label: "Europe", value: "europe" },
        ],
        autoGenerated: true,
      },
    ]);
    expect(product.skus[1]?.buyerFields).toMatchObject([
      { key: "account_email", label: "Account Email", type: "text", supplierKey: "Account Email", autoGenerated: true },
      { key: "region_code", label: "Region Code", type: "number", supplierKey: "Region Code", autoGenerated: true },
    ]);
    expect(product.skus[0]?.buyerFields).not.toEqual(product.skus[1]?.buyerFields);
  });

  test("keeps shared product fields separate from variation-specific fields", async () => {
    const adapter = new MoogoldAdapter({
      baseUrl: "https://moogold-shared-and-variation-fields.example",
      partnerId: "partner-shared-variation-fields",
      secretKey: "secret-key",
      categoryIds: [993],
      currency: "USD",
      currencyDecimals: 2,
      fetcher: async (input) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith("/product/product_detail")) {
          return jsonResponse({
            Product_Name: "Shared and variation field product",
            fields: [{ name: "Account Email", type: "string" }],
            Variation: [
              {
                variation_id: 99311,
                variation_name: "Asia",
                variation_price: "1.00",
                fields: [{ name: "Server", type: "string" }],
              },
              {
                variation_id: 99312,
                variation_name: "Europe",
                variation_price: "2.00",
                fields: [{ name: "Region Code", type: "number" }],
              },
            ],
          });
        }
        if (path.endsWith("/product/server_list")) return jsonResponse({});
        throw new Error("Unexpected MooGold endpoint: " + path);
      },
    });

    const product = await adapter.getProduct("shared-variation-fields", 993);
    expect(product.buyerFields).toMatchObject([
      { key: "account_email", supplierKey: "Account Email", autoGenerated: true },
    ]);
    expect(product.skus[0]?.buyerFields).toMatchObject([
      { key: "server", supplierKey: "Server", autoGenerated: true },
    ]);
    expect(product.skus[1]?.buyerFields).toMatchObject([
      { key: "region_code", supplierKey: "Region Code", autoGenerated: true },
    ]);
  });

  test("preserves the product in the catalog and exposes MooGold authorization errors", async () => {
    const adapter = new MoogoldAdapter({
      baseUrl: "https://moogold.example",
      partnerId: "partner-product-auth",
      secretKey: "secret-key",
      categoryIds: [50],
      currency: "USD",
      currencyDecimals: 2,
      fetcher: async (input) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith("/product/list_product")) {
          return jsonResponse([{ ID: "7847", post_title: "Garena Free Fire" }]);
        }
        return jsonResponse({
          err_code: 119,
          err_message: "Access to this product is not enabled by default.",
        });
      },
    });

    const result = await adapter.listProducts({ page: 1, pageSize: 50, includeInactive: true });
    expect(result.total).toBe(1);
    expect(result.products[0]).toMatchObject({
      id: "7847",
      name: "Garena Free Fire",
      active: false,
      skus: [],
      detailError: "Access to this product is not enabled by default.",
    });
  });
});


test("MooGold getSku refreshes stock status on every pre-payment lookup", async () => {
  let stockStatus = "instock";
  let detailCalls = 0;
  const adapter = new MoogoldAdapter({
    baseUrl: "https://moogold-live-stock.example",
    partnerId: "partner-live-stock",
    secretKey: "secret-key",
    categoryIds: [50],
    currency: "MYR",
    currencyDecimals: 2,
    fetcher: async (input) => {
      const path = new URL(String(input)).pathname;
      if (!path.endsWith("/product/product_detail")) throw new Error(`Unexpected endpoint: ${path}`);
      detailCalls += 1;
      return jsonResponse({
        Product_Name: "Live stock test",
        Variation: [{ variation_id: 501, variation_name: "1 unit", variation_price: "2.50", stock_status: stockStatus }],
      });
    },
  });
  await expect(adapter.getSku("500", "501")).resolves.toMatchObject({ active: true, stockQuantity: 1 });
  stockStatus = "outofstock";
  await expect(adapter.getSku("500", "501")).resolves.toMatchObject({ active: false, stockQuantity: 0 });
  stockStatus = "pending_review";
  await expect(adapter.getSku("500", "501")).resolves.toMatchObject({ active: false, stockQuantity: 0 });
  expect(detailCalls).toBe(3);
});

test("MooGold uses explicit stock_quantity and fails closed when stock metadata is absent", async () => {
  const adapter = new MoogoldAdapter({
    baseUrl: "https://moogold-explicit-stock.example",
    partnerId: "partner-explicit-stock",
    secretKey: "secret-key",
    categoryIds: [50],
    currency: "MYR",
    currencyDecimals: 2,
    fetcher: async (_input, init) => {
      const payload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      if (String(payload.product_id) === "600") {
        return jsonResponse({
          Product_Name: "Explicit stock test",
          Variation: [{ variation_id: 601, variation_name: "2 units", variation_price: "2.50", stock_status: "instock", stock_quantity: 2 }],
        });
      }
      return jsonResponse({
        Product_Name: "Missing stock test",
        Variation: [{ variation_id: 701, variation_name: "Unknown", variation_price: "2.50" }],
      });
    },
  });
  await expect(adapter.getSku("600", "601")).resolves.toMatchObject({ active: true, stockQuantity: 2 });
  await expect(adapter.getSku("700", "701")).resolves.toMatchObject({ active: false, stockQuantity: 0 });
});
