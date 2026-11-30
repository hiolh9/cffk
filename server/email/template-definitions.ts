import type { PushScene } from "@/server/push/types";

export type EmailTemplateDefinition = {
  scene: PushScene;
  title: string;
  description: string;
  variables: Array<{ key: string; label: string; example: string }>;
};

export const emailTemplateDefinitions: readonly EmailTemplateDefinition[] = [
  {
    scene: "TEST",
    title: "测试消息",
    description: "管理员从各通道配置页发送测试消息时使用。",
    variables: [
      { key: "siteName", label: "站点名称", example: "CFFK" },
      { key: "sentAt", label: "发送时间", example: "2026年8月8日 12:00" },
      { key: "customContent", label: "测试内容", example: "这是一条测试消息。" },
    ],
  },
  {
    scene: "EMAIL_VERIFICATION",
    title: "邮箱验证",
    description: "注册、登录或修改邮箱时发送验证链接。",
    variables: [
      { key: "siteName", label: "站点名称", example: "CFFK" },
      { key: "actionUrl", label: "验证地址", example: "https://example.com/api/auth/verify-email?token=..." },
    ],
  },
  {
    scene: "PASSWORD_RESET",
    title: "密码重置",
    description: "用户申请重置密码时发送操作链接。",
    variables: [
      { key: "siteName", label: "站点名称", example: "CFFK" },
      { key: "actionUrl", label: "重置地址", example: "https://example.com/api/auth/reset-password/token?callbackURL=..." },
    ],
  },
  {
    scene: "GUEST_ORDER_RECOVERY",
    title: "游客订单找回",
    description: "游客找回订单时发送一次性验证码。",
    variables: [
      { key: "code", label: "验证码", example: "123456" },
      { key: "expiresMinutes", label: "有效分钟数", example: "10" },
    ],
  },
  {
    scene: "ORDER_PAID",
    title: "付款确认与 Invoice + Receipt",
    description: "收到款项后立即发送发票及收款收据，不等待商品履约。",
    variables: [
      { key: "siteName", label: "站点名称", example: "Sparkpay" },
      { key: "sellerName", label: "商家名称", example: "Sparkpay Digital Services" },
      { key: "siteUrl", label: "商家网站", example: "https://sparkpay.my/" },
      { key: "orderNo", label: "订单号", example: "CFFK202608080001" },
      { key: "invoiceNo", label: "发票号码", example: "INV-2026-000123" },
      { key: "invoiceDate", label: "发票日期", example: "30 Nov 2026, 03:05 PM" },
      { key: "receiptNo", label: "收据号码", example: "RCP-2026-000123" },
      { key: "receiptDate", label: "收据日期", example: "30 Nov 2026, 03:05 PM" },
      { key: "paymentReference", label: "付款交易参考", example: "FPX123456789" },
      { key: "invoiceDetails", label: "发票完整摘要", example: "Invoice No: INV-2026-000123" },
      { key: "receiptDetails", label: "收据完整摘要", example: "Receipt No: RCP-2026-000123" },
      { key: "contactEmail", label: "顾客邮箱", example: "buyer@example.com" },
      { key: "productName", label: "商品名称", example: "TikTok Diamonds" },
      { key: "productSku", label: "商品规格", example: "100 Diamonds" },
      { key: "quantity", label: "购买数量", example: "1" },
      { key: "unitPrice", label: "单价", example: "RM 10.00" },
      { key: "invoiceItems", label: "发票商品明细", example: "Product: TikTok Diamonds\\nQuantity: 1\\nUnit Price: RM 10.00" },
      { key: "subtotal", label: "小计", example: "RM 10.00" },
      { key: "discountTotal", label: "折扣", example: "RM 0.00" },
      { key: "taxSummary", label: "税务摘要", example: "No separate tax amount recorded for this order." },
      { key: "totalAmount", label: "实收总额", example: "RM 10.00" },
      { key: "currency", label: "币种", example: "MYR" },
      { key: "paymentMethod", label: "付款方式", example: "FPX" },
      { key: "paymentStatus", label: "付款状态", example: "Paid" },
      { key: "amount", label: "订单金额", example: "RM 10.00" },
      { key: "buyerNote", label: "买家备注", example: "Please process my order." },
      { key: "buyerNoteSection", label: "额外备注区块", example: "No additional note." },
      { key: "orderCustomFields", label: "客户提交的商品资料", example: "TikTok UID: 123456789" },
      { key: "queryUrl", label: "订单查询地址", example: "https://example.com/order?orderNo=CFFK202608080001" },
      { key: "footerText", label: "页脚文本", example: "Thank you for your purchase." },
      { key: "supportContact", label: "客服联系方式", example: "support@sparkpay.my" },
    ],
  },
  {
    scene: "DELIVERY_SUCCESS",
    title: "订单履约完成通知",
    description: "商品完成自动或人工履约后发送；Invoice 与 Receipt 已在付款成功时发送。",
    variables: [
      { key: "siteName", label: "站点名称", example: "Sparkpay" },
      { key: "sellerName", label: "商家名称", example: "Sparkpay Digital Services" },
      { key: "siteUrl", label: "商家网站", example: "https://sparkpay.my/" },
      { key: "orderNo", label: "订单号", example: "CFFK202608080001" },
      { key: "invoiceNo", label: "发票号码", example: "INV-2026-000123" },
      { key: "invoiceDate", label: "发票日期", example: "28 Nov 2026, 03:05 PM" },
      { key: "contactEmail", label: "顾客邮箱", example: "buyer@example.com" },
      { key: "productName", label: "商品名称", example: "TikTok Diamonds" },
      { key: "productSku", label: "商品规格", example: "100 Diamonds" },
      { key: "quantity", label: "购买数量", example: "1" },
      { key: "unitPrice", label: "单价", example: "RM 10.00" },
      { key: "invoiceItems", label: "发票商品明细", example: "Product: TikTok Diamonds\\nQuantity: 1\\nUnit Price: RM 10.00" },
      { key: "subtotal", label: "小计", example: "RM 10.00" },
      { key: "discountTotal", label: "折扣", example: "RM 0.00" },
      { key: "taxSummary", label: "税务摘要", example: "No separate tax amount recorded for this order." },
      { key: "totalAmount", label: "实收总额", example: "RM 10.00" },
      { key: "currency", label: "币种", example: "MYR" },
      { key: "paymentMethod", label: "付款方式", example: "FPX" },
      { key: "paymentStatus", label: "付款状态", example: "Paid" },
      { key: "amount", label: "订单金额", example: "RM 10.00" },
      { key: "buyerNote", label: "买家备注", example: "Please process my order." },
      { key: "buyerNoteSection", label: "额外备注区块", example: "No additional note." },
      { key: "orderCustomFields", label: "客户提交的商品资料", example: "TikTok UID: 123456789" },
      { key: "queryUrl", label: "订单查询地址", example: "https://example.com/order?orderNo=CFFK202608080001" },
      { key: "footerText", label: "页脚文本", example: "Thank you for your purchase." },
      { key: "supportContact", label: "客服联系方式", example: "support@sparkpay.my" },
      { key: "deliveryItems", label: "旧版发货内容兼容变量", example: "CARD-KEY-123456" },
      { key: "fulfillmentSummary", label: "履约方式与状态摘要", example: "Fulfillment Method: Automatic supplier API delivery\\nFulfillment Status: Successfully delivered" },
    ],
  },
  {
    scene: "DELIVERY_FAILED",
    title: "订单发货失败",
    description: "订单发货失败、需要处理时发送给管理员。",
    variables: [
      { key: "siteName", label: "站点名称", example: "CFFK" },
      { key: "orderNo", label: "订单号", example: "CFFK202608080001" },
      { key: "invoiceNo", label: "发票号码", example: "INV-2026-000123" },
      { key: "contactEmail", label: "顾客邮箱", example: "buyer@example.com" },
      { key: "productName", label: "商品名称", example: "示例商品" },
      { key: "buyerNote", label: "买家备注", example: "请尽快发货。" },
      { key: "quantity", label: "购买数量", example: "1" },
      { key: "amount", label: "订单金额", example: "¥12.00" },
      { key: "errorMessage", label: "失败原因", example: "库存不足，请人工处理。" },
      { key: "queryUrl", label: "订单查询地址", example: "https://example.com/order?orderNo=CFFK202608080001" },
      { key: "footerText", label: "页脚文本", example: "请及时处理此订单。" },
      { key: "supportContact", label: "客服联系方式", example: "support@example.com" },
    ],
  },
  {
    scene: "PAYMENT_EXCEPTION",
    title: "订单支付异常",
    description: "订单关闭后到账或收到重复付款时发送给管理员。",
    variables: [
      { key: "siteName", label: "站点名称", example: "CFFK" },
      { key: "orderNo", label: "订单号", example: "CFFK202608080001" },
      { key: "invoiceNo", label: "发票号码", example: "INV-2026-000123" },
      { key: "contactEmail", label: "顾客邮箱", example: "buyer@example.com" },
      { key: "productName", label: "商品名称", example: "示例商品" },
      { key: "quantity", label: "购买数量", example: "1" },
      { key: "amount", label: "订单金额", example: "¥12.00" },
      { key: "errorMessage", label: "异常原因", example: "订单关闭后收到付款，请人工退款或处理。" },
      { key: "queryUrl", label: "订单查询地址", example: "https://example.com/order?orderNo=CFFK202608080001" },
      { key: "footerText", label: "页脚文本", example: "请及时核对支付流水。" },
      { key: "supportContact", label: "客服联系方式", example: "support@example.com" },
    ],
  },
];

export function getEmailTemplateDefinition(scene: PushScene) {
  const definition = emailTemplateDefinitions.find((item) => item.scene === scene);
  if (!definition) throw new Error("EMAIL_TEMPLATE_SCENE_INVALID");
  return definition;
}
