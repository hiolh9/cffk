import { describe, expect, test } from "bun:test";
import {
  normalizeMooGoldValidationOutcome,
  resolveSupplierBuyerFormJson,
} from "../../server/supplier/validation-result";

describe("shared MooGold validation contract", () => {
  test("a supported SKU with a valid account passes validation", () => {
    expect(normalizeMooGoldValidationOutcome({
      status: "valid",
      username: "Test Player",
      message: "Account has been validated.",
    })).toEqual({
      ok: true,
      skip: false,
      validation: "valid",
      username: "Test Player",
      message: "Account has been validated.",
    });
  });

  test("a SKU that does not support validation is allowed to continue without validation", () => {
    expect(normalizeMooGoldValidationOutcome({
      status: "unsupported",
      message: "Current SKU does not support validation.",
      code: "moogold_api_9001",
    })).toEqual({
      ok: true,
      skip: true,
      validation: "unsupported",
      message: "Current SKU does not support validation.",
      code: "moogold_api_9001",
    });
  });

  test("an explicitly invalid account remains blocked", () => {
    expect(normalizeMooGoldValidationOutcome({
      status: "invalid_account",
      message: "Invalid User ID",
      code: "moogold_validate_rejected",
    })).toEqual({
      ok: false,
      skip: false,
      validation: "invalid_account",
      message: "Invalid User ID",
      code: "moogold_validate_rejected",
    });
  });

  test("an upstream validation API error remains blocked instead of being treated as an invalid account", () => {
    expect(normalizeMooGoldValidationOutcome({
      status: "api_error",
      message: "Validation failed",
      code: "moogold_validate_rejected",
    })).toEqual({
      ok: false,
      skip: false,
      validation: "api_error",
      message: "Validation failed",
      code: "moogold_validate_rejected",
    });
  });
});

describe("shared supplier buyer form precedence", () => {
  const productFields = JSON.stringify({
    fields: [{ key: "User ID", label: "User ID", required: true }],
  });
  const skuFields = JSON.stringify({
    fields: [{ key: "Player ID", label: "Player ID", required: true }],
  });

  test("uses the SKU override when one is configured", () => {
    expect(resolveSupplierBuyerFormJson(skuFields, productFields)).toBe(skuFields);
  });

  test("falls back to product fields when the SKU inherits or has a blank override", () => {
    expect(resolveSupplierBuyerFormJson(null, productFields)).toBe(productFields);
    expect(resolveSupplierBuyerFormJson("   ", productFields)).toBe(productFields);
  });
});
