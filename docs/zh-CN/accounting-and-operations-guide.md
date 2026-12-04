# Sparkpay 记账与日常操作手册（中文）

> 适用范围：Sparkpay Digital Services（马来西亚 Enterprise / sole proprietorship）当前 MooGold Douyin Diamonds 业务，以及 PR #55 中的 Paymegate → SideShift → MooGold 充值链路。本文说明系统目前设计的记账口径和操作流程，不代替会计师或税务顾问对 SST、所得税、数字资产估值及凭证要求的确认。

## 0. 先理解系统边界

系统采用 MYR 作为总账本位币。数字资产另外按「资产 + 网络 + 钱包地址」分户记录数量及 MYR 账面价值；数字资产的数量账与 MYR 双重分录账必须同时核对。

目前自动化不是完全无人值守的闭环：

1. Paymegate EVM 到账：由链上扫描器核验交易、收款地址、网络、Token 合约及确认数后入账。
2. SideShift：使用固定报价，把 EVM 稳定币换成 USDT（TRON），并发送到 MooGold 为该次 reload 生成的一次性地址。
3. TRON 到账：系统通过 TronGrid 核验精确交易、USDT 合约、金额和 MooGold 一次性地址。核验通过后自动记录供应商预付款。
4. MooGold 内部余额：链上转账成功不等于 MooGold 内部 MYR 钱包已入账。管理员仍须检查 MooGold 订单/充值历史和余额，并确认余额同步；确认前系统会阻止下一次自动补款。
5. Turnkey 自动签名及 MooGold 自动补款默认关闭。必须由账户持有人自行配置凭证、独立限制签名权限并完成低金额实测；不得把 MetaMask 助记词或私钥放进 Cloudflare。

因此，系统可自动核验和记账已验证的链上付款，但 MooGold 内部入账、异常订单恢复和首次上线验收仍需要人工处理。

## 1. 主要会计科目及含义

| 科目/账户 | 用途 | 是否直接影响当期利润 |
| --- | --- | --- |
| Bank（银行） | Sparkpay 实际银行账户 | 资产 |
| Gateway Clearing（网关待结算） | 已收客户款但尚未提现到银行的网关余额 | 资产/清算 |
| Digital Asset（数字资产） | Paymegate / MetaMask / Luno 等按币种和网络分别建账 | 资产 |
| Supplier Prepaid（供应商预付款） | 已付给 MooGold、尚未被订单消耗的预存余额 | 资产，不是充值当下的费用 |
| Owner Current / Owner Clearing（业主往来） | 业主代垫、应偿还业主或业主与企业之间往来 | 负债/往来 |
| Sales Revenue（销售收入） | 已确认的商品销售收入 | 收入 |
| COGS（销售成本） | 已完成订单实际消耗的供应商成本 | 费用 |
| Gateway Fee / Payment Fee（网关/支付费用） | 支付手续费、链上 Gas 等符合该科目定义的费用 | 费用 |
| FX Gain / FX Loss（汇兑损益） | 数字资产处置或兑换产生的已实现差额 | 损益 |

**重要原则：**
- 给 MooGold 充值是「资产转成供应商预付款」，不是立即记 COGS。
- 只有客户订单完成、相应供应商预付款被消耗时，才把对应成本计入 COGS。
- 业主个人垫付不等于业主注资，也不应直接记成银行支出；必须保留业主往来余额。
- 资产账户的余额、网关后台余额、银行实际余额和 MooGold MYR 钱包余额是不同对象，不可互相替代。
- 不要为了让账面相等而手动改数字资产数量或直接改数据库；应录入有凭证的调整/转账。

## 2. Paymegate 收款的记账流程

### 自动核验到账

客户通过 Paymegate Custom EVM payout 付款后，系统会按订单保存的 receiving wallet、实际链、Chain ID、Token 合约和交易日志核验。支持范围是代码中明确列出的网络和 USDC/USDT 合约，并非任意 EVM 链或任意代币。

核验达到确认数后，系统把数字资产记入对应的 Paymegate 数字资产账户，同时冲减 Paymegate Gateway Clearing。概念分录：

- 借：对应网络的 Digital Asset（按核验到账的 MYR 估值）
- 贷：Paymegate Gateway Clearing（对应清算金额）
- 若两边 MYR 价值不同，差额按系统规则记入 FX Gain / FX Loss。

### Paymegate 手续费/结算差额

目前代码把本地订单 MYR 金额与链上实际到账估值之间的正差额，作为合并的 Paymegate settlement deduction / payment fee 入账；不会假装已经准确拆分平台费、处理费、网络费和汇兑费。

每次月结必须把 Paymegate 后台订单、payout/settlement 明细与系统的 Gateway Clearing、Payment Fee 对账。若后台实际 fee 的 gross/net 定义与系统估算不一致，应先查明并调整分类，不要直接把差额认定为纯手续费。若差额为负、汇率缺失或清算余额不足，系统可能保留待处理状态，需查日志和原始结算凭证。

## 3. SideShift → MooGold 充值的记账流程

### EVM 资金来源与固定报价

创建 reload 前，确认所选数字资产账户属于正确钱包、网络和 Token 合约，并且有足够稳定币及同网络原生币支付 Gas。SideShift 使用固定报价；报价有时效，必须按订单指定的币种、网络、金额和地址付款，不可自行更换网络或少付/多付。

### 链上付款与预付款入账

当系统核验 EVM 付款、SideShift shift 状态及 TRON USDT 精确到账后，才会创建 SUPPLIER_TOPUP 记账事件。概念分录：

- 借：Supplier Prepaid（以结算时 USDT 数量 × BNM 月度 USD/MYR 参考汇率估值）
- 贷：来源 Digital Asset（按 FIFO 账面成本冲减）
- 差额：借/贷 FX Loss / FX Gain（已实现数字资产处置差额）

EVM Gas 另行按实际链上消耗及 FIFO 账面成本记入 Payment Fee；不可把 Gas 混进 MooGold 预付款本金。

这笔 Supplier Prepaid 入账代表：有可验证的 USDT 已付到该次 MooGold reload 专属地址。它**不代表** MooGold 内部钱包已经显示充值成功。

### MooGold 余额同步确认

管理员必须打开 MooGold 后台，核对该次 reload 对应订单/充值历史、金额、时间及余额变化，然后回到 Sparkpay 管理后台执行余额同步确认。该操作只更新操作性对账状态，不会再生成一笔 Supplier Prepaid，避免重复入账。

如果 MooGold 余额未更新、订单找不到、金额不符或历史记录不清楚，不要再次充值，也不要把 claim 手动解锁；先保留证据并查明供应商订单状态。

### 自动补款政策

后台 Accounting → Digital Assets → MooGold automatic replenishment 可配置最低余额、目标余额、单笔上限、每日上限、冷却时间及 MYR/USDT 汇率上限。此功能默认 OFF。保存政策前必须完成 Turnkey、SideShift、Gas、来源钱包和 IP 配置，并通过后台 step-up 验证。

即使启用，以下情况都会阻止补款：余额读取失败、供应商账户不是 MYR、启用的 MooGold 账户不唯一、已有 reload/claim、冷却时间未结束、日预算不足、固定报价不可用、来源币或 Gas 不足、汇率超过上限、Turnkey 未就绪，或上一笔充值尚未确认 MooGold 余额同步。

### 不确定提交（必须谨慎）

如果 MooGold API 请求超时，系统无法判断 MooGold 是否已接单，则 claim 会保持 SUPPLIER_SUBMISSION_UNKNOWN，并阻止新建手动/自动 reload。这是防止重复扣款的安全机制。

只有管理员实际检查 MooGold 订单历史并确认不存在该订单，才可使用后台的 unknown submission resolution，输入精确确认语句及理由解除锁定。若订单存在或无法确认，必须保持锁定并联系技术支持处理；不能仅因为超时就点失败或重试。

## 4. MooGold 订单成本与 COGS

供应商预付款是资产余额。客户订单完成并实际消耗 MooGold 预存款时，系统应将对应成本从 Supplier Prepaid 转为 COGS：

- 借：COGS
- 贷：Supplier Prepaid

因此：
- 充值 MYR 500 不代表当月 COGS 增加 MYR 500。
- 若当月只消耗 MYR 120，原则上当月 COGS 为 MYR 120，剩余 MYR 380 继续作为供应商预付款资产（还须考虑已核实的汇率/调整）。
- 对账时应比较 MooGold 充值记录、余额、订单扣款明细及系统 Supplier Prepaid 余额。

如发现订单已完成但没有扣减预付款/确认 COGS，或供应商余额被其他操作扣减，应先查该订单的成本来源及重复入账，不要重复录入充值。

## 5. 业主个人垫付、企业资金及报销

### 业主个人支付供应商订单（个人先付）

当客户已付款，而业主使用个人银行卡/电子钱包/个人淘宝账户支付供应商时，记录 Personal Purchase：

- Supplier、供应商订单号、日期、原币种（例如 CNY）、原币金额；
- 实际换算 MYR 汇率；
- 商品成本与支付/换汇手续费分开记录；
- Paid By 选择 OWNER；
- 保存供应商订单截图、付款凭证和订单关联。

系统设计口径是：借记对应采购成本/资产，贷记 Owner Advance / Owner Current（企业欠业主）。日后企业偿还业主时，记录 Reimburse Owner，冲减银行和业主往来，不再重复计一次费用。

### 企业资金支付

若使用 Sparkpay 企业银行账户或企业网关资金，Paid By 应选择 BUSINESS，并关联实际付款账户/渠道。不要选择 OWNER 后再把同一笔款作为企业银行支出重复登记。

### 业主注资与业主提款

- 业主把个人资金投入企业：记录 Capital Injection，不是销售收入。
- 业主从企业取走个人资金：记录 Owner Drawing，不是经营费用。
- 企业偿还之前的个人垫款：记录 Reimburse Owner，只冲减业主往来，不是第二次费用。
- 供应商预存款由业主个人资金支付：记录 Prepayment Personal Advance，增加供应商预付款资产及业主往来负债；不是当期费用。

## 6. 银行、网关结算与月末对账

每周至少检查一次，月末必须完成：

1. Bank：系统余额对照银行月结单/交易明细。
2. Paymegate：客户订单、链上到账、平台结算/提现、手续费和网关余额逐项对照。
3. Digital Assets：按币种、网络、钱包地址核对链上余额、交易哈希、数量和 FIFO MYR 账面价值。
4. SideShift：每个 shift 的 fixed quote、EVM deposit hash、TRON settle hash、金额及手续费。
5. MooGold：充值订单、内部余额、订单扣款、退款/调整记录。
6. Supplier Prepaid：期初余额 + 已核验充值 - 已完成订单消耗 ± 有凭证调整 = 期末余额。
7. Owner Current：个人垫付、企业偿还、业主注资和提款逐笔对账。
8. Sales/COGS：订单收入、退款、完成状态和供应商成本对应。
9. 未解决事项：UNKNOWN、PENDING、REVIEW、REFUNDING、余额未同步及任何差额均须列出，不得直接清零。

## 7. 月度资料导出

使用 Accounting 中的月度导出功能，选择月份并下载 CSV/JSON pack。导出内容包括销售、结算、退款调整、总账、双重分录、科目余额、FX 汇率、个人采购、发票、收据、数字资产事件、税务分类和供应商预付款/COGS 等资料。

建议每月建立只读归档目录，例如：

`Accounting/YYYY/YYYY-MM/`

至少保留：
- 系统导出的完整原始 ZIP/CSV/JSON；
- 银行月结单；
- Paymegate settlement/payout 报表；
- SideShift shift 明细与交易哈希；
- MooGold 充值及订单扣款历史；
- 个人采购发票/付款凭证；
- 当月汇率来源及会计师要求的 supporting documents。

导出资料是账务凭证包，不是已经审计或已提交 LHDN/RMCD 的报表。税务分类（例如数字商品/服务、SST、可扣税性）必须由负责人和专业顾问按实际业务确认。

## 8. 首次上线操作顺序

**不要跳过小额实测，也不要一开始开启自动签名或自动补款。**

1. 先确认代码 PR 已审查、CI 对最新提交成功、数据库迁移版本正确，再安排正式发布。
2. 确认唯一启用的 MooGold 供应商账户，钱包币种为 MYR。
3. 建立 Paymegate EVM payout 钱包对应的数字资产账户：每个资产/网络/合约分别建账。
4. 核对期初数字资产数量及 MYR 账面价值；期初余额必须有来源凭证。
5. 设置 Paymegate payout 地址、SideShift API 凭证、affiliate ID、退款地址、稳定的公网 user IP、TronGrid API key 及所需 RPC。
6. 先运行 readiness 检查；先使用手动 MetaMask 方式做最低可接受金额的测试，不要先启用 Turnkey。
7. 核验完整链路：Paymegate 订单 → EVM receipt → SideShift fixed quote/shift → TRON USDT 到账 → MooGold reload 历史 → MooGold MYR 余额。
8. 检查自动生成的 journal：来源数字资产 FIFO、Gas、FX gain/loss、Supplier Prepaid；确认没有重复记录。
9. 完成一笔真实 MooGold 商品订单，核对供应商预付款消耗及 COGS。
10. 只有在低金额端到端交易、会计师确认记账口径、Turnkey 策略独立审查通过后，才考虑启用自动签名/自动补款。启用前需明确接受动态 SideShift 收款地址由 Worker 代码核验的信任边界；若不能接受，保持手动签名。

## 9. 异常处理速查

| 情况 | 应做什么 | 不要做什么 |
| --- | --- | --- |
| Paymegate 付款未被识别 | 核对订单 receiving wallet、网络、Token 合约、确认数和 RPC | 不要手动强制标记已付款 |
| SideShift 报价过期 | 重新检查状态并按系统流程创建新报价 | 不要向过期地址继续付款 |
| EVM 转账结果未知 | 检查原钱包交易及链上记录，按原 reload 绑定 hash | 不要盲目重签 |
| SideShift/TRON 仍处理中 | 等待 cron 轮询并检查 shift 状态 | 不要另开一笔重复充值 |
| MooGold API 提交未知 | 检查 MooGold 订单历史；保持 claim 锁定直到确认 | 不要直接重试 |
| TRON 到账但 MooGold 余额未变 | 保存 settle hash、订单号和截图，联系 MooGold 支持 | 不要重复充值；不要把链上到账当作内部余额已确认 |
| 网关 clearing 出现负数/费用差额 | 对照 provider settlement statement 并查待处理记录 | 不要用无凭证的手工调整抹平 |
| 数字资产账面数量不符 | 按网络、地址和交易哈希逐笔追查 | 不要直接编辑数据库余额 |

## 10. 当前未能由代码单独完成的事项

- Paymegate 实际结算费的 gross/net 口径，必须用真实 settlement statement 核对；当前记录的是合并差额，不会自动可靠拆分费用类型。
- MooGold 没有当前集成可用的单笔 reload credit receipt API；内部 MYR 余额同步需要管理员确认。
- Turnkey API 身份、钱包和交易策略须在 Turnkey 控制台建立及独立审查。代码中的 acknowledgement 只是操作员确认，不会替你创建或验证 Turnkey policy。
- D1 远程迁移、Cloudflare Secrets、供应商/网关账户设置、低金额真实资金测试及生产部署，必须在账户侧完成。
- PR #55 的最新提交必须有成功 CI；旧提交的成功结果不能代表最新代码通过。本文所在分支合并/部署前还须完成代码审查和最新构建验证。

---

**操作原则：先核验凭证，再入账；先确认供应商状态，再重试；资产充值不等于费用；未知状态不自动解锁。**
