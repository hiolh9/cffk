// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";
import { getSupplierSkuAvailabilityFailure } from "../../server/supplier/stock-availability";

describe("supplier stock gate before customer payment", () => {
  for (const currency of ["MYR", "USD"] as const) {
    test(`applies the same supplier inventory rule to ${currency} checkout`, () => {
      expect(getSupplierSkuAvailabilityFailure({ active: true, stockQuantity: 1 }, 1)).toBeNull();
      expect(getSupplierSkuAvailabilityFailure({ active: true, stockQuantity: 1 }, 2)).toBe("SUPPLIER_STOCK_NOT_ENOUGH");
      expect(getSupplierSkuAvailabilityFailure({ active: false, stockQuantity: 0 }, 1)).toBe("SUPPLIER_SKU_UNAVAILABLE");
    });
  }
  test("fails closed for invalid quantities and supplier stock numbers", () => {
    expect(getSupplierSkuAvailabilityFailure({ active: true, stockQuantity: 1 }, 0)).toBe("SUPPLIER_STOCK_NOT_ENOUGH");
    expect(getSupplierSkuAvailabilityFailure({ active: true, stockQuantity: Number.NaN }, 1)).toBe("SUPPLIER_STOCK_NOT_ENOUGH");
  });
});
