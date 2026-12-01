import { describe, expect, test } from "bun:test";
import { MoogoldAdapter } from "../../server/supplier/providers/moogold";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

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

  test("marks an explicitly cancelled known MooGold upstream order as terminal", async () => {
    const adapter = new MoogoldAdapter({
      baseUrl: "https://moogold.example",
      partnerId: "partner-reconcile-cancelled",
      secretKey: "secret-key",
      currency: "USD",
      currencyDecimals: 2,
      fetcher: async () => jsonResponse({
        order_id: 952274,
        order_status: "cancelled",
        message: "Order cancelled by supplier support",
      }),
    });

    const result = await adapter.reconcileOrder({
      upstreamOrderId: "952274",
      skuId: "sku-60",
      quantity: 1,
      requestNo: "cffk-815",
      callbackUrl: "",
      traceId: "cffk-815",
    });

    expect(result).toEqual({
      status: "definitively_failed",
      errorCode: "supplier_upstream_order_terminal:Order cancelled by supplier support",
    });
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
