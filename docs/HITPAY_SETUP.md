# HitPay 接入说明（MYR 优先）

本项目的 HitPay 接入使用服务端 Payment Request + Hosted Checkout + 已签名 Webhook。浏览器返回页面不会直接把订单改成已付款。只有 HitPay Webhook 验证通过、订单号/金额/币种/Payment Request ID 都匹配后，才会进入现有付款确认流程。

## 1. HitPay 商户后台准备

先完成 HitPay 商户注册及适用的收款方式开通。在 HitPay Dashboard 获取当前环境的：

- Business API Key
- Webhook Salt

Sandbox 与 Production 的 API Key、Webhook Salt 必须成对使用，不能混用。

**注意：** HitPay 官方方法清单将马来西亚 FPX、DuitNow 和 Touch 'n Go 等本地方式标为不支持 Sandbox。MYR 本地支付需要使用 Production API 凭据做小额真实交易验证；不要期待 Sandbox 能模拟这些方式。

## 2. 在 cffk 后台配置 Provider

进入后台的 **System / Payment Providers**（支付服务商），新增或选择 **HitPay**：

1. Environment：正式收款时选择 Production。
2. Business API Key：填写 HitPay 的 Production Business API Key。
3. Webhook Salt：填写同一 Production 环境的 Webhook Salt。
4. Payment methods：勾选已在 HitPay 商户账户开通的方式。MYR 优先可先选 FPX、DuitNow、Touch 'n Go。
5. 保存配置并启用 HitPay。

API Key 和 Webhook Salt 由后台加密/脱敏表单保存，不要提交到 GitHub、前端代码或聊天记录。切换 Sandbox / Production 时必须同步更换 API Key 和 Webhook Salt。

## 3. 注册 Webhook

在 HitPay Dashboard 打开 **Developers → Webhook Endpoints**，新增 Webhook：

- URL： https://你的正式域名/api/payments/hitpay/notify
- Event： payment_request.completed

请确保正式站点能从公网通过 HTTPS 接收 POST 请求。项目对原始 JSON body 验证 Hitpay-Signature 的 HMAC-SHA256 签名，并要求 Hitpay-Event-Type: completed、Hitpay-Event-Object: payment_request。不要把浏览器的成功跳转当成付款证明。

## 4. 区域、币种与支付方式

前台根据 Cloudflare 的 IP 国家、store_currency Cookie（由现有的 localStorage 货币偏好同步写入）和后台区域设置决定显示方式。后台配置优先级为：

1. 当前区域的允许币种和用户币种偏好；
2. 当前商品在该币种是否有区域价格；
3. 当前区域允许的支付方式及 HitPay 商户端已启用的方法；
4. 若当前币种/方式不可用，按该区域 priceFallback 选择备用价格币种；设成 HIDE 时不提供备用币种。

MY 区域默认加入 hitpay_fpx、hitpay_duitnow、hitpay_touch_n_go。现有数据库保存的 v1 区域设置会在读取时自动补齐这些新方法，不会覆盖旧的费率和其他支付方式。

如果其他区域要在 MYR 备用币种下显示 HitPay，需要管理员同时：
- 将对应 HitPay key 加入该区域的 paymentMethodKeys；
- 将相应支付方式的 regionCodes 扩展到该区域；
- 将该区域 priceFallback 设为 MYR；
- 确保商品有 MYR 价格（或使用默认 MYR 价格）。

HitPay 当前这版适配器只创建 MYR Payment Request；非 MYR 交易会被服务端拒绝，不会错误地把其他币种数字按 MYR 收取。

## 5. 支付方式手续费（顾客承担）

每个支付方式在后台区域结账设置中都有独立的：

- pricingMode: PASS_THROUGH、ADD_PERCENT、ADD_FIXED、ADD_PERCENT_FIXED（百分比 + 固定金额）
- percentBps: 百分比基点，例如 180 = 1.80%
- fixedMinor: 固定附加金额的最小货币单位，例如 MYR 0.40 = 40
- ADD_PERCENT_FIXED：同时计算百分比和固定金额，例如 1.80% + RM0.40
- feeBearer: CUSTOMER 或 MERCHANT

默认 HitPay 本地方式为零附加费（PASS_THROUGH）。管理员可在「系统 / 区域」页面的可视化手续费设置区，为每种方式选择顾客承担或商户承担，并设置百分比、固定金额或两者组合；例如 FPX 可以录入 1.80% + RM0.40（仅作为当前公开费率的参考，实际以你的商户协议/账单为准）。如确认商户协议、当地规则和对应渠道规则允许，再启用顾客承担。HitPay 官方说明无法保证按每笔交易精确转嫁实际网关费，建议按平均客单价估算。若你同时在 HitPay Dashboard 开启了 Pass-the-Fees，请不要再在 cffk 对同一方式重复加价，否则顾客会被重复收取附加费。前台会分别显示各方式最终应付价，所选方式的费用会在下单时由服务器重新计算并保存到订单 paymentFeeCents，不会信任浏览器传入的费率。

不要将银行卡手续费转嫁给顾客。马来西亚卡支付默认由商户承担；区域设置校验也会拒绝任何支付服务商的 MY 卡支付顾客附加费。不要通过改 JSON 绕过此限制。

## 6. 订单、账本、钱包、履约与邮件

HitPay 不会另建独立订单或收入账本。Webhook 确认后会沿用项目当前的付款确认服务：

- 订单状态与收款状态更新；
- 创建现有发票/收据；
- 调用幂等的销售收入记账（acctSale）；
- 使用 HITPAY 网关清算账户作为收款待结算账户；
- 仍由现有网关结算功能记录 HitPay 实际到账、网关手续费及汇兑差额；
- 继续执行 SKU 原本的自动卡密、供应商 API 或手动履约设置；
- 继续写入 ORDER_PAID、DELIVERY_SUCCESS、DELIVERY_FAILED 等现有邮件事件队列。

支付附加费与顾客实收金额会保存在订单及收据快照中；会计销售收入按实际收款金额入账。HitPay 扣除的网关手续费应在网关结算时按 HitPay 对账单录入，不要把顾客支付的附加费直接当成 HitPay 扣费。

## 7. 上线检查

1. 确认正式域名、Payment Provider 的 Production 凭据和 Webhook Salt 对应同一 HitPay 环境。
2. 确认 Webhook Endpoint 已订阅 payment_request.completed。
3. 确认后台区域配置启用了 MYR 和至少一种已开通的 HitPay 本地支付方式。
4. 使用低金额真实订单分别完成 FPX、DuitNow、Touch 'n Go 测试（仅测试实际开通的方式）。
5. 检查订单状态、支付尝试、Webhook 日志、acctSale、HitPay 清算账户、收据和邮件事件。
6. 如 SKU 来源为供应商，检查供应商订单及交付结果；手动 SKU 则确认订单仍进入人工履约队列。

如果支付已在 HitPay 成功但 cffk 仍未确认，先检查 Webhook 日志和订单支付尝试，不要直接重复给顾客充值。必要时先核对 HitPay Payment Request ID，再通过现有人工对账流程处理。
