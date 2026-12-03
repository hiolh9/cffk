import { DEFAULT_STORE_CURRENCY, parseRegionalPricesJson, type StoreCurrency } from "./index";

/** Prefer a SKU with an explicit regional price; never converts the MYR base price. */
export function prioritizeSkusForCurrency<T extends { regionalPricesJson?: string | null }>(
  skus: readonly T[],
  preferredCurrency: StoreCurrency,
): T[] {
  const ordered = [...skus];
  if (preferredCurrency === DEFAULT_STORE_CURRENCY) return ordered;
  const index = ordered.findIndex((sku) =>
    typeof parseRegionalPricesJson(sku.regionalPricesJson)[preferredCurrency] === "number",
  );
  if (index <= 0) return ordered;
  const [preferred] = ordered.splice(index, 1);
  ordered.unshift(preferred!);
  return ordered;
}
