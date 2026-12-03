// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";
import { prioritizeSkusForCurrency } from "../../lib/currency/sku-price-priority";

describe("regional SKU price ordering", () => {
  const skus = [
    { id: 1, regionalPricesJson: null },
    { id: 2, regionalPricesJson: JSON.stringify({ USD: 1250 }) },
    { id: 3, regionalPricesJson: JSON.stringify({ SGD: 1700 }) },
  ];
  test("keeps MYR order unchanged", () => {
    expect(prioritizeSkusForCurrency(skus, "MYR").map((sku) => sku.id)).toEqual([1, 2, 3]);
  });
  test("puts a configured USD SKU first without converting other SKUs", () => {
    expect(prioritizeSkusForCurrency(skus, "USD").map((sku) => sku.id)).toEqual([2, 1, 3]);
  });
  test("keeps original order when no requested regional price exists", () => {
    expect(prioritizeSkusForCurrency(skus, "AUD").map((sku) => sku.id)).toEqual([1, 2, 3]);
  });
});
