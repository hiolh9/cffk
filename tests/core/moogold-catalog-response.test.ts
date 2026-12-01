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
    const adapter = new MoogoldAdapter({
      baseUrl: "https://moogold.example",
      partnerId: "partner-large-response",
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
  });

  test("continues with available categories and returns a warning for a non-JSON category", async () => {
    let listCall = 0;
    const adapter = new MoogoldAdapter({
      baseUrl: "https://moogold.example",
      partnerId: "partner-partial-category",
      secretKey: "secret-key",
      categoryIds: [50, 51],
      currency: "USD",
      currencyDecimals: 2,
      fetcher: async (input) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith("/product/list_product")) {
          listCall += 1;
          // First category is valid, second category behaves like a WAF/HTML response.
          if (listCall === 1) return jsonResponse([{ ID: "50-1", post_title: "Available product" }]);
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

  test("distinguishes timeout and network failures from generic uncertain outcomes", async () => {
    await expect(supplierFetchJson(
      async () => { throw new DOMException("deadline exceeded", "TimeoutError"); },
      "https://supplier.example/catalog",
      {},
      { context: "MooGold product detail" },
    )).rejects.toMatchObject({
      code: "supplier_request_timeout",
      message: "MooGold product detail timed out after 30 seconds",
    });

    await expect(supplierFetchJson(
      async () => { throw new TypeError("connection reset"); },
      "https://supplier.example/catalog",
      {},
      { context: "MooGold product detail" },
    )).rejects.toMatchObject({
      code: "supplier_network_error",
      message: "MooGold product detail network request failed (TypeError)",
    });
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


describe("MooGold Partner Order ID reconciliation", () => {
  test("recovers a completed order by the original partnerOrderId when no upstream order ID was saved", async () => {
    let requestedPayload: Record<string, unknown> | null = null;
    let requestedPath = "";
    const requestNo = "cffk-812-1764550000000";
    const adapter = new MoogoldAdapter({
      baseUrl: "https://moogold.example",
      partnerId: "partner-reconcile",
      secretKey: "secret-key",
      currency: "USD",
      currencyDecimals: 2,
      fetcher: async (input, init) => {
        requestedPath = new URL(String(input)).pathname;
        requestedPayload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return jsonResponse({
          order_id: 952272,
          partner_order_id: requestNo,
          order_status: "completed",
          card: "PIN-RECOVERED-123",
        });
      },
    });

    const result = await adapter.reconcileOrder({
      upstreamOrderId: null,
      skuId: "sku-60",
      quantity: 1,
      requestNo,
      callbackUrl: "",
      traceId: requestNo,
    });

    expect(requestedPath).toBe("/wp-json/v1/api/order/order_detail_partner_id");
    expect(requestedPayload).toMatchObject({
      path: "order/order_detail_partner_id",
      partner_order_id: requestNo,
    });
    expect(result).toEqual({
      status: "supplied",
      upstreamOrderId: "952272",
      cards: ["PIN-RECOVERED-123"],
    });
  });

  test("keeps a Partner Order ID lookup miss uncertain and never calls create_order", async () => {
    const requestedPaths: string[] = [];
    const requestNo = "cffk-813-1764550000000";
    const adapter = new MoogoldAdapter({
      baseUrl: "https://moogold.example",
      partnerId: "partner-reconcile-miss",
      secretKey: "secret-key",
      currency: "USD",
      currencyDecimals: 2,
      fetcher: async (input) => {
        const url = new URL(String(input));
        requestedPaths.push(url.pathname);
        return jsonResponse({ err_code: "421", err_message: "Partner Order ID not found" });
      },
    });

    const result = await adapter.reconcileOrder({
      upstreamOrderId: null,
      skuId: "sku-60",
      quantity: 1,
      requestNo,
      callbackUrl: "",
      traceId: requestNo,
    });

    expect(result).toEqual({
      status: "uncertain",
      upstreamOrderId: null,
      errorCode: "moogold_api_421",
    });
    expect(requestedPaths).toEqual(["/wp-json/v1/api/order/order_detail_partner_id"]);
    expect(requestedPaths).not.toContain("/wp-json/v1/api/order/create_order");
  });

  test("continues to use order_detail when a MooGold order ID is already known", async () => {
    let requestedPath = "";
    const adapter = new MoogoldAdapter({
      baseUrl: "https://moogold.example",
      partnerId: "partner-reconcile-known",
      secretKey: "secret-key",
      currency: "USD",
      currencyDecimals: 2,
      fetcher: async (input) => {
        requestedPath = new URL(String(input)).pathname;
        return jsonResponse({ order_id: 952273, order_status: "processing" });
      },
    });

    const result = await adapter.reconcileOrder({
      upstreamOrderId: "952273",
      skuId: "sku-60",
      quantity: 1,
      requestNo: "cffk-814",
      callbackUrl: "",
      traceId: "cffk-814",
    });

    expect(requestedPath).toBe("/wp-json/v1/api/order/order_detail");
    expect(result).toEqual({ status: "processing", upstreamOrderId: "952273" });
  });
});
