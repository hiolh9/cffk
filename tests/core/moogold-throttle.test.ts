import { describe, expect, test } from "bun:test";
import { MoogoldAdapter } from "../../server/supplier/providers/moogold";

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
  });
}

describe("MooGold request throttling", () => {
  test("serializes product detail calls instead of sending four requests concurrently", async () => {
    let activeDetails = 0;
    let maxActiveDetails = 0;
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
          return jsonResponse([
            { ID: "101", post_title: "Product 101" },
            { ID: "102", post_title: "Product 102" },
          ]);
        }
        if (path.endsWith("/product/product_detail")) {
          activeDetails += 1;
          maxActiveDetails = Math.max(maxActiveDetails, activeDetails);
          await new Promise((resolve) => setTimeout(resolve, 30));
          activeDetails -= 1;
          const body = {
            Product_Name: "Product",
            Variation: [{
              variation_id: 1001,
              variation_name: "100 units",
              variation_price: "1.00",
              stock_status: "instock",
            }],
          };
          return jsonResponse(body);
        }
        throw new Error(`Unexpected endpoint: ${path}`);
      },
    });

    const result = await adapter.listProducts({
      page: 1,
      pageSize: 50,
      includeInactive: true,
    });

    expect(result.products).toHaveLength(2);
    expect(result.products.every((product) => product.skus.length === 1)).toBe(true);
    expect(maxActiveDetails).toBe(1);
  });
});
