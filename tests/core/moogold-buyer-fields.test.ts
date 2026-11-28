// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";
import { MoogoldAdapter } from "../../server/supplier/providers/moogold";
import { mapBuyerFormValuesToSupplier, parseBuyerFormJson, serializeBuyerForm } from "../../lib/buyer-form";

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

describe("MooGold buyer fields", () => {
  test("detects User ID and Server select options from Server List", async () => {
    const paths: string[] = [];
    const adapter = new MoogoldAdapter({
      baseUrl: "https://moogold.com",
      partnerId: "partner",
      secretKey: "secret",
      currency: "USD",
      currencyDecimals: 2,
      fetcher: async (input) => {
        const path = new URL(String(input)).pathname;
        paths.push(path);
        if (path.endsWith("/product/product_detail")) {
          return jsonResponse({
            Product_Name: "Demo Game",
            Variation: [{ variation_name: "100 Diamonds", variation_id: 12345, variation_price: "1.00", stock_status: "instock" }],
          });
        }
        if (path.endsWith("/product/server_list")) {
          return jsonResponse({ "MiskaTown (NA)": "500001", "SandCastle (NA)": "500002" });
        }
        throw new Error("Unexpected MooGold path: " + path);
      },
    });

    const product = await adapter.getProduct("37007", 50);
    expect(paths).toEqual([
      "/wp-json/v1/api/product/product_detail",
      "/wp-json/v1/api/product/server_list",
    ]);
    expect(product.buyerFields).toEqual([
      expect.objectContaining({ key: "user_id", supplierKey: "User ID", required: true }),
      expect.objectContaining({
        key: "server",
        supplierKey: "Server",
        type: "select",
        required: true,
        options: [
          { label: "MiskaTown (NA)", value: "500001" },
          { label: "SandCastle (NA)", value: "500002" },
        ],
      }),
    ]);
  });

  test("sends mapped buyer fields in create_order", async () => {
    let payload: Record<string, unknown> | undefined;
    const adapter = new MoogoldAdapter({
      baseUrl: "https://moogold.com",
      partnerId: "partner",
      secretKey: "secret",
      currency: "USD",
      currencyDecimals: 2,
      fetcher: async (_input, init) => {
        payload = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return jsonResponse({ status: "processing", order_id: 98765 });
      },
    });

    await expect(adapter.submitOrder({
      skuId: "12345",
      quantity: 1,
      requestNo: "cffk-test-1",
      callbackUrl: "",
      traceId: "cffk-test-1",
      purchaseContext: { code: "50", widget: { category: "50" } },
      fields: { "User ID": "123456", Server: "500001" },
    })).resolves.toMatchObject({ status: "processing", upstreamOrderId: "98765" });

    expect(payload?.data).toMatchObject({
      category: 50,
      "product-id": 12345,
      quantity: 1,
      "User ID": "123456",
      Server: "500001",
    });
  });

  test("maps internal buyer field keys to upstream API names", () => {
    const definition = parseBuyerFormJson(serializeBuyerForm([
      { key: "user_id", label: "User ID", supplierKey: "User ID", required: true },
      { key: "server", label: "Server", supplierKey: "Server", passToSupplier: true },
      { key: "contact_email", label: "Contact email", passToSupplier: false },
    ]));
    expect(mapBuyerFormValuesToSupplier(definition, {
      user_id: "123456",
      server: "500001",
      contact_email: "buyer@example.com",
    })).toEqual({ "User ID": "123456", Server: "500001" });
  });
});
