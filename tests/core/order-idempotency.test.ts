import assert from "node:assert/strict";
// @ts-expect-error Tests run with Bun, while this project intentionally omits Bun's global type package.
import { describe, test } from "bun:test";
import { isMissingOrderIdempotencyTableError } from "../../server/payment/order-idempotency";

describe("order idempotency schema fallback", () => {
  test("recognizes a missing table through a wrapped Drizzle error", () => {
    const cause = new Error("no such table: orderIdempotency");
    const wrapped = new Error("Failed query: select from orderIdempotency", { cause });
    assert.equal(isMissingOrderIdempotencyTableError(wrapped), true);
  });

  test("does not classify unrelated D1 failures as a missing idempotency table", () => {
    assert.equal(isMissingOrderIdempotencyTableError(new Error("D1_ERROR: network timeout")), false);
    assert.equal(isMissingOrderIdempotencyTableError(new Error("no such table: paymentWebhookEvent")), false);
  });
});
