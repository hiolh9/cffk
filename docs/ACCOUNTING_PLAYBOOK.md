# Sparkpay 记账操作手册（逐步点哪里版）

> 后台根地址：`https://你的域名/{adminPath}`  
> 你线上目前是：`https://cffk.jevinhhh123.workers.dev/m6apjx1zq74476qewlcsp`  
> 下文写 **`/{adminPath}/...`** 时，把 `{adminPath}` 换成你自己的后台路径。

登录后台后，左侧菜单找这些名字；括号内是 URL 后缀：

| 侧栏名称 | 打开地址 | 干什么 |
|----------|----------|--------|
| **账本对账** | `/{adminPath}/accounting` | 查订单账本、导出 CSV、**银行转账手动开单** |
| **网关结算** | `/{adminPath}/accounting/settlements` | 录入网关到账、勾选订单、**BNM 汇率**、会计退款 |
| **日记账与P&L** | `/{adminPath}/accounting/pnl` | 记广告/提款等、**生成月度/年度 P&L**、一键导出全表 |
| **预存款对账** | `/{adminPath}/accounting/wallet` | MooGold 等充值、平台费、对账单、COGS CSV |
| **税务中心** | `/{adminPath}/accounting/tax` | 税种与申报批次 |
| **税务国别看板** | `/{adminPath}/accounting/tax-nexus` | MY / 出口 / 他国流水（若菜单有） |
| **订单管理** | `/{adminPath}/orders` | 查单、退款、人工发货、补成本 |
| **供应商订单** | `/{adminPath}/suppliers/orders` | 上游采购重试、对账 |

**单位提醒**

- **手动开单**金额框 = **元（块）**，系统会 ×100 存 cent。  
- **网关结算 / 日记账 / 预存款** 的 MYR **一律是块**（100.00 = 一百令吉）。  
- 写账需要 **管理员 + 2FA**。

---

## 0. BNM 汇率：会不会每个月自动抓？

### 答案：会（已接 Cron）

系统在 **吉隆坡时间每月 2 号 01:00–01:05** 自动跑一次：

- 抓取 **上个月** 的 BNM 参考汇率（多日采样平均）
- 写入 `fxMonthlyRate`（USD/SGD/AUD/JPY/EUR/GBP/CNY 等）
- 代码：`server/scheduled.ts` → `syncPreviousMonthBnmRates`
- Worker：`wrangler.jsonc` 里每分钟 cron，但只有「2 号 1 点」才真正同步汇率

**注意：**

1. 自动抓的是 **上月**，不是未结束的当月。  
2. 若失败或 0 个币种，看日志 `scheduled-bnm-fx-sync`，并手动点一次。  
3. 审计仍建议每月存一份 BNM 官网 Monthly Average PDF（外部证据）。

### 手动同步

1. 打开 **网关结算** → `/{adminPath}/accounting/settlements`  
2. 右侧 **「汇率（月均 → MYR）」** → **「同步上月 BNM」**  
3. 成功示例：`已同步 2026-10，7 个币种`  

### 手填汇率

同页下方：年月 `2026-10`，JSON `{"USD":4.72,"CNY":0.65}` → **「保存汇率」**（1 外币 = 多少 MYR）。

---

## 1. 客户线上付款（几乎不用点）

支付成功会自动尽量写 `acctSale` 并发货。  
若付了但账上没有：

1. **网关结算** → **「回填已支付订单到会计账」**  
2. 看：`扫描 / 新建 / 跳过 / 失败`

---

## 2. 银行转账手动开单

1. **账本对账** → `/{adminPath}/accounting`  
2. **「手动开单（银行转账）」**  
3. 填 SKU ID、数量、邮箱（可 `-`）、金额元（可选）、币种、**备注（写清转账证据）**  
4. **「确认开单并发货」**（2FA）  

不要只改订单状态而不走此按钮。

---

## 3. 网关打款进银行（结算）

1. **网关结算**  
2. 必要时先 **回填**  
3. 填：到账日期、**银行实收 MYR（块）**、**手续费 MYR（块）**  
4. 在 **未结算会计订单** 勾选本批  
5. 看预览 Gross / Realised FX → **「创建结算」**  

一笔 payout = 一笔结算；不同网关分开。

---

## 4. 退款 / 作废（会计）

1. 订单页可先退业务状态  
2. **网关结算** → **「退款 / 作废（会计）」**  
3. 填 Order_ID，可选冲减金额 → **退款** 或 **作废**  

部分退款：会计可能仍全额 Success，直到这里冲减；关月导出 **退款调整 CSV**。

---

## 5. 广告 / 提款 / 利息（日记账）

**日记账与P&L** → `/{adminPath}/accounting/pnl`

| 用途 | 类型 | 金额 |
|------|------|------|
| 广告域名邮箱服务器 SST WHT | Expense | **负数**块，勾可抵扣 |
| 利息等 | Other Income | **正数** |
| 老板提款 | Owner Drawing | **负数**（不进 P&L） |
| 注资 | Capital Injection | **正数** |
| 预存充值 | Prepayment | **负数**（或用钱包页） |

可点快捷标签自动填描述，改金额后 **「记一笔」**。

---

## 6. 供应商预存（含 FPX 费）

**预存款对账** → `/{adminPath}/accounting/wallet`

### A. 公司先转钱到你的私人户口，再由私人户口代付

1. 在最上方 **「记录公司转入私人户口（Owner Clearing）」**，选择实际转出公司银行、日期、金额和银行流水 Reference。
2. 这一步只记录：Dr Owner Clearing / Cr Business Bank。不会记 Owner Drawing，也不会记 Owner Advance。
3. 当你之后用私人户口实际充值供应商时，在 **「记录供应商钱包充值」** 选择 **「公司资金已转入私人户口（使用 Owner Clearing）」**。
4. 填供应商实际充值金额、手续费、Invoice #、供应商和日期。系统会记录正常 **Prepayment**，并 Dr Supplier Prepaid / Cr Owner Clearing；手续费另记费用并减少 Clearing。
5. 「待核销余额」= 公司已转给你、但尚未用于业务付款的余额。充值后会自动减少；余额不足时系统拒绝记账。
6. 每笔公司转款保存银行流水；每笔供应商充值保存供应商 Invoice / 订单凭证，方便逐笔核对。

**例子：** 公司转 RM1,000 到你的私人户口：Dr Owner Clearing RM1,000 / Cr Business Bank RM1,000。随后私人户口支付 MooGold RM600，手续费 RM1.50：系统记录 Prepayment RM600、费用 RM1.50，并把 Owner Clearing 核销 RM601.50。剩余 Owner Clearing RM398.50。

### B. 其他充值来源

- **公司银行直接支付供应商：** 选择「公司账户付款」。
- **真正使用你原有的私人资金垫付：** 选择「老板个人资金垫付（增加 Owner Advance）」；不要选择 Owner Clearing。
- 同一张供应商凭证若部分来自 Owner Clearing、部分来自独立个人资金，请拆成两笔金额分别记录，避免把资金来源混在一起。

### C. 会员费与月结

1. 会员费 → **保存平台费**（不是 COGS）。
2. 月份 + 期初 → **生成对账单** / **导出 COGS CSV**。  

Invoice PDF 自行从邮箱下载存档。

---

## 7. 淘宝人工发货与个人垫付

客户付款后，你用个人 TNG / 银行卡先付淘宝订单：

1. 打开 **网关结算** → **淘宝个人垫付采购与报销**。
2. 输入顾客订单号或 Invoice No.、供应商、淘宝订单号、采购日期。
3. 填商品原币金额（不含手续费）、个人账户实际扣除的 MYR 总额（含手续费），以及单独以 MYR 收取的支付 / 换汇手续费。系统用「实际扣款总额 − 手续费」得出商品 MYR 成本，并自动计算商品实际汇率。
4. 填付款渠道、淘宝凭证编号/链接；保存淘宝订单截图、个人钱包/银行卡扣款记录。
5. 点击 **记录个人垫付采购**。系统借记商品 COGS（不含手续费）、另借记 Payment / FX Fees（手续费），并按实际扣款总额贷记 Owner Current Account。
6. 公司实际转账给你时，在同一采购记录点 **报销**，选择公司付款银行、填写本次实际转账金额和日期。支持分次报销。
7. 不要再在订单管理里为同一笔淘宝采购重复补录 COGS。

**例子：** 淘宝商品 CNY 30，扣除支付手续费后的商品 MYR 成本 RM19.50，另收 MYR 手续费 RM0.50，个人账户实际扣款 RM20.00。系统记录 Dr COGS RM19.50、Dr Payment / FX Fees RM0.50、Cr Owner Current Account RM20.00。公司之后还你 RM20.00，只清偿 Owner Current Account，不再增加费用。

**历史记录：** 升级前已经保存的采购记录会把手续费字段默认为 RM0.00，不会猜测或自动重分类旧交易。若旧记录的 MYR 总额确实包含手续费，应依据原始付款凭证逐笔更正会计分类，不要重复创建一笔采购。

**注意：** 如果公司先把业务资金转到你的私人户口，再由你代付 MooGold，不要选「个人资金垫付」。应先建立 Owner Clearing 转款，再用 Owner Clearing 余额记录供应商 Prepayment。只有真正来自你自有资金的充值才使用「老板个人资金垫付」。API 消耗时才确认对应订单 COGS。

MooGold API 一般自动写 COGS；异常去 **供应商订单** 重试。
---

## 8. 月末关账顺序

1. 网关结算 → 同步上月 BNM  
2. 回填已支付订单  
3. 退款对齐（订单 + 会计）  
4. 淘宝单补 COGS  
5. 按银行结单创建结算  
6. 预存款充值/平台费/对账单  
7. 日记账补广告等  
8. P&L 页：生成本月 P&L → **一键导出当月全表**  
9. 文件夹放入：系统 CSV + BNM PDF + 银行结单 + 网关 Payout + 供应商发票  

年底：同页 **年度 P&L 汇总**。

---

## 9. 填分还是块

| 位置 | 单位 |
|------|------|
| 手动开单「金额（元）」 | 块 |
| 结算实收/手续费/冲减 | 块 |
| 日记账金额 | 块（支出为负） |
| 预存充值/手续费 | 块 |
| 汇率 JSON 4.72 | 1 外币→MYR |

---

## 10. 填错

GL 用**反向分录**冲正；结算问题用会计调整；漏 acctSale 用**回填**。禁止物理删订单。

---

*按钮文案以 `pages/@adminPath/accounting/*` 为准；侧栏缺项可直接打开上表 URL。*


---

## 11. 数字资产与钱包对账（Paymegate / MetaMask / Luno / MooGold）

入口：**数字资产账本** → `/{adminPath}/accounting/digital-assets`。

### A. 先建立独立账户

每个「平台 / 钱包 + 币种 + 网络」建立一个账户，不要把同一个 USDT 的不同网络混成一个余额。例如：

- Paymegate · USDT · PAYOUT_NETWORK（按 Paymegate 实际提现网络填写）
- MetaMask · USDT · ETHEREUM（或实际 EVM 网络）
- MetaMask · USDT · TRON（仅在 MetaMask 当前版本显示 TRON 网络及对应 TRC20 资产时）
- TronLink · USDT · TRON（如使用 TronLink，则单独建立账户）
- Luno · USDT · TRC20（以 Luno 实际支持的充值网络为准）
- Luno · MYR · FIAT

MYR 账户必须使用 `FIAT` 网络。账户建立后，第一次录入真实余额时用「期初余额」，并选择正确的抵销账户；不要把账户当前余额直接当成本期收入。

### B. Paymegate 收款后提现到钱包

1. Paymegate 订单成功后，Sparkpay 原本的销售账会按订单 AUD/USD 和交易日汇率记录销售收入。
2. 只有在 Paymegate Wallet / Payout 记录确认实际发出了多少 USDT/USDC，以及链上已到账后，才用「收到资产 / Paymegate 提现」登记。
3. 目标选择实际钱包、资产和网络；对方会计账户选择对应的 Paymegate Clearing。MetaMask 目前的官方帮助中心已列出 TRON 网络支持；只有在你的钱包界面明确显示 TRON 网络及对应的 TRON 地址时，才用该地址。
4. 如 Paymegate 已从余额扣除手续费，先记录一笔「手续费」：不选钱包来源，选择 Paymegate Clearing 作为对方账户，手续费数量 / 币种按结算单填写，MYR 金额填写实际扣款。
5. 再登记实际提现：输入实际到账数量、按到账日可核实汇率换算的「收到资产 MYR 估值」，并填写「冲减 Paymegate Clearing 的 MYR 账面金额」（按扣完已单独记录手续费后的 payout amount）。保留 Paymegate payout reference、链上 Tx Hash 和截图。
6. 两个 MYR 金额不一定相等：收到币的公允价值记入钱包资产；Clearing 金额用于冲减网关应收余额。差额由系统记入已实现汇兑 / 数字资产损益，不重复记销售收入。清算账户余额不足时系统会拒绝这笔抵扣。

这笔是「网关清算资产 → 钱包数字资产」的转移，不是第二次销售收入。

### C. MetaMask、Luno 之间的转账 / 跨链 / 兑换

- 同一币种在同一网络的钱包转账，使用「钱包转账」。
- 同一币种跨网络桥接，例如 EVM USDT → TRC20 USDT，也使用「钱包转账 / 跨链桥接」。系统沿用 FIFO 成本，不自动产生处置损益。
- 不同币种兑换，例如 USDT → USDC，使用「币币兑换」；录入实际转出量、实际收到量，以及收到资产的 MYR 公允价值 / 成交价值。
- 真正卖币换 MYR，使用「出售换 MYR」，目标必须是 Luno MYR / FIAT 账户。
- Gas、交易平台或兑换手续费另记一笔「手续费」，以实际扣费资产、数量及凭证为准。钱包币支付的手续费要填发生日 MYR 市场价值；系统以 FIFO 取得成本，按市场价值记费用，并计算两者的已实现损益。网关从清算余额扣除的手续费则选 Paymegate Clearing，按对账单的 MYR 扣款金额记账。不要把手续费混入币的转账数量，也不要重复扣费。

系统使用 FIFO 追踪每个账户、币种及网络的 MYR 成本；转移会带走原成本，兑换和出售会计算处置损益。每笔交易应保存平台成交记录、时间、金额、汇率来源、钱包地址及 Tx Hash。

### D. Luno 换回 MYR 并提现银行

1. 先用「出售换 MYR」记录加密货币卖出，目标为 Luno MYR / FIAT，输入实际成交收到的 MYR。
2. Luno 提现手续费若另扣，独立记录。
3. 银行实际到账后，使用「Luno MYR 提现到银行」，来源为 Luno MYR / FIAT，对方账户选实际银行账户。此动作只转移资产，不再次确认收入。
4. 核对 Luno 交易记录和银行流水；提现金额须与 Luno MYR 账户余额对应。

### E. 用 USDT-TRC20 充值 MooGold

1. 在页面「生成 MooGold USDT-TRC20 Reload 订单」选择已启用的 MooGold supplier account，输入充值金额。
2. 系统只向 MooGold API 创建 reload request，返回 order ID、指定金额和一次性 TRON 收款地址；**系统不会自动转币**。
3. 你必须在外部钱包明确选择 **TRON / TRC20**，确认收款地址是 MooGold 返回的 `T...` TRON 地址，再核对金额后自行发送。不要把 Ethereum / Base / BSC 等 EVM 网络的 USDT 直接发送到 TRC20 地址。
4. 确认链上交易和 MooGold 钱包已入账后，在资金动作选「USDT 充值供应商」，来源选实际转出的 USDT-TRC20 钱包，数量填实际发送量，供应商选 `moogold`，参考号填 MooGold Reload Order ID，Tx Hash 填链上交易哈希。
5. MYR 预付款价值应按实际充值时可核实的 USDT→MYR 估值填写。系统将数字资产转入「供应商预付款」资产；**充值时不直接记 COGS**。后续 MooGold API 订单消耗仍由现有供应商履约成本逻辑记录 COGS。

### F. 关账及凭证

月末使用原有「日记账与 P&L」→「一键下载 ZIP」。归档包新增 `21_digital_asset_events.csv`，保留事件数量、网络、参考号、Tx Hash、FIFO 成本、MYR 估值、处置损益和关联日记账编号。

**重要：** 该模块是人工核验后的数量账本和 MYR 会计记录，不是链上钱包管理器；不会保存私钥、自动签名或广播转账。LHDN 对数字货币交易的税务性质仍须根据实际持有目的、交易频率及业务事实判断。账本提供可追溯证据，不自动决定资本 / 收入性质，也不保证费用可扣税；月结时应把交易所报表、钱包记录、区块链浏览器凭证、付款凭证及银行结单一并保存。
