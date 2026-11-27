import { describe, expect, test } from "bun:test";
import { MoogoldAdapter } from "../../server/supplier/providers/moogold";
import { supplierFetchJson } from "../../server/supplier/providers/http";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("MooGold catalog response handling", () => {
  test("accepts a list-product response larger than the default 1 MiB supplier limit", async () => {
    let listResponseBytes = 0;
    const adapter = new MoogoldAdapter({
      baseUrl: "https://moogold.example",
      partnerId: "partner-id",
      secretKey: "secret-key",
      categoryIds: [50],
      currency: "USD",
      currencyDecimals: 2,
      fetcher: async (input) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith("/product/list_product")) {
          const response = jsonResponse({
            data: [{ ID: "500", post_title: "Large catalog product" }],
            metadata: "x".repeat(1_100_000),
          });
          listResponseBytes = Number(response.headers.get("content-length") ?? 0);
          // Response implementations may omit content-length; the serialized body
          // still exceeds the shared 1 MiB cap and exercises MooGold's 10 MiB override.
          return response;
        }
        if (path.endsWith("/product/product_detail")) {
          return jsonResponse({
            Product_Name: "Large catalog product",
            Variation: [{
              variation_id: 5001,
              variation_name: "100 Diamonds",
              variation_price: "1.20",
              stock_status: "instock",
            }],
          });
        }
        throw new Error(`Unexpected endpoint: ${path}`);
      },
    });

    const result = await adapter.listProducts({ page: 1, pageSize: 50, includeInactive: true });
    expect(result.total).toBe(1);
    expect(result.products[0]?.skus).toHaveLength(1);
    expect(result.warnings).toEqual([]);
    expect(listResponseBytes).toBe(0);
  });

  test("continues with available categories and returns a warning for a non-JSON category", async () => {
    const adapter = new MoogoldAdapter({
      baseUrl: "https://moogold.example",
      partnerId: "partner-id",
      secretKey: "secret-key",
      categoryIds: [50, 51],
      currency: "USD",
      currencyDecimals: 2,
      fetcher: async (input) => {
        const path = new URL(String(input)).pathname;
        const requestUrl = new URL(String(input));
        if (path.endsWith("/product/list_product")) {
          const categoryId = Number(requestUrl.searchParams.get("category_id"));
          // Request data is in POST body rather than query string. Use call order:
          // first category is valid, second category behaves like a WAF/HTML response.
          if (categoryId === 50) return jsonResponse([{ ID: "50-1", post_title: "Available product" }]);
          return new Response("<html>request blocked</html>", {
            headers: { "content-type": "text/html" },
          });
        }
        if (path.endsWith("/product/product_detail")) {
          return jsonResponse({
            Product_Name: "Available product",
            Variation: [{
              variation_id: 5001,
              variation_name: "100 Diamonds",
              variation_price: "1.20",
              stock_status: "instock",
            }],
          });
        }
        throw new Error(`Unexpected endpoint: ${path}`);
      },
    });

    const result = await adapter.listProducts({ page: 1, pageSize: 50, includeInactive: true });
    expect(result.total).toBe(1);
    expect(result.products[0]?.id).toBe("50-1");
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings?.[0]).toContain("MooGold category 51");
    expect(result.warnings?.[0]).toContain("non-JSON content");
  });

  test("distinguishes oversized responses from non-JSON responses", async () => {
    await expect(supplierFetchJson(
      async () => new Response("x".repeat(1024 * 1024 + 10)),
      "https://supplier.example/catalog",
      {},
    )).rejects.toMatchObject({ code: "supplier_response_too_large" });

    await expect(supplierFetchJson(
      async () => new Response("<html>blocked</html>", {
        headers: { "content-type": "text/html" },
      }),
      "https://supplier.example/catalog",
      {},
      { context: "MooGold product list" },
    )).rejects.toMatchObject({
      code: "supplier_response_not_json",
      message: "MooGold product list returned non-JSON content (HTTP 200; text/html)",
    });
  });
});
