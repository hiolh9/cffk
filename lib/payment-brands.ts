// 每个付款方式「里面包含什么」集中在这里配置。
// 请按支付后台实际开通的项目增删：页面上列出但实际不能用，用户会在支付页扑空。

export type PaymentBrandId =
  | "apple-pay"
  | "google-pay"
  | "visa"
  | "mastercard"
  | "amex"
  | "fpx"
  | "duitnow"
  | "tng"
  | "grabpay"
  | "shopeepay"
  | "boost"
  | "paynow"
  | "alipay"
  | "wechat-pay";

export const PAYMENT_BRAND_LABELS: Record<PaymentBrandId, string> = {
  "apple-pay": "Apple Pay",
  "google-pay": "Google Pay",
  visa: "Visa",
  mastercard: "Mastercard",
  amex: "Amex",
  fpx: "FPX",
  duitnow: "DuitNow QR",
  tng: "Touch ’n Go",
  grabpay: "GrabPay",
  shopeepay: "ShopeePay",
  boost: "Boost",
  paynow: "PayNow",
  alipay: "Alipay",
  "wechat-pay": "WeChat Pay",
};

type MethodLike = { key: string; name: string; channel?: string | null; provider?: string | null };

const CARD_BRANDS: PaymentBrandId[] = ["apple-pay", "google-pay", "visa", "mastercard"];

// 精确指定：key 就是后台返回的 method.key，写在这里的优先级最高
const OVERRIDES: Record<string, PaymentBrandId[]> = {
  // "你的-method-key": ["apple-pay", "google-pay", "visa", "mastercard", "amex"],
};

// 按 key / channel / name 里的关键词识别，可同时命中多条
const KEYWORD_RULES: { test: RegExp; brands: PaymentBrandId[] }[] = [
  { test: /\bcards?\b|credit|debit|visa|master|apple|google|银行卡|信用卡/, brands: CARD_BRANDS },
  { test: /fpx/, brands: ["fpx"] },
  { test: /duitnow/, brands: ["duitnow"] },
  { test: /touch.{0,3}go|\btng\b/, brands: ["tng"] },
  { test: /grab/, brands: ["grabpay"] },
  { test: /shopee/, brands: ["shopeepay"] },
  { test: /\bboost\b/, brands: ["boost"] },
  { test: /paynow/, brands: ["paynow"] },
  { test: /alipay|支付宝/, brands: ["alipay"] },
  { test: /wxpay|wechat|微信/, brands: ["wechat-pay"] },
];

export function brandsForMethod(method: MethodLike): PaymentBrandId[] {
  const override = OVERRIDES[method.key];
  if (override) return override;

  const text = `${method.key} ${method.channel ?? ""} ${method.name}`.toLowerCase().replace(/[_:-]+/g, " ");
  const matched = KEYWORD_RULES.filter((rule) => rule.test.test(text)).flatMap((rule) => rule.brands);
  if (matched.length) return [...new Set(matched)];

  const provider = String(method.provider ?? "").toUpperCase();
  // HitPay 的通用结账（没有指明具体渠道时）；指明了未识别的渠道则不猜
  const generic = ["", "default", "all", "checkout", "web", "hitpay"].includes(String(method.channel ?? "").toLowerCase());
  if (provider === "HITPAY" && generic) return CARD_BRANDS;
  if (provider === "ALIPAY") return ["alipay"];
  return [];
}

export function hasDeviceWallet(brands: PaymentBrandId[]) {
  return brands.includes("apple-pay") || brands.includes("google-pay");
}
