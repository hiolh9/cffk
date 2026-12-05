# Sparkpay 记账与日常操作手册（中文）

> 适用范围：Sparkpay Digital Services（马来西亚 Enterprise / sole proprietorship）当前 MooGold Douyin Diamonds 业务，以及 PR #55 中的 Paymegate → SideShift → MooGold 充值链路。本文说明系统目前设计的记账口径和操作流程，不代替会计师或税务顾问对 SST、所得税、数字资产估值及凭证要求的确认。

## 0. 先理解系统边界

系统采用 MYR 作为总账本位币。数字资产另外按「资产 + 网络 + 钱包地址」分户记录数量及 MYR 账面价值；数字资产的数量账与 MYR 双重分录账必须同时核对。

当前自动化边界如下：

1. Paymegate EVM 到账：链上扫描器覆盖 Ethereum、Base、Arbitrum、Optimism、Polygon、BNB Smart Chain、Avalanche 七条网络；识别代码白名单内的 USDC / USDT ERC-20 转账，以及相应网络的原生币直接转账。只有交易成功、收款地址/合约正确并达到确认数后才入账。
2. SideShift：系统按实时可用路线创建固定报价，把来源 EVM 资产兑换为 USDT（TRON），并发送到 MooGold 为本次 reload 生成的一次性地址。
3. TRON 到账：系统通过 TronGrid 核验精确交易、USDT 合约、金额和 MooGold 一次性地址。链上确认后进入 `SETTLED_PENDING_CONFIRMATION`，但此时不会仅凭链上交易就把 MooGold 预付款入账。
4. MooGold 内部余额：Worker 自动读取充值前余额及充值后余额。只有 MYR 正向增额与固定报价估算值相符（容差为 `max(RM2, 5%)`）才自动生成数字资产 FIFO、Supplier Prepaid 及 FX 分录，标记 reload 完成并释放排队供应商任务。余额未更新或差额不符时保留锁并转人工核对。
5. Turnkey 自动签名及 MooGold 自动补款默认关闭。必须先建立独立受限 Policy、配置对应资产白名单、逐项通过无广播签名测试，并完成低金额端到端测试；不得把 MetaMask 助记词或钱包私钥放进 Cloudflare。

因此，正常匹配的 MooGold 余额增额可以自动核对和记账；不匹配、供应商请求结果不确定、异常恢复及首次上线验收仍需人工处理。

### 数字资产账户：钱包保管方与收款来源不是同一个概念

数字资产账户是 Sparkpay 会计系统中的分户记录，不会创建新的区块链钱包。你的 EVM 钱包由 Sparkpay 通过 Turnkey 管理签名；Paymegate 只是顾客付款后把 EVM 资产发送到该钱包的收款渠道，并不拥有你的钱包。

新版本把两个字段分开：

- `custodianKey = TURNKEY`：钱包 / 私钥保管与签名控制方。
- `providerKey = PAYMEGATE`：客户资产的收款来源及 Paymegate 链上核对渠道。

同一个 Turnkey EVM 地址可以出现在多个 EVM 网络，但每个网络、每种资产都必须建立独立账目。例如 Base USDC 与 Base ETH 是同一个地址下的两种资产账户，不是两个钱包；USDC 是兑换本金，ETH 是 Base Gas 储备。ERC-20 账户必须记录该网络的准确 Token 合约；原生 ETH / BNB / POL / AVAX 不填写 Token 合约。

现有账户字段由迁移 `0047_digital_asset_custodian.sql` 增加 `custodianKey`。已有账户的保管方会根据旧 `providerKey` 回填；Turnkey 账户需把收款渠道设为 `PAYMEGATE`、保管方设为 `TURNKEY`，并登记实际钱包地址和 Token 合约，才能进入 Paymegate 自动核对及自动补款资产选择流程。

## 1. 主要会计科目及含义

| 科目/账户 | 用途 | 是否直接影响当期利润 |
| --- | --- | --- |
| Bank（银行） | Sparkpay 实际银行账户 | 资产 |
| Gateway Clearing（网关待结算） | 已收客户款但尚未提现到银行的网关余额 | 资产/清算 |
| Digital Asset（数字资产） | 按钱包保管方、收款来源、币种及网络分别建账 | 资产 |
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

创建 reload 前，确认所选数字资产账户属于 Sparkpay 的 Turnkey 钱包、收款来源为 Paymegate、地址与 `PAYMEGATE_EVM_PAYOUT_ADDRESS` 一致。当前资产注册表覆盖 Ethereum、Base、Arbitrum、Optimism、Polygon、BNB Smart Chain、Avalanche 七条 EVM 网络；每条网络目前注册 USDC、USDT 两种稳定币及对应原生币 ETH / BNB / POL / AVAX。**这不代表支持任意 ERC-20**，也不保证 SideShift 对每个资产始终开放固定报价；创建时仍会查询 SideShift 实时币种、网络、Token 合约和固定报价。

自动签名分为两组：稳定币使用 `SIDESHIFT_TURNKEY_EVM_ASSETS`（最多 14 个网络 / Token 合约组合），原生币使用 `SIDESHIFT_TURNKEY_EVM_NATIVE_ASSETS`（最多 7 个网络 / 原生币组合）。Worker 默认只开放 Base USDC，原生币默认全部关闭。要扩大覆盖，必须对每一个 ERC-20 合约上传准确 ABI，并建立链 ID、合约、transfer 方法、API-only 用户和最大金额均受限制的 Turnkey Policy；每个原生币也要有独立链 ID、最大转账金额、Gas 上限及空 calldata Policy。之后才可逐项加入 Worker 白名单，并在后台对每个网络 / 资产执行无广播签名自检。原生币来源会从账面余额和链上余额中扣除预留 Gas。未完成 Policy 与自检的资产仍只能手动转账。

### Turnkey 的独立交易限制

Turnkey 当前的 EVM Policy Engine 不只是检查链 ID 和合约：它可解析交易的 `from`、`to`、原生币 `value`、`chain_id`、Gas 及 calldata；为准确的 ERC-20 合约上传 Smart Contract Interface（ABI）后，还可读取 `transfer` 方法和命名参数（例如接收地址和代币数量）。因此，在添加 Worker 白名单前，应先在 Turnkey → Security → Smart Contract Interfaces 为每个要自动使用的 Token 合约上传最小 ERC-20 transfer ABI，再建立对应政策，限制 API 身份、钱包、链 ID、Token 合约、transfer 方法及单笔最高数量。原生币则应使用独立政策限制链 ID、接收交易类型、最大 `eth.tx.value`、Gas 上限及空 calldata。

但 SideShift 每次 reload 都会产生新的动态充值地址。静态 Turnkey 政策可以限制固定地址或静态地址列表，却无法预先知道下一笔订单地址；当前 Worker 仍负责把实际动态接收地址和准确报价数量与 SideShift 实时订单核对。Turnkey 可以独立限制合约/链/方法/最大数量（上传 ABI 后），或原生币链/最大 value/Gas/空 calldata。当前系统尚未实现每笔报价后自动创建并回收一次性 Turnkey 政策，因此仍存在明确的 Worker 动态地址信任边界。

稳定币合约需要在 Turnkey → Security → Smart Contract Interfaces 为每个准确的 Token 合约上传 ERC-20 `transfer(address to,uint256 amount)` ABI；之后 policy 才能读取 `eth.tx.contract_call_args['to']` 与 `['amount']`。Policy 建议同时限制 `eth.tx.from`、`eth.tx.chain_id`、`eth.tx.to`（Token 合约）、`eth.tx.function_name == 'transfer'`、`eth.tx.function_signature == '0xa9059cbb'` 及单笔最大 token base units。原生币则独立限制 `eth.tx.to`、`eth.tx.chain_id`、最大 `eth.tx.value`、Gas 及 `eth.tx.data == '0x'`。还必须检查组织内其他 Active policy：Turnkey 的策略是合并评估，任何适用 DENY 优先，但其他宽泛 ALLOW 可能让过宽交易仍然通过，不能只看新加的那条 policy。


### 链上付款与预付款入账

当系统核验 EVM 转账、SideShift shift 状态及 TRON USDT 精确到账后，reload 进入 `SETTLED_PENDING_CONFIRMATION`，此时**尚未创建 SUPPLIER_TOPUP 记账事件**。Worker 接着自动轮询 MooGold MYR 余额，并与本次充值前的余额快照比较。只有余额出现正向增额，且差额与固定报价估值在 `max(RM2, 5%)` 容差内，系统才自动创建 SUPPLIER_TOPUP 事件、数字资产 FIFO 消耗、Supplier Prepaid 分录及 FX 差额，并把 reload 标记为 `COMPLETED`、释放排队的供应商任务。若余额未更新或增额不匹配，则继续等待或保留给管理员人工预览/核对。概念分录：

- 借：Supplier Prepaid（以结算时 USDT 数量 × BNM 月度 USD/MYR 参考汇率估值）
- 贷：来源 Digital Asset（按 FIFO 账面成本冲减）
- 差额：借/贷 FX Loss / FX Gain（已实现数字资产处置差额）

EVM Gas 另行按实际链上消耗及 FIFO 账面成本记入 Payment Fee；不可把 Gas 混进 MooGold 预付款本金。

正常自动过账发生时，代表系统已经同时核验 SideShift / TRON 付款，并检测到 MooGold 内部 MYR 余额出现符合报价的正向变化。仅有 USDT 链上转账、但尚未看到 MooGold 余额变化时，不会创建该笔 Supplier Prepaid 分录。

### MooGold 余额同步确认

正常情况下，Worker 会自动执行余额同步核对，不需要管理员再点一次确认。管理员仍应定期抽查 MooGold 充值历史、MYR 余额及 Sparkpay reload 记录。若余额未更新、订单找不到、金额不符或历史记录不清楚，系统会保留锁并显示异常；不要再次充值，也不要手动解锁 claim，先保留证据并查明供应商订单状态。

### 自动补款政策

后台 Accounting → Digital Assets → MooGold automatic replenishment 可配置最低余额、目标余额、单笔上限、每日上限、冷却时间及 MYR/USDT 汇率上限。此功能默认 OFF。保存政策前必须完成 Turnkey、SideShift、Gas、来源钱包和 IP 配置，并通过后台 step-up 验证。

即使启用，以下情况都会阻止补款：余额读取失败、供应商账户不是 MYR、启用的 MooGold 账户不唯一、已有 reload/claim、冷却时间未结束、日预算不足、固定报价不可用、没有已加入 Worker/Turnkey 双重白名单的 USDC/USDT 或原生币来源、来源币或对应网络 Gas 不足、汇率超过上限、Turnkey 未就绪，或上一笔充值尚未确认 MooGold 余额同步。原生币来源的报价上限会先扣除保守 Gas 预留，发送前还会再次核对实时链上余额与账本余额。
\n
### 智能补款金额

订单触发补款时，系统不会只按当前订单的精确缺额充值。目标余额取以下两者的较高值：后台配置的「目标余额」，或「当前订单所需的供应商余额 + 配置的最低余额缓冲」。这样当前订单完成后，MooGold 钱包仍尽量保留一笔周转余额，下一笔小额订单可直接使用，不必马上再次兑换充值。单笔及每日额度仍然是硬上限；额度不足以补满缓冲时，系统会尽量补足，但绝不会创建一笔连当前已付款订单都无法覆盖的部分充值。请把「目标余额」设置为你希望平时保留的 MooGold 余额，并把「最低余额」视为额外的订单后缓冲；两者不要设置成超出每日风险预算的金额。

### 顾客付款后触发的 MooGold 缺额补款

当前订单流程新增了一个受限模式：**只有顾客选择 Paymegate 付款时**，才可以把 MooGold 单纯的余额不足延后到付款核实后补款；并且必须满足 MooGold 供应商账户及实时余额均为 MYR、管理员已保存并启用自动补款政策，以及政策目标余额、单笔额度、每日额度足以覆盖订单成本与供应商 reserve。HitPay/FPX、银行转账、手动订单及其他支付网关不会使用这条 EVM 资金路径，仍须通过原有供应商余额检查。库存不足、商品停用、币种不符、报价无效、SKU 成本上限或供应商账户单笔成本上限仍然会拦截下单。

顾客真实付款成功后，系统才会尝试供应商订单。如果 MooGold 余额仍不足，订单会留在已付款／供应商待处理状态，触发 SideShift 补款。SideShift/TRON 确认到账后，充值会进入 `SETTLED_PENDING_CONFIRMATION`，**不会立即允许供应商订单扣款**。管理员必须先在后台 Preview 并核对 MooGold 账户历史中的 MYR 余额增额，再确认当时的准确余额；系统随后才会记录数字资产 FIFO 消耗及 Supplier Prepaid 分录，并把 reload 标记为 `COMPLETED`。未完成这项核对之前，新的 MooGold supplier API 提交会保持待处理，防止订单扣款先发生，导致充值增额被少记。对账完成后，待处理任务会重新尝试，重新检查实时余额、库存、报价和成本，通过后才提交 MooGold create_order；收到供应商成功结果／交付回调后，订单才会完成交付。**零金额订单不会授权系统自动花费 EVM 资产补款。**

需要特别注意：

- 结账时只检查已保存政策的单笔能力，不会替尚未付款的订单预留当天剩余预算。付款时仍会重新检查每日剩余额度、冷却时间、现有 claim/reload 锁、汇率、最小 1 USDT 转账额及全部链上条件。
- 多个顾客同时下单时，共用的供应商 claim/reload 锁会防止重复创建补款，但不能保证每个订单都能立即获得资金；如果日预算已用完或另一个补款正在处理中，已付款订单可能继续等待。
- 为满足 SideShift 最低 1 USDT 金额，极小缺额可能按至少 1 USDT 对应的 MYR 金额规划；实际补款也可能按政策目标余额多于订单的精确缺额，但仍受单笔及每日额度约束。
- MooGold 没有可供本集成使用的单笔内部余额入账回执。系统会核对 SideShift 固定报价及 TRON 实际到账，并在后续重新读取 MooGold 余额；在实时余额、报价通过之前，不会提交供应商订单。
- 如果没有 EVM 钱包资金、同网络 Gas、有效 Turnkey 授权、可用固定报价或供应商服务，订单不会自动完成；它会保持待处理，须由管理员监控、处理或退款。

**零 MooGold 预存不等于零启动资金。** 专用 EVM 钱包仍需提前持有符合白名单的 USDC/USDT 或原生币，以及对应网络的 Gas。HitPay / FPX 收到的 MYR 不会因为这项功能而自动变成 USDC；除非另有实际兑换及结算流程，不能把银行到账金额当成可用于链上补款的资金。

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

## 5. 业主个人垫付、Owner Capital、Owner Clearing、淘宝采购与报销

本节按当前分支实际代码说明。必须区分三种资金性质：

- **Owner Current（业主往来／业主垫款）**：业主直接用自己的私人资金替业务付款，而且业务以后需要偿还。它是负债，可报销。
- **Owner Capital（业主资本／永久投入）**：业主明确把自己的私人资金永久投入业务，不要求业务偿还。它属于业主权益，不是 Owner Advance。
- **Owner Clearing（业主代管业务资金）**：业务先把自己的钱转到业主私人账户，业主只是代企业保管并继续支付业务款项。这不是业主自掏腰包，也不是业主贷款给企业。

### 5.1 业主私人银行直接充值 MooGold（不是先从公司转钱给你）

后台入口：Accounting → Wallet（Supplier prepaid wallet）→「2. 记录供应商钱包充值」。实际付款人可以选择「老板个人垫付（增加 Owner Advance）」或「老板个人资金永久投入（Owner Capital，不形成公司欠款）」。选择前者，代表以后仍可向业务收回；选择后者，代表你明确不要求业务偿还。

**选择 OWNER（可报销）时：**

- 借：Supplier Prepaid（供应商预付款）
- 贷：Owner Current / Owner Advance（企业欠业主）
- 若有独立支付手续费：借记支付费用，并增加 Owner Current。

**选择 OWNER_CAPITAL（永久投入）时：**

- 借：Supplier Prepaid（供应商预付款）
- 贷：Owner Capital（业主权益）
- 若有独立支付手续费：借记支付费用，并贷记 Owner Capital；不会增加 Owner Current。

例如私人银行直接支付 MooGold RM1,000，没有手续费：

| 科目 | 借方 Debit | 贷方 Credit |
| --- | ---: | ---: |
| Supplier Prepaid – MooGold | RM1,000 | |
| Owner Current / Owner Advance | | RM1,000 |

这两种方式都不是 COGS。客户订单消耗 MooGold 余额时，才按供应商钱包成本规则转入 COGS。

**实现状态：** Owner Advance 充值借 Supplier Prepaid、贷 Owner Current；Owner Capital 充值借 Supplier Prepaid、贷 Owner Capital。两者的支付手续费都会独立记入费用，并分别贷记对应的 Owner Current 或 Owner Capital。历史 `Prepayment_Personal_Advance` 与对应 `Expense_Personal_Advance` 手续费记录由数据库迁移 `0046_owner_funded_prepaid_journals.sql` 转换为双重分录；新迁移 `0048_owner_capital_equity.sql` 建立 Owner Capital 权益科目，并把旧的 `Capital_Injection` 错误贷方从 Owner Current 重分类到 Owner Capital。重复提交会核对资金来源、金额、费用及分录，发现不一致则拒绝，不会静默覆盖。

### 5.2 先由企业转钱到你的私人账户，再由你代企业支付

如果钱原本属于 Sparkpay，只是先转到你的个人账户用于业务采购，应使用 Owner Clearing：

**第一步：企业银行转给业主代管**

- 借：Owner Clearing
- 贷：Business Bank

**第二步：你用这笔代管资金充值 MooGold**

- 借：Supplier Prepaid
- 贷：Owner Clearing

若有支付手续费，另记费用并冲减 Owner Clearing。后台入口：Accounting → Wallet（Supplier prepaid wallet）。先在「1. 记录公司转入私人户口」选择公司银行、日期、金额和银行流水参考号，保存后会增加待核销 Owner Clearing 余额；再到「2. 记录供应商钱包充值」选择「公司资金已转入私人户口（使用 Owner Clearing）」并填写供应商充值资料。系统会从 Owner Clearing 核销，不会再增加 Owner Advance。银行转账参考号及供应商充值 Invoice # 应分别保存，避免重复录入。

**不要把自己的私人存款直接支付 MooGold 的情况选成 Owner Clearing。** 如果以后需要还给你，选 Owner / Owner Advance；如果你明确永久投入、不打算收回，选 Owner Capital。

### 5.3 淘宝个人账户采购：当前功能实际支持范围

后台已有「淘宝个人垫付采购与报销」面板，位于 Accounting → Settlements 页面。它不是通用库存采购模块，目前有以下限制：

1. 必须填写一个**已经付款（PAID）的客户订单号或 Invoice No.**，系统会将采购成本关联到该订单。
2. 当前面板提供四种实际付款来源：OWNER（老板垫款，可报销）、OWNER_CAPITAL（老板永久投入，不形成欠款）、OWNER_CLEARING（公司已转给老板代管的资金）以及 BUSINESS（公司银行直接付款）。
3. 面板可录入供应商、淘宝订单编号、日期、币种（当前界面提供 CNY / MYR / USD）、原币商品金额、实际 MYR 扣款总额、MYR 手续费、付款渠道、凭证编号/链接及备注。
4. 商品成本按「实际 MYR 扣款总额 − MYR 支付/换汇手续费」计算；商品汇率由商品成本及原币商品金额推导。
5. 当前代码会直接借记该订单的 COGS，并更新订单的 COGS 金额；它**不是先记 Inventory 再等以后售出**的库存系统。
6. 同一供应商订单参考号会做重复检查。录入前应确认该笔成本尚未被 MooGold API 订单成本或其他采购记录计入，避免重复 COGS。

例如：淘宝商品 RMB 100，折算商品成本 RM67.36，另有 MYR 支付/换汇手续费 RM0.64，实际个人扣款 RM68.00：

| 科目 | 借方 Debit | 贷方 Credit |
| --- | ---: | ---: |
| COGS（关联该客户订单） | RM67.36 | |
| Payment / FX Fee | RM0.64 | |
| Owner Current（业主垫款） | | RM68.00 |

如果没有手续费，则全部实际付款金额计入商品成本。系统会把原币金额、推导汇率、MYR 金额、付款渠道和凭证资料保存到个人采购记录。

选择 OWNER_CAPITAL 时，上例最后一行应改为贷记 Owner Capital，而不是 Owner Current；这样订单仍会记录 RM67.36 COGS 和 RM0.64 费用，但不会产生 Owner Advance。OWNER_CLEARING 则贷记 Owner Clearing，同样不能报销；BUSINESS 直接贷记所选公司银行账户。

**目前不能用这个面板登记：**
- 尚未关联客户订单的批量淘宝采购；
- 作为以后销售的库存／预购额度；
- 没有对应已付款订单的通用业务采购；
- 业主以外的企业银行付款。

这些场景需要独立的库存采购或通用供应商采购功能，不能假装当前淘宝面板已经支持。

### 5.4 个人采购报销（支持部分报销）

个人采购列表会显示实际 MYR 扣款总额、资金来源及报销金额。只有 OWNER 个人垫付采购可以报销；OWNER_CAPITAL 和 OWNER_CLEARING 不形成应付业主的款项，不会显示报销操作。

例如原垫付 RM68，企业先还 RM40：

| 科目 | 借方 Debit | 贷方 Credit |
| --- | ---: | ---: |
| Owner Current | RM40 | |
| Business Bank | | RM40 |

该笔采购仍欠业主 RM28。之后再还 RM28 才完全结清。

系统限制：
- 报销金额不能超过未偿还余额；
- 必须选择有效的企业银行账户；
- 必须提供银行转账参考号；
- 相同银行账户及参考号用于防止重复入账；
- 报销只冲减 Owner Current，不会再次计入 COGS 或经营费用。

当前个人采购面板的部分报销能力已经有前后端实现。供应商钱包的 Owner-funded top-up 也有 Owner Advance 记录，但它与淘宝个人采购报销列表是不同模块；不要把淘宝面板中某笔采购的报销记录误认为已经偿还了所有 Owner-funded MooGold top-up。

### 5.5 业主注资、提款与费用的区别

- 业主明确把资金永久投入业务银行账户：记录 Capital Injection（借 Business Bank、贷 Owner Capital），不是销售收入。
- 业主私人资金直接支付供应商，但不要求业务偿还：直接选择 Owner Capital（借 Supplier Prepaid 或 COGS、贷 Owner Capital），不要先造 Owner Advance 再用 Capital Injection 抵消。
- 业主私人资金暂时代付、以后要向业务收回：选择 Owner Advance / Owner Current，不是 Owner Drawing。
- 已存在的 Owner Advance 若以后正式放弃偿还，应做 Owner Current 转 Owner Capital 的重分类分录；不要再做一笔虚构的银行 Capital Injection。
- 企业偿还之前的业主垫付款：冲减 Owner Current / Owner Advance，不是第二次费用。
- 企业把业务资金转到业主私人账户代管：借记 Owner Clearing，不是 Owner Drawing。
- 企业把钱转给业主私人消费：记录 Owner Drawing，不是业务费用。
- 个人消费不得通过 Owner Advance 或业务费用报销。

### 5.6 退款、取消与凭证

- 淘宝订单退款到个人账户时，不能把退款当作业务收入。应按原采购分录冲回对应 COGS/费用及 Owner Current；如果原采购已经关联订单并影响订单 COGS，应同步更正订单成本，保留原始凭证和调整记录。
- 若退款只退一部分，只冲回实际退款金额，未退部分按实际情况保留为成本或损失。
- 若企业已经报销给业主，之后供应商才退款到业主私人账户，该退款属于应退回业务的款项；应重新确认业务对业主的应收/往来，不可直接冲减一笔已结清的垫款而不留记录。
- 保留淘宝订单详情、支付成功记录、支付宝/银行卡扣款记录、退款记录、汇率计算依据及客户订单号。
- 「可抵税」勾选只是系统分类标记，不代表 LHDN 已认可该笔扣除；必须按实际业务用途及凭证由税务顾问确认。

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
- D1 远程迁移必须按顺序应用所有尚未执行的迁移；本次新增 `0046_owner_funded_prepaid_journals.sql`，用于把历史业主个人供应商充值及其手续费从旧式 GL 汇总迁移为标准双重分录。应用前先备份 D1，并确认当前已执行迁移清单；不要只单独执行 0046 而跳过前置迁移。
- Cloudflare Secrets、供应商/网关账户设置、低金额真实资金测试及生产部署，必须在账户侧完成。迁移 0046 尚未应用到生产 D1，除非你已按正式发布流程执行并核对迁移记录。
- PR #57 的最新提交必须有成功 CI；旧提交的成功结果不能代表最新代码通过。合并/部署前还须完成代码审查和最新构建验证。

---

**操作原则：先核验凭证，再入账；先确认供应商状态，再重试；资产充值不等于费用；未知状态不自动解锁。**
