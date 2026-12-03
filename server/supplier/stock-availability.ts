import type { SupplierSku } from "./providers/types";

export type SupplierSkuAvailabilityFailure =
  | "SUPPLIER_SKU_UNAVAILABLE"
  | "SUPPLIER_STOCK_NOT_ENOUGH";

/** Customer currency is deliberately absent: MYR and USD use the same supplier inventory. */
export function getSupplierSkuAvailabilityFailure(
  sku: Pick<SupplierSku, "active" | "stockQuantity">,
  quantity: number,
): SupplierSkuAvailabilityFailure | null {
  if (!sku.active) return "SUPPLIER_SKU_UNAVAILABLE";
  if (!Number.isSafeInteger(quantity) || quantity < 1) return "SUPPLIER_STOCK_NOT_ENOUGH";
  if (!Number.isSafeInteger(sku.stockQuantity) || sku.stockQuantity < quantity) return "SUPPLIER_STOCK_NOT_ENOUGH";
  return null;
}
