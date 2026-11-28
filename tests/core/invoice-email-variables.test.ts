// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";
import {
  formatOrderCustomFields,
  formatOrderFulfillmentSummary,
} from "../../server/push/service.ts";

describe("invoice email detail formatting", () => {
  test("renders configured customer field labels and never includes password fields", () => {
    const definition = JSON.stringify({
      version: 1,
      fields: [
        { key: "tiktok_uid", label: "TikTok UID", type: "text" },
        { key: "region", label: "Region", type: "select" },
        { key: "account_password", label: "Account Password", type: "password" },
      ],
    });
    const values = JSON.stringify({
      tiktok_uid: "123456789",
      region: "Malaysia",
      account_password: "must-not-appear",
      unused: "",
    });

    const formatted = formatOrderCustomFields(values, definition);
    expect(formatted).toContain("TikTok UID: 123456789");
    expect(formatted).toContain("Region: Malaysia");
    expect(formatted).not.toContain("must-not-appear");
    expect(formatted).not.toContain("Account Password");
  });

  test("describes an automatic supplier top-up when there is no shipment code", () => {
    const summary = formatOrderFulfillmentSummary({
      fulfillmentSource: "SUPPLIER",
      deliveryType: "SUPPLIER",
      deliveryStatus: "DELIVERED",
      deliveryItems: "暂无发货内容",
    });

    expect(summary).toContain("Automatic supplier API delivery");
    expect(summary).toContain("Successfully delivered");
    expect(summary).toContain("Please check the recipient account");
  });

  test("includes real digital delivery content when a product has it", () => {
    const summary = formatOrderFulfillmentSummary({
      fulfillmentSource: "LOCAL",
      deliveryType: "FIXED_CARD",
      deliveryStatus: "DELIVERED",
      deliveryItems: "CARD-KEY-123",
    });

    expect(summary).toContain("Instant digital delivery");
    expect(summary).toContain("CARD-KEY-123");
  });
});
