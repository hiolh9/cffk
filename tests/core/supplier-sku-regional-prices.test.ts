// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";
import { parseRegionalPricesJson } from "../../lib/currency";
import { normalizeRegionalPricesInput } from "../../server/catalog/admin.telefunc";

describe("supplier SKU regional price persistence", () => {
  test("normalizes USD and other regional prices to stored minor units", () => {
    const saved = normalizeRegionalPricesInput({
      USD: "18.75",
      SGD: "20.00",
      AUD: "21.50",
      JPY: "1200",
    });

    expect(saved).toBe(JSON.stringify({
      USD: 1875,
      SGD: 2000,
      AUD: 2150,
      JPY: 1200,
    }));
    expect(parseRegionalPricesJson(saved)).toEqual({
      USD: 1875,
      SGD: 2000,
      AUD: 2150,
      JPY: 1200,
    });
  });

  test("returns null when all regional overrides are intentionally cleared", () => {
    expect(normalizeRegionalPricesInput({
      USD: "",
      SGD: "",
      AUD: "",
      JPY: "",
    })).toBeNull();
  });
});
