-- Extend order email template metadata with the invoice and fulfillment variables.
-- The default completion body is replaced only when it still matches the original seed template.
UPDATE `emailTemplate`
SET `templateJson` = json_insert(
  `templateJson`,
  '$.variables[#]', 'sellerName',
  '$.variables[#]', 'siteUrl',
  '$.variables[#]', 'invoiceDate',
  '$.variables[#]', 'productSku',
  '$.variables[#]', 'unitPrice',
  '$.variables[#]', 'invoiceItems',
  '$.variables[#]', 'subtotal',
  '$.variables[#]', 'discountTotal',
  '$.variables[#]', 'taxSummary',
  '$.variables[#]', 'totalAmount',
  '$.variables[#]', 'currency',
  '$.variables[#]', 'paymentMethod',
  '$.variables[#]', 'paymentStatus',
  '$.variables[#]', 'buyerNoteSection',
  '$.variables[#]', 'orderCustomFields'
)
WHERE `scene` = 'ORDER_PAID'
  AND json_valid(`templateJson`)
  AND json_type(`templateJson`, '$.variables') = 'array';

UPDATE `emailTemplate`
SET `templateJson` = json_insert(
  `templateJson`,
  '$.variables[#]', 'sellerName',
  '$.variables[#]', 'siteUrl',
  '$.variables[#]', 'invoiceDate',
  '$.variables[#]', 'productSku',
  '$.variables[#]', 'unitPrice',
  '$.variables[#]', 'invoiceItems',
  '$.variables[#]', 'subtotal',
  '$.variables[#]', 'discountTotal',
  '$.variables[#]', 'taxSummary',
  '$.variables[#]', 'totalAmount',
  '$.variables[#]', 'currency',
  '$.variables[#]', 'paymentMethod',
  '$.variables[#]', 'paymentStatus',
  '$.variables[#]', 'buyerNoteSection',
  '$.variables[#]', 'orderCustomFields',
  '$.variables[#]', 'fulfillmentSummary'
)
WHERE `scene` = 'DELIVERY_SUCCESS'
  AND json_valid(`templateJson`)
  AND json_type(`templateJson`, '$.variables') = 'array';

UPDATE `emailTemplate`
SET `name` = '发票与订单完成通知',
    `templateJson` = json_set(
  `templateJson`,
  '$.subject', '[{{sellerName}}] Order {{orderNo}} completed — {{invoiceNo}}',
  '$.body', 'Your order has been completed successfully.

INVOICE DETAILS
Invoice No: {{invoiceNo}}
Invoice Date: {{invoiceDate}}
Order Number: {{orderNo}}

SELLER DETAILS
Sparkpay Digital Services (202603310655) (PG0596685-T)
Website: {{siteUrl}}
Customer Support: {{supportContact}}

CUSTOMER DETAILS
Customer Email: {{contactEmail}}

PURCHASE DETAILS
{{invoiceItems}}
Subtotal: {{subtotal}}
Discount: {{discountTotal}}
Tax: {{taxSummary}}
TOTAL PAID: {{totalAmount}}
Currency: {{currency}}
Payment Method: {{paymentMethod}}
Payment Status: {{paymentStatus}}

CUSTOMER-PROVIDED DETAILS
{{orderCustomFields}}

Additional Note:
{{buyerNoteSection}}

DIGITAL FULFILLMENT
{{fulfillmentSummary}}

Order Query URL: {{queryUrl}}

This is an auto-generated email.
{{footerText}}'
)
WHERE `scene` = 'DELIVERY_SUCCESS'
  AND json_valid(`templateJson`)
  AND json_extract(`templateJson`, '$.subject') = '[{{siteName}}] 订单 {{orderNo}} 已发货'
  AND json_extract(`templateJson`, '$.body') = '您的订单已完成发货。

订单号：{{orderNo}}
发票号码：{{invoiceNo}}
顾客邮箱：{{contactEmail}}
商品：{{productName}}
数量：{{quantity}}
备注：{{buyerNote}}
发货内容：
{{deliveryItems}}

查询地址：{{queryUrl}}
客服联系方式：{{supportContact}}';
