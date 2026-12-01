// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, expect, test } from "bun:test";
import { canSafelyStopSupplierOrderForManualFulfilment } from "../../server/order/fulfillment-mode";

describe("safe manual fulfilment override", () => {
  test("allows an untouched pending supplier task to be stopped", () => {
    expect(canSafelyStopSupplierOrderForManualFulfilment({
      state: "pending",
      upstreamOrderId: null,
      submittedAt: null,
    })).toBe(true);
  });

  test("allows a terminal failed task with an upstream order only after explicit supplier terminal confirmation", () => {
    expect(canSafelyStopSupplierOrderForManualFulfilment({
      state: "failed",
      upstreamOrderId: null,
      submittedAt: 1,
    })).toBe(true);
    expect(canSafelyStopSupplierOrderForManualFulfilment({
      state: "failed",
      upstreamOrderId: "up-123",
      submittedAt: 1,
      lastErrorCode: "supplier_upstream_order_terminal:Cancelled",
    })).toBe(true);
    expect(canSafelyStopSupplierOrderForManualFulfilment({
      state: "failed",
      upstreamOrderId: "up-123",
      submittedAt: 1,
      lastErrorCode: "supplier_account_source_mismatch",
    })).toBe(false);
    expect(canSafelyStopSupplierOrderForManualFulfilment({
      state: "failed",
      upstreamOrderId: "up-123",
      submittedAt: 1,
      lastErrorCode: "moogold_api_421",
    })).toBe(false);
  });

  test("blocks tasks that may already have been submitted to the supplier", () => {
    for (const state of ["submitting", "processing", "uncertain", "supplied", "refunded"]) {
      expect(canSafelyStopSupplierOrderForManualFulfilment({
        state,
        upstreamOrderId: null,
        submittedAt: null,
      })).toBe(false);
    }
    expect(canSafelyStopSupplierOrderForManualFulfilment({
      state: "pending",
      upstreamOrderId: null,
      submittedAt: 1,
    })).toBe(false);
  });
});
