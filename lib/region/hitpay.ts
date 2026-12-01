export const HITPAY_REGION_PAYMENT_METHODS = [
  { key: "hitpay_fpx", channel: "fpx", label: "FPX", currency: "MYR" },
  { key: "hitpay_duitnow", channel: "duitnow", label: "DuitNow", currency: "MYR" },
  { key: "hitpay_touch_n_go", channel: "touch_n_go", label: "Touch ’n Go eWallet", currency: "MYR" },
  { key: "hitpay_card", channel: "card", label: "Card", currency: "MYR" },
  { key: "hitpay_grabpay", channel: "grabpay_direct", label: "GrabPay", currency: "MYR" },
  { key: "hitpay_shopee_pay", channel: "shopee_pay", label: "ShopeePay", currency: "MYR" },
] as const;

export type HitpayRegionPaymentMethod = (typeof HITPAY_REGION_PAYMENT_METHODS)[number];
export type HitpayRegionPaymentChannel = HitpayRegionPaymentMethod["channel"];

export function getHitpayRegionMethodByChannel(channel: string) {
  return HITPAY_REGION_PAYMENT_METHODS.find((method) => method.channel === channel);
}

export function getHitpayRegionMethodByKey(key: string) {
  return HITPAY_REGION_PAYMENT_METHODS.find((method) => method.key === key);
}
