import { describe, expect, test } from "bun:test";
import { MoogoldAdapter } from "../../server/supplier/providers/moogold";

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
  });
}

describe("MooGold request throttling", () => {
  test("allows at most two concurrent product detail requests", async () => {
    let activeDetails = 0;
    let maxActiveDetails = 0;
    const adapter = new MoogoldAdapter({
      baseUrl: "https://moogold-throttle.example",
      partnerId: "partner-throttle",
      secretKey: "secret-key",
      categoryIds: [50],
      currency: "USD",
      currencyDecimals: 2,
      fetcher: async (input) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith("/product/list_product")) {
          return jsonResponse([
            { ID: "101", post_title: "Product 101" },
            { ID: "102", post_title: "Product 102" },
            { ID: "103", post_title: "Product 103" },
          ]);
        }
        if (path.endsWith("/product/product_detail")) {
          activeDetails += 1;
          maxActiveDetails = Math.max(maxActiveDetails, activeDetails);
          await new Promise((resolve) => setTimeout(resolve, 900));
          activeDetails -= 1;
          return jsonResponse({
            Product_Name: "Product",
            Variation: [{
              variation_id: 1001,
              variation_name: "100 units",
              variation_price: "1.00",
              stock_status: "instock",
            }],
          });
        }
        throw new Error(`Unexpected endpoint: ${path}`);
      },
    });

    const result = await adapter.listProducts({
      page: 1,
      pageSize: 50,
      includeInactive: true,
    });

    expect(result.products).toHaveLength(3);
    expect(result.products.every((product) => product.skus.length === 1)).toBe(true);
    expect(maxActiveDetails).toBe(2);
  });
});
