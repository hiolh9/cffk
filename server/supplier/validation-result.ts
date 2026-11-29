import type { MoogoldAdapter } from "@/server/supplier/providers/moogold";

export type MooGoldValidationOutcome = Awaited<ReturnType<MoogoldAdapter["validateAccount"]>>;

/**
 * Normalize MooGold's discriminated validation status into the same
 * checkout/admin contract. Unsupported validation is a successful skip;
 * explicit invalid-account and API failures remain blocking failures.
 */
export function normalizeMooGoldValidationOutcome(result: MooGoldValidationOutcome) {
  switch (result.status) {
    case "valid":
      return {
        ok: true as const,
        skip: false as const,
        validation: "valid" as const,
        username: result.username,
        message: result.message,
      };
    case "unsupported":
      return {
        ok: true as const,
        skip: true as const,
        validation: "unsupported" as const,
        message: result.message,
        code: result.code,
      };
    case "invalid_account":
    case "api_error":
      return {
        ok: false as const,
        skip: false as const,
        validation: result.status,
        message: result.message,
        code: result.code,
      };
  }
}

/** SKU-specific buyer fields override the product-level defaults. */
export function resolveSupplierBuyerFormJson(
  skuBuyerFormJson: string | null | undefined,
  productBuyerFormJson: string | null | undefined,
) {
  return skuBuyerFormJson?.trim() ? skuBuyerFormJson : productBuyerFormJson ?? null;
}
