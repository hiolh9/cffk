/**
 * Admin-only quantity policy for bank-transfer orders.
 * Manual fulfilment is not constrained by the public/API SKU maxBuy setting,
 * but it still has a hard ceiling to protect against accidental huge orders.
 */
export const MANUAL_BANK_ORDER_MAX_QUANTITY = 1000;

export function isManualBankOrderQuantityAllowed(input: {
  quantity: number;
  minBuy: number;
  maxBuy: number;
  fulfillmentMode: "AUTO" | "MANUAL";
}): boolean {
  if (!Number.isSafeInteger(input.quantity) || input.quantity < 1) return false;
  if (input.fulfillmentMode === "MANUAL") {
    return input.quantity <= MANUAL_BANK_ORDER_MAX_QUANTITY;
  }
  return input.quantity >= input.minBuy && input.quantity <= input.maxBuy;
}
