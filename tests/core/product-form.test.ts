// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";
import { defaultProductForm, productFormSchema } from "../../pages/@adminPath/catalog/products/product-form";

describe("product editor numeric form fields", () => {
  test("coerces HTML number input strings before validation", () => {
    const result = productFormSchema.safeParse({
      ...defaultProductForm(1),
      name: "Douyin Diamonds",
      description: "<p>Top up</p>",
      sort: "12",
      reviewCount: "25",
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.sort).toBe(12);
      expect(result.data.reviewCount).toBe(25);
    }
  });

  test("continues to reject negative product sort values", () => {
    const result = productFormSchema.safeParse({
      ...defaultProductForm(1),
      name: "Douyin Diamonds",
      description: "<p>Top up</p>",
      sort: "-1",
    });

    expect(result.success).toBe(false);
  });
});
