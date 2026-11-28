-- Expose invoiceNo in the existing order email templates without overwriting custom templates.
UPDATE `emailTemplate`
SET `templateJson` = json_set(
  `templateJson`,
  '$.body',
  replace(
    json_extract(`templateJson`, '$.body'),
    '订单号：{{orderNo}}' || char(10) || '顾客邮箱',
    '订单号：{{orderNo}}' || char(10) || '发票号码：{{invoiceNo}}' || char(10) || '顾客邮箱'
  ),
  '$.variables',
  json_insert(COALESCE(json_extract(`templateJson`, '$.variables'), '[]'), '$[#]', 'invoiceNo')
)
WHERE `scene` IN ('ORDER_PAID', 'DELIVERY_SUCCESS', 'DELIVERY_FAILED')
  AND json_valid(`templateJson`)
  AND instr(COALESCE(json_extract(`templateJson`, '$.body'), ''), '{{invoiceNo}}') = 0
  AND instr(COALESCE(json_extract(`templateJson`, '$.body'), ''), '订单号：{{orderNo}}' || char(10) || '顾客邮箱') > 0;

UPDATE `emailTemplate`
SET `templateJson` = json_set(
  `templateJson`,
  '$.body',
  replace(
    json_extract(`templateJson`, '$.body'),
    '订单号：{{orderNo}}' || char(10) || '商品',
    '订单号：{{orderNo}}' || char(10) || '发票号码：{{invoiceNo}}' || char(10) || '商品'
  ),
  '$.variables',
  json_insert(COALESCE(json_extract(`templateJson`, '$.variables'), '[]'), '$[#]', 'invoiceNo')
)
WHERE `scene` = 'PAYMENT_EXCEPTION'
  AND json_valid(`templateJson`)
  AND instr(COALESCE(json_extract(`templateJson`, '$.body'), ''), '{{invoiceNo}}') = 0
  AND instr(COALESCE(json_extract(`templateJson`, '$.body'), ''), '订单号：{{orderNo}}' || char(10) || '商品') > 0;
