<template>
  <section class="flex w-full flex-col gap-6">
    <AdminPageHeader />
    <div class="rounded-lg border bg-card p-4 text-sm">
      <p class="font-semibold">用途与记账边界</p>
      <p class="mt-1 text-muted-foreground">此页记录数字资产账目。钱包保管方（例如 Turnkey）与收款来源 / 入账渠道（例如 Paymegate）是两个独立字段：Turnkey 控制你的钱包签名，Paymegate 只是把客户款项付到该钱包的通道。每个网络、每种 Token 都要单独建账；不会读取 MetaMask 私钥或助记词。</p>
    </div>

    <section class="rounded-xl border bg-card p-4 space-y-4">
      <div>
        <h2 class="text-base font-semibold">1. 账户 / 钱包</h2>
        <p class="text-xs text-muted-foreground">每个账户代表同一钱包地址下的一种资产和一条网络。例如 Sparkpay Turnkey · USDC · Base 与 Sparkpay Turnkey · USDC · Ethereum 必须分开。EVM 资产必须填写准确 Token 合约；原生币（ETH / BNB / POL / AVAX）不填写合约。</p>
      </div>
      <div class="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        <div class="grid gap-1"><label class="text-xs font-medium">账户名称</label><Input v-model="accountForm.accountName" placeholder="例如 MetaMask 主钱包 - USDT" /></div>
        <div class="grid gap-1"><label class="text-xs font-medium">钱包保管方 / 签名控制方</label>
          <select v-model="accountForm.custodianKey" class="h-9 rounded-md border bg-background px-3 text-sm">
            <option value="TURNKEY">Turnkey（Sparkpay 钱包）</option><option value="METAMASK">MetaMask</option><option value="TRONLINK">TronLink</option><option value="LUNO">Luno</option><option value="MOOGOLD">MooGold</option><option value="OTHER">其他</option>
          </select>
        </div>
        <div class="grid gap-1"><label class="text-xs font-medium">收款来源 / 入账渠道</label>
          <select v-model="accountForm.providerKey" class="h-9 rounded-md border bg-background px-3 text-sm">
            <option value="PAYMEGATE">Paymegate（EVM 收款）</option><option value="METAMASK">MetaMask 手动转入</option><option value="TRONLINK">TronLink 手动转入</option><option value="LUNO">Luno</option><option value="MOOGOLD">MooGold</option><option value="OTHER">其他 / 未指定</option>
          </select>
        </div>
        <div class="grid gap-1"><label class="text-xs font-medium">资产代码</label><Input v-model="accountForm.assetSymbol" placeholder="USDT / USDC / ETH / MYR" /></div>
        <div class="grid gap-1"><label class="text-xs font-medium">网络</label><Input v-model="accountForm.network" placeholder="TRC20 / ETHEREUM / BASE / FIAT" /></div>
        <div class="grid gap-1 md:col-span-2"><label class="text-xs font-medium">钱包地址 / 账户标识</label><Input v-model="accountForm.walletAddress" placeholder="EVM 统一地址：0x… / TRON：T… / Luno account reference" /></div>
        <div class="grid gap-1 md:col-span-3"><label class="text-xs font-medium">Token 合约地址（ERC-20 必填；原生币留空）</label><Input v-model="accountForm.tokenContractAddress" placeholder="例如 Base USDC：0x833589…da02913；ETH / BNB / POL / AVAX 留空" /></div>
        <div class="grid gap-1 md:col-span-3"><label class="text-xs font-medium">备注</label><Input v-model="accountForm.notes" placeholder="账户用途、归属及凭证说明" /></div>
      </div>
      <div class="flex flex-wrap gap-2"><Button :disabled="savingAccount" @click="saveAccount">{{ savingAccount ? "保存中..." : "创建数字资产账户" }}</Button><Button variant="outline" :disabled="loading" @click="load">刷新账户与流水</Button></div>
      <div class="overflow-x-auto">
        <table class="w-full min-w-[900px] text-sm">
          <thead class="text-left text-muted-foreground"><tr><th class="py-2">账户</th><th>钱包保管方</th><th>收款来源</th><th>资产 / 网络</th><th>Token 合约</th><th>数量余额</th><th class="text-right">账面价值 (MYR)</th><th>地址</th></tr></thead>
          <tbody>
            <tr v-for="a in accounts" :key="a.accountId" class="border-t">
              <td class="py-2 font-medium">{{ a.accountName }}</td><td>{{ a.custodianKey || "—" }}</td><td>{{ a.providerKey || "—" }}</td><td>{{ a.assetSymbol }} / {{ a.network }}</td><td class="max-w-[180px] truncate font-mono text-xs">{{ a.tokenContractAddress || "原生币 / 无合约" }}</td><td class="font-mono">{{ a.balanceQuantity }}</td><td class="text-right tabular-nums">{{ money(a.balanceMyr) }}</td><td class="max-w-[220px] truncate font-mono text-xs">{{ a.walletAddress || "—" }}</td>
            </tr>
            <tr v-if="!accounts.length"><td colspan="8" class="py-6 text-center text-muted-foreground">尚未建立数字资产账户</td></tr>
          </tbody>
        </table>
      </div>
    </section>

    <section id="digital-asset-event-form" class="rounded-xl border bg-card p-4 space-y-4">
      <div>
        <h2 class="text-base font-semibold">2. 记录资金动作</h2>
        <p class="text-xs text-muted-foreground">数量按代币实际精度录入；MYR 估值须根据交易当时的可核实价格 / 汇率填写。链上 Gas Fee 另记为一笔 FEE。</p>
      </div>
      <div class="grid gap-3 md:grid-cols-3">
        <div class="grid gap-1"><label class="text-xs font-medium">动作</label>
          <select v-model="eventForm.eventType" class="h-9 rounded-md border bg-background px-3 text-sm">
            <option value="OPENING_BALANCE">期初余额</option><option value="RECEIPT">收到数字资产 / Paymegate 提现</option><option value="TRANSFER">钱包转账</option><option value="EXCHANGE">币币兑换</option><option value="SALE">卖币换 MYR</option><option value="SUPPLIER_TOPUP">USDT 充值供应商</option><option value="FIAT_WITHDRAWAL">Luno MYR 提现到银行</option><option value="FEE">手续费</option>
          </select>
        </div>
        <div class="grid gap-1"><label class="text-xs font-medium">发生日期</label><Input v-model="eventForm.eventDate" type="datetime-local" /></div>
        <div class="grid gap-1"><label class="text-xs font-medium">数量（转出 / 收到的原币）</label><Input v-model="eventForm.quantity" inputmode="decimal" placeholder="例如 25.50" /></div>
      </div>

      <div v-if="needsSource" class="grid gap-1 md:max-w-xl"><label class="text-xs font-medium">来源账户</label>
        <select v-model="eventForm.sourceAccountId" class="h-9 rounded-md border bg-background px-3 text-sm"><option value="">选择来源账户</option><option v-for="a in accounts" :key="a.accountId" :value="a.accountId">{{ accountLabel(a) }}</option></select>
      </div>
      <div v-if="needsDestination" class="grid gap-1 md:max-w-xl"><label class="text-xs font-medium">目标数字资产账户</label>
        <select v-model="eventForm.destinationAccountId" class="h-9 rounded-md border bg-background px-3 text-sm"><option value="">选择目标账户</option><option v-for="a in accounts" :key="a.accountId" :value="a.accountId">{{ accountLabel(a) }}</option></select>
      </div>
      <div v-if="needsCounter" class="grid gap-1 md:max-w-xl"><label class="text-xs font-medium">对方会计账户（例如 Paymegate Clearing / Luno MYR / 银行）</label>
        <select v-model="eventForm.counterAccountId" class="h-9 rounded-md border bg-background px-3 text-sm"><option value="">选择会计账户</option><option v-for="a in contraAccounts" :key="a.accountId" :value="a.accountId">{{ a.accountName }} · {{ a.accountType }}</option></select>
      </div>

      <div v-if="eventForm.eventType === 'EXCHANGE' || eventForm.eventType === 'SALE'" class="grid gap-3 md:grid-cols-3 rounded-md bg-muted/40 p-3">
        <div class="grid gap-1"><label class="text-xs font-medium">实际收到数量</label><Input v-model="eventForm.outputQuantity" inputmode="decimal" placeholder="例如 24.98" /></div>
        <div class="grid gap-1"><label class="text-xs font-medium">实际收到价值 (MYR)</label><Input v-model.number="eventForm.outputValueMyr" type="number" min="0" step="0.01" placeholder="成交金额或收到资产的 MYR 估值" /></div>
        <p class="self-end text-xs text-muted-foreground md:col-span-1">SALE 的目标账户必须是 Luno MYR / FIAT 账户；EXCHANGE 的目标账户为收到的新币种及网络。</p>
      </div>
      <div v-if="eventForm.eventType === 'RECEIPT'" class="grid gap-1 md:max-w-sm">
        <label class="text-xs font-medium">冲减对方清算账户的 MYR 账面金额（Paymegate Clearing）</label>
        <Input v-model.number="eventForm.counterValueMyr" type="number" min="0" step="0.01" placeholder="留 0 则默认等于收到资产估值" />
        <p class="text-xs text-muted-foreground">收到资产估值与冲减清算账户金额不同，差额会进入已实现汇兑 / 处置损益。</p>
      </div>
      <div v-if="eventForm.eventType === 'OPENING_BALANCE' || eventForm.eventType === 'RECEIPT' || eventForm.eventType === 'SUPPLIER_TOPUP'" class="grid gap-1 md:max-w-sm">
        <label class="text-xs font-medium">{{ eventForm.eventType === 'SUPPLIER_TOPUP' ? '供应商预存入账价值 (MYR)' : '收到资产 / 期初资产价值 (MYR)' }}</label>
        <Input v-model.number="eventForm.outputValueMyr" type="number" min="0" step="0.01" placeholder="按发生日估值" />
      </div>
      <div v-if="eventForm.eventType === 'FEE' && eventForm.sourceAccountId" class="grid gap-1 md:max-w-sm">
        <label class="text-xs font-medium">手续费资产按发生时市场价值折合 MYR</label>
        <Input v-model.number="eventForm.outputValueMyr" type="number" min="0" step="0.01" placeholder="例如 2.35" />
        <p class="text-xs text-muted-foreground">系统按 FIFO 取得代币成本；费用按当时 MYR 价值入账，差额计入数字资产已实现损益。</p>
      </div>
      <div v-if="eventForm.eventType === 'FEE' && !eventForm.sourceAccountId" class="grid gap-3 md:grid-cols-3">
        <div class="grid gap-1"><label class="text-xs font-medium">手续费币种</label><Input v-model="eventForm.assetSymbol" placeholder="USD / AUD / USDT" /></div>
        <div class="grid gap-1"><label class="text-xs font-medium">手续费网络 / 类型</label><Input v-model="eventForm.network" placeholder="OFFCHAIN / ETHEREUM / TRC20" /></div>
        <div class="grid gap-1"><label class="text-xs font-medium">手续费折合 MYR</label><Input v-model.number="eventForm.outputValueMyr" type="number" min="0" step="0.01" /></div>
      </div>
      <div v-if="eventForm.eventType === 'SUPPLIER_TOPUP'" class="grid gap-3 md:grid-cols-3">
        <div class="grid gap-1"><label class="text-xs font-medium">供应商</label><Input v-model="eventForm.supplierKey" /></div>
        <div class="grid gap-1"><label class="text-xs font-medium">MooGold Reload Order ID / 参考号</label><Input v-model="eventForm.supplierReference" /></div>
        <p class="self-end text-xs text-muted-foreground">此动作会将 USDT 资产转入供应商预付款资产；不会立即计入 COGS。</p>
      </div>
      <div class="grid gap-3 md:grid-cols-2">
        <div class="grid gap-1"><label class="text-xs font-medium">交易哈希 / 平台流水号</label><Input v-model="eventForm.txHash" placeholder="Blockchain Tx Hash 或 Paymegate / Luno reference" /></div>
        <div class="grid gap-1"><label class="text-xs font-medium">对方地址（可选）</label><Input v-model="eventForm.counterpartyAddress" /></div>
        <div class="grid gap-1"><label class="text-xs font-medium">估值来源</label><Input v-model="eventForm.exchangeRateSource" placeholder="Luno trade history / exchange receipt / quoted rate" /></div>
        <div class="grid gap-1"><label class="text-xs font-medium">凭证链接 / 文件编号</label><Input v-model="eventForm.evidenceRef" /></div>
        <div class="grid gap-1 md:col-span-2"><label class="text-xs font-medium">备注</label><Input v-model="eventForm.notes" placeholder="例如链上确认数、成交单号、付款用途、相关订单号" /></div>
      </div>
      <div class="flex flex-wrap gap-2"><Button :disabled="savingEvent" @click="saveEvent">{{ savingEvent ? "记账中..." : "记录这笔数字资产流水" }}</Button><span class="self-center text-xs text-muted-foreground">所有登记都会生成审计记录及平衡的 MYR 分录。</span></div>
    </section>

    <section class="rounded-xl border bg-card p-4 space-y-4">
      <div><h2 class="text-base font-semibold">3. 生成 MooGold USDT-TRC20 Reload 订单</h2><p class="text-xs text-muted-foreground">只向 MooGold 请求单次充值地址和应付金额。此步骤不会发送任何 USDT。请务必在外部钱包选择 TRON / TRC20 网络并核对地址、金额后自行转账。</p></div>
      <div class="grid gap-3 md:grid-cols-3">
        <div class="grid gap-1"><label class="text-xs font-medium">MooGold 供应商账户</label><select v-model="reloadForm.supplierAccountId" class="h-9 rounded-md border bg-background px-3 text-sm"><option value="">选择账户</option><option v-for="s in moogoldAccounts" :key="s.id" :value="s.id">{{ s.name }}</option></select></div>
        <div class="grid gap-1"><label class="text-xs font-medium">充值金额 (USDT)</label><Input v-model="reloadForm.amountUsdt" inputmode="decimal" placeholder="例如 50.00" /></div>
        <div class="flex items-end"><Button :disabled="creatingReload" @click="createReload">{{ creatingReload ? "请求中..." : "向 MooGold 创建充值订单" }}</Button></div>
      </div>
      <div v-if="reloadResult" class="rounded-md border p-3 space-y-2 text-sm">
        <div class="flex flex-wrap gap-2 justify-between"><p class="font-semibold">充值订单已创建（尚未付款）</p><p class="font-mono">Order ID: {{ reloadResult.orderId }}</p></div>
        <p>支付网络：<strong>TRON / TRC20</strong> · 应付：<strong>{{ reloadResult.amount }}</strong> · 钱包币种：{{ reloadResult.walletCurrency }}</p>
        <div class="break-all rounded bg-muted p-2 font-mono text-xs">{{ reloadResult.paymentAddress }}</div>
        <div class="flex flex-wrap gap-2"><Button size="sm" variant="outline" @click="copy(reloadResult.paymentAddress)">复制充值地址</Button><Button size="sm" variant="outline" @click="copy(reloadResult.amount)">复制金额</Button><Button size="sm" variant="outline" @click="copy(reloadResult.orderId)">复制订单号</Button><Button size="sm" @click="prepareReloadTopup">供应商确认到账后，预填 Top Up 记账</Button></div>
        <p v-if="reloadResult.myrEstimate" class="text-xs text-muted-foreground">系统参考估值：RM {{ money(reloadResult.myrEstimate.amountMyr) }}（USD/MYR {{ reloadResult.myrEstimate.rateToMyr }} · {{ reloadResult.myrEstimate.yearMonth }} · {{ reloadResult.myrEstimate.source }}）。这是估值，不代表 MooGold 已到账。</p>
        <p v-else class="text-xs text-muted-foreground">当前没有可用 USD/MYR 月汇率，暂时无法计算 MYR 估值。</p>
        <p class="text-xs text-muted-foreground">创建充值订单不会入账。转账并确认 MooGold 已实际到账后，点击「预填 Top Up 记账」；核对实际转出数量、MYR 估值及链上 Tx Hash，再保存。保存后系统会自动增加 MooGold MYR 预存款，不需要再录入第二笔充值。</p>
      </div>
    </section>

    <section class="rounded-xl border bg-card p-4 space-y-4">
      <div class="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 class="text-base font-semibold">4. SideShift 跨链直充 MooGold</h2>
          <p class="mt-1 text-xs text-muted-foreground">系统会比较已入账 USDC/USDT 和原生币的 SideShift 固定报价。自动签名只会使用 Worker/Turnkey 双重白名单内的资产；默认仅开放 Base USDC，原生币白名单默认为空。最终均结算到 MooGold 动态 USDT-TRC20 地址。</p>
        </div>
        <Button size="sm" variant="outline" :disabled="sideShiftLoading" @click="loadSideShiftReloads">刷新状态</Button>
      </div>
      <div v-if="!sideShiftConfigured" class="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">
        SideShift 尚未配置。需要在 Cloudflare Worker Secrets 设置 API 凭证、Affiliate ID，以及 Sparkpay 自己的 Turnkey EVM 钱包地址（同时作为 Paymegate 的收款地址）。Paymegate 是收款渠道，不是钱包保管方。当前不会创建实际交易。
      </div>
      <div class="rounded-lg bg-muted/30 p-3 text-xs">
        <p class="font-semibold">自动签名支持配置白名单内的 7 条 EVM 网络 USDC/USDT，以及单独获准的原生 ETH/BNB/POL/AVAX。稳定币和原生币使用不同白名单；默认只有 Base USDC，原生币白名单为空。新增来源必须先在 Turnkey 建立对应限制策略，再加入 Worker 白名单并逐项完成签名自检。若签名结果不明或已有交易 Hash，系统绝不会自动重签，必须先核对原交易。自动报价会按不同币种的估算美元成本比较 SideShift 实时固定报价，不直接比较币数量。</p>
        <p class="mt-1">系统会独立核验网络、合约、收款地址和精确金额，并记录实际 Gas 费用。固定报价约 15 分钟失效；钱包必须有对应网络原生 Gas，且账本需要有同一收款地址、同一网络的原生币资产账户与余额记录。若 Gas 是你手动转入的，请先在账本登记期初资产。不要向 MooGold 地址直接发送来源 EVM 资产。</p>
        <p class="mt-1 text-muted-foreground">稳定币需在 Turnkey → Security → Smart Contract Interfaces 为每个 Token 合约上传 ERC-20 transfer ABI，再设置限制钱包、链 ID、Token 合约、transfer 方法和单笔最大数量；原生币使用独立策略限制链 ID、最大 eth.tx.value、Gas 和空 calldata。SideShift 每笔地址动态变化，当前仍由 Worker 核对该笔实时地址和精确金额。只有匹配策略已 Active 且逐项通过签名自检后，才可考虑启用自动转账；不要把助记词或钱包私钥放入 Worker Secrets。</p>
      </div>
      <div class="rounded-lg border p-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div class="space-y-1">
          <p class="text-sm font-semibold">Turnkey EVM 资产签名器自检</p>
          <p class="text-xs text-muted-foreground">选择一个已加入 Worker 白名单的网络和稳定币/原生币，测试零金额自转交易签名。不会广播或保存签名内容，不会发生链上转账或 Gas 扣费；但会在 Turnkey 中产生一条签名 Activity。每条网络/资产组合都应单独测试。</p>
          <p v-if="turnkeySignerTestAt" class="text-xs" :class="turnkeySignerTestOk ? 'text-emerald-600' : 'text-destructive'">{{ turnkeySignerTestOk ? "最近一次签名成功（未广播）" : "最近一次签名测试失败" }} · {{ turnkeySignerTestAt }}</p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <select v-model="turnkeyTestAssetAccountId" class="h-9 min-w-[180px] rounded-md border bg-background px-3 text-sm">
            <option v-for="asset in turnkeyPreflightAssets" :key="asset.accountId" :value="asset.accountId">{{ asset.network }} · {{ asset.assetSymbol }}</option>
          </select>
          <Button size="sm" variant="outline" :disabled="turnkeySignerTesting || !selectedTurnkeyPreflightAsset" @click="testTurnkeySigner">
            {{ turnkeySignerTesting ? "签名测试中..." : "测试所选资产" }}
          </Button>
        </div>
      </div>
      <div class="rounded-lg border p-3 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p class="text-sm font-semibold">批量签名自检</p>
            <p class="text-xs text-muted-foreground">按顺序测试 Worker 白名单中的全部稳定币和原生币（最多 21 项）。每项独立记录结果；只签名、不广播、不扣链上 Gas。</p>
          </div>
          <Button size="sm" :disabled="turnkeyBatchTesting || !(turnkeyAutomationAssets.length + turnkeyNativeAutomationAssets.length)" @click="testAllTurnkeySigners">
            {{ turnkeyBatchTesting ? "批量测试中..." : `测试全部 ${turnkeyAutomationAssets.length + turnkeyNativeAutomationAssets.length} 项` }}
          </Button>
        </div>
        <div v-if="turnkeyBatchResult" class="space-y-2">
          <p class="text-xs font-medium">最近批量结果：成功 {{ turnkeyBatchResult.succeeded }} / {{ turnkeyBatchResult.total }}，失败 {{ turnkeyBatchResult.failed }} · {{ new Date(turnkeyBatchResult.testedAt).toLocaleString("zh-MY", { timeZone: "Asia/Kuala_Lumpur" }) }}</p>
          <div class="max-h-64 overflow-y-auto rounded border">
            <div v-for="item in turnkeyBatchResult.results" :key="`${item.network}:${item.assetSymbol}`" class="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2 text-xs last:border-b-0">
              <span class="font-medium">{{ item.network }} · {{ item.assetSymbol }}</span>
              <span :class="item.status === 'SIGNED_NOT_BROADCAST' ? 'text-emerald-600' : 'text-destructive'">{{ item.status === 'SIGNED_NOT_BROADCAST' ? '签名成功（未广播）' : `失败：${item.errorCode || 'UNKNOWN'}${item.errorDetail && item.errorDetail !== item.errorCode ? ` · ${item.errorDetail}` : ''}` }}</span>
            </div>
          </div>
        </div>
      </div>
      <div class="rounded-lg border p-3 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p class="text-sm font-semibold">MooGold 自动补充余额策略（默认关闭）</p>
            <p class="text-xs text-muted-foreground">每 5 分钟检查一次实时 MYR 余额。仅当恰好有一个启用的 MooGold 供应商账户时运行；低于最低余额时按目标余额计算 USDT，单笔上限、每日上限和冷却时间均在服务器端强制执行。</p>
          </div>
          <label class="flex items-center gap-2 text-sm font-medium">
            <input v-model="autoReloadPolicy.enabled" type="checkbox" />
            启用自动补充
          </label>
        </div>
        <div v-if="turnkeyRejectionHold" class="rounded-md border border-amber-500/50 bg-amber-500/5 p-3 space-y-1 text-sm">
          <p class="font-semibold text-amber-700">自动补款已暂停：Turnkey 明确拒绝了上一次签名请求</p>
          <p class="text-xs text-muted-foreground">这笔请求没有广播交易。常见原因包括 Turnkey 签名额度耗尽或权限/策略拒绝。请先在 Turnkey Dashboard 修复额度或策略；确认后重新保存本策略，作为管理员恢复确认。旧 SideShift reload 已终止，不会被重签。恢复后仍遵守每日预算、单笔上限和冷却时间。</p>
          <p v-if="turnkeyRejectionErrorCode" class="break-all font-mono text-xs text-destructive">{{ turnkeyRejectionErrorCode }}</p>
        </div>
        <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div class="grid gap-1"><label class="text-xs font-medium">最低余额触发值 (MYR)</label><Input v-model.number="autoReloadPolicy.minimumBalanceMyr" type="number" min="0" step="0.01" /></div>
          <div class="grid gap-1"><label class="text-xs font-medium">目标余额 (MYR)</label><Input v-model.number="autoReloadPolicy.targetBalanceMyr" type="number" min="0" step="0.01" /></div>
          <div class="grid gap-1"><label class="text-xs font-medium">单笔最高补充 (MYR)</label><Input v-model.number="autoReloadPolicy.maxReloadMyr" type="number" min="0" step="0.01" /></div>
          <div class="grid gap-1"><label class="text-xs font-medium">每日最高预算 (MYR)</label><Input v-model.number="autoReloadPolicy.maxDailyReloadMyr" type="number" min="0" step="0.01" /></div>
          <div class="grid gap-1"><label class="text-xs font-medium">冷却时间 (分钟)</label><Input v-model.number="autoReloadPolicy.cooldownMinutes" type="number" min="1" step="1" /></div>
          <div class="grid gap-1"><label class="text-xs font-medium">MYR / USDT 汇率上限</label><Input v-model.number="autoReloadPolicy.maximumUsdtMyrRate" type="number" min="0.01" step="0.01" placeholder="例如 4.80" /></div>
        </div>
        <p class="text-xs text-muted-foreground">汇率上限必须高于当前 BNM USD/MYR 汇率。系统按此上限向下取整 USDT 数量，宁可略低于目标，也不会因汇率变化突破已批准的 MYR 单笔/每日预算。自动补充会从已配置 Turnkey 策略的白名单 USDC/USDT 或原生币来源中选择；稳定币来源必须另有同链原生 Gas，原生币来源会先扣除预留 Gas。Turnkey 可以解析 EVM 收款地址、原生金额和链 ID；ERC-20 还需先在 Turnkey 上传每个 Token 合约的 transfer ABI，才能独立限制 transfer 方法及最大 token 数量。SideShift 每笔使用动态地址，当前 Worker 仍核对实时订单的确切地址和金额。启用前还必须配置 SIDESHIFT_AUTOMATION_USER_IP、SIDESHIFT_AUTO_MAX_GAS_FEE_MYR，并完成相应 Turnkey 策略审核及逐项签名自检。缺少任一条件、存在多个启用的 MooGold 账户或没有可用白名单资产/Gas 时不会创建自动充值。</p>
        <p class="text-xs text-muted-foreground">TRON 到账后，系统会自动核验链上付款并轮询 MooGold MYR 余额。只有充值前后差额与报价预期相符，才会自动生成原有 FIFO / Supplier Prepaid 会计记录、完成充值并释放排队订单；差额不符或余额暂未更新时会继续等待或转人工核对。</p>
        <div v-if="unknownSupplierSubmissions.length" class="rounded-md border border-amber-500/40 bg-amber-500/5 p-3 space-y-2">
          <p class="text-sm font-semibold text-amber-700">有 {{ unknownSupplierSubmissions.length }} 笔 MooGold 请求结果不确定，自动及手动充值已被安全锁定。</p>
          <div v-for="claim in unknownSupplierSubmissions" :key="claim.claimId" class="flex flex-wrap items-center justify-between gap-2 border-t pt-2 text-xs">
            <div><p class="font-medium">{{ claim.claimId }} · MYR 预算 RM{{ money(claim.requestedMyrMinor / 100) }} · {{ claim.requestedUsdt || "USDT 未知" }}</p><p class="text-muted-foreground">{{ claim.createdAt }} · {{ claim.errorCode || "需要核对 MooGold 订单历史" }}</p></div>
            <Button size="sm" variant="outline" @click="resolveUnknownSupplierSubmission(claim.claimId)">核对无订单后解除锁</Button>
          </div>
          <p class="text-xs text-muted-foreground">仅在确认 MooGold 没有创建该订单后才能解除。若订单存在或无法确定，请保留锁并联系技术人员恢复，切勿再次充值。</p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <Button size="sm" :disabled="sideShiftPolicySaving" @click="saveSideShiftAutoReloadPolicy">{{ sideShiftPolicySaving ? "保存中..." : "保存自动补充策略" }}</Button>
          <span class="text-xs text-muted-foreground">策略修改会写入管理员审计记录；默认关闭，不会因部署而自动启用。</span>
        </div>
      </div>
      <div class="grid gap-3 md:grid-cols-4">
        <div class="grid gap-1">
          <label class="text-xs font-medium">Sparkpay Turnkey EVM 资产（Paymegate 收款）</label>
          <select v-model="sideShiftForm.sourceAssetAccountId" class="h-9 rounded-md border bg-background px-3 text-sm">
            <option value="AUTO">自动选择已配置白名单的固定报价路线</option>
            <option value="">选择已到账资产</option>
            <option v-for="a in paymegateEvmAssetAccounts" :key="a.accountId" :value="a.accountId">
              {{ a.assetSymbol }} / {{ a.network }} · 可用 {{ a.balanceQuantity }}
            </option>
          </select>
          <p v-if="sideShiftForm.sourceAssetAccountId === 'AUTO'" class="text-[11px] text-muted-foreground">比较当前已入账 USDC / USDT / 原生币的固定报价路线；只有 Worker 白名单与 Turnkey 策略均允许的来源才能自动签名。</p>
          <p v-else-if="sideShiftForm.sourceAssetAccountId" class="text-[11px] text-muted-foreground break-all">{{ paymegateEvmAssetAccounts.find(a => a.accountId === sideShiftForm.sourceAssetAccountId)?.tokenContractAddress || "原生币（无 Token 合约）" }}</p>
        </div>
        <div class="grid gap-1">
          <label class="text-xs font-medium">MooGold 供应商账户</label>
          <select v-model="sideShiftForm.supplierAccountId" class="h-9 rounded-md border bg-background px-3 text-sm">
            <option value="">选择账户</option>
            <option v-for="s in moogoldAccounts" :key="s.id" :value="s.id">{{ s.name }}</option>
          </select>
        </div>
        <div class="grid gap-1">
          <label class="text-xs font-medium">目标充值金额（USDT-TRC20）</label>
          <Input v-model="sideShiftForm.amountUsdt" inputmode="decimal" placeholder="例如 100.00" />
        </div>
        <div class="flex items-end">
          <Button :disabled="!sideShiftConfigured || sideShiftCreating || !sideShiftForm.supplierAccountId || !paymegateEvmAssetAccounts.length || !sideShiftForm.amountUsdt.trim()" @click="createSideShiftReload">
            {{ sideShiftCreating ? "创建中..." : "创建跨链充值订单" }}
          </Button>
        </div>
      </div>
      <div v-if="sideShiftRows.length" class="overflow-x-auto">
        <table class="w-full min-w-[900px] text-xs">
          <thead class="text-left text-muted-foreground">
            <tr><th class="py-2">创建时间</th><th>MooGold 订单</th><th>SideShift 状态</th><th>来源资产 → SideShift</th><th>目标 USDT (TRON)</th><th>交易凭证</th><th>操作</th></tr>
          </thead>
          <tbody>
            <tr v-for="r in sideShiftRows" :key="r.reloadId" class="border-t align-top">
              <td class="py-2 whitespace-nowrap">{{ new Date(r.createdAt).toLocaleString("zh-MY", { timeZone: "Asia/Kuala_Lumpur" }) }}</td>
              <td class="font-mono">{{ r.moogoldOrderId }}</td>
              <td>
                <div class="font-medium">{{ r.status === "SETTLED_PENDING_CONFIRMATION" && r.supplierCreditStatus === "PAYMENT_CONFIRMED" ? "TRON 付款已核验，正在自动核对 MooGold 余额" : sideShiftStatusLabel(r.status) }}</div>
                <div class="text-muted-foreground">{{ r.sideShiftStatus || "—" }}</div>
                <div v-if="r.supplierCreditStatus" class="text-muted-foreground">MooGold 预付款：{{ sideShiftCreditStatusLabel(r.supplierCreditStatus) }}</div>
                <div v-if="r.errorCode" class="max-w-[220px] break-words text-destructive">{{ r.errorCode }}</div>
              </td>
              <td>
                <div class="font-semibold">{{ r.depositAmount || "—" }} {{ r.depositCoin || "—" }} / {{ r.depositNetwork || "—" }}</div>
                <div v-if="r.depositTokenContractAddress" class="max-w-[220px] break-all font-mono text-muted-foreground">{{ r.depositTokenContractAddress }}</div>
                <div v-if="r.walletTransferStatus" class="text-muted-foreground">钱包转账：{{ sideShiftTransferStatusLabel(r.walletTransferStatus) }}</div>
                <div v-if="r.walletTransferHash" class="break-all font-mono">钱包 Tx: {{ r.walletTransferHash }}</div>
                <div v-if="r.walletTransferFeeQuantity" class="text-muted-foreground">实际 Gas：{{ r.walletTransferFeeQuantity }} {{ r.walletTransferFeeAsset }} · {{ money(r.walletTransferFeeMyr || 0) }} MYR</div>
                <div v-if="r.walletTransferErrorCode" class="max-w-[220px] break-all text-destructive">{{ r.walletTransferErrorCode }}</div>
                <div class="mt-1 max-w-[220px] break-all font-mono text-muted-foreground">{{ r.depositAddress || "地址未返回" }}</div>
                <Button v-if="r.depositAddress" size="sm" variant="ghost" class="mt-1 h-7 px-2" @click="copy(r.depositAddress)">复制 SideShift 存款地址</Button>
                <Button v-if="r.depositAmount" size="sm" variant="ghost" class="mt-1 h-7 px-2" @click="copy(r.depositAmount)">复制精确金额</Button>
                <div v-if="r.expiresAt" class="mt-1 text-muted-foreground">到期：{{ new Date(r.expiresAt).toLocaleString("zh-MY", { timeZone: "Asia/Kuala_Lumpur" }) }}</div>
              </td>
              <td>
                <div class="font-semibold">{{ r.settleAmount || r.moogoldAmount }} USDT</div>
                <div class="max-w-[220px] break-all font-mono text-muted-foreground">{{ r.moogoldPaymentAddress }}</div>
              </td>
              <td>
                <div v-if="r.walletTransferHash">钱包转账: <span class="font-mono">{{ r.walletTransferHash }}</span></div>
                <div v-if="r.depositHash">SideShift sweep: <span class="font-mono">{{ r.depositHash }}</span></div>
                <div v-if="r.settleHash">TRON: <span class="font-mono">{{ r.settleHash }}</span></div>
                <span v-if="!r.depositHash && !r.settleHash">—</span>
              </td>
              <td>
                <Button v-if="['MANUAL_REQUIRED','NOT_SENT','FAILED','REJECTED','BROADCAST_UNKNOWN'].includes(r.walletTransferStatus) && !r.walletTransferHash && r.depositAddress && r.depositAmount" size="sm" variant="outline" @click="attachSideShiftWalletTx(r.reloadId)">
                  附加 MetaMask 交易 Hash
                </Button>
                <template v-if="r.status === 'SETTLED_PENDING_CONFIRMATION' && r.walletTransferStatus === 'CONFIRMED'">
                  <Button size="sm" variant="outline" :disabled="sideShiftConfirmingId === r.reloadId" @click="previewSideShiftCredit(r.reloadId)">
                    {{ sideShiftConfirmingId === r.reloadId ? "读取中..." : r.supplierCreditStatus === "PAYMENT_CONFIRMED" ? "确认 MooGold 余额已同步" : "读取 MooGold 实时余额" }}
                  </Button>
                  <div v-if="sideShiftBalancePreviews[r.reloadId]" class="mt-2 space-y-1 rounded border p-2">
                    <div>充值前余额：RM {{ money(sideShiftBalancePreviews[r.reloadId]!.beforeMinor / 100) }}</div>
                    <div>当前余额：RM {{ money(sideShiftBalancePreviews[r.reloadId]!.afterMinor / 100) }}</div>
                    <div class="font-semibold">余额净增加：RM {{ money(sideShiftBalancePreviews[r.reloadId]!.creditedMinor / 100) }}</div>
                    <p class="max-w-[260px] text-muted-foreground">注意：MooGold API 只返回当前 MYR 钱包余额，不提供单笔 Reload 回执。链上 TRON USDT 到账已独立核验时，供应商预付款已按到账时 BNM 汇率自动入账；此处只用于核对 MooGold 钱包余额是否同步。若链上付款尚未核验，余额净变化仍可能受期间采购、其他充值或人工调整影响，必须先核对供应商账户记录。</p>
                    <Button size="sm" :disabled="sideShiftConfirmingId === r.reloadId" @click="confirmSideShiftCredit(r.reloadId)">{{ r.supplierCreditStatus === "PAYMENT_CONFIRMED" ? "确认余额同步（不会重复入账）" : "确认已核对的余额变化并记账" }}</Button>
                  </div>
                </template>
                <span v-else-if="r.status === 'COMPLETED'" class="text-muted-foreground">已完成入账</span>
                <span v-else-if="['EXPIRED','REFUNDED','REFUNDING','FAILED','MANUAL_REVIEW'].includes(r.status)" class="text-destructive">请检查 / 重新创建</span>
                <span v-else class="text-muted-foreground">等待链上处理</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else class="text-xs text-muted-foreground">还没有 SideShift 充值记录。</p>
    </section>

    <section class="rounded-xl border bg-card p-4 space-y-3">
      <div class="flex flex-wrap items-end justify-between gap-2"><div><h2 class="text-base font-semibold">5. 流水历史</h2><p class="text-xs text-muted-foreground">最多显示最近 300 笔。完整历史可按日期导出 CSV。</p></div>
        <div class="flex flex-wrap items-end gap-2"><div class="grid gap-1"><label class="text-xs">开始</label><Input v-model="exportStart" type="date" /></div><div class="grid gap-1"><label class="text-xs">结束</label><Input v-model="exportEnd" type="date" /></div><Button size="sm" variant="outline" :disabled="exporting" @click="exportCsv">{{ exporting ? "导出中..." : "导出 CSV" }}</Button></div>
      </div>
      <div class="overflow-x-auto">
        <table class="w-full min-w-[1000px] text-sm">
          <thead class="text-left text-muted-foreground"><tr><th class="py-2">日期</th><th>动作</th><th>来源</th><th>目标</th><th>资产 / 网络</th><th>数量 / 网络变化</th><th class="text-right">资产估值 / 清算抵扣 (MYR)</th><th>参考 / Tx Hash</th></tr></thead>
          <tbody>
            <tr v-for="e in events" :key="e.eventId" class="border-t align-top">
              <td class="py-2 whitespace-nowrap">{{ e.eventDate.slice(0,10) }}</td><td>{{ eventLabel(e.eventType) }}</td><td>{{ e.sourceAccountName || "—" }}</td><td>{{ e.destinationAccountName || "—" }}</td><td>{{ e.assetSymbol }} / {{ e.network }}</td><td class="font-mono">{{ e.quantity }}<span v-if="e.outputQuantity"> → {{ e.outputQuantity }} {{ e.outputAssetSymbol }} / {{ e.outputNetwork }}</span><span v-else-if="e.eventType === 'TRANSFER' && e.outputNetwork"> → {{ e.outputNetwork }}</span></td><td class="text-right tabular-nums">
                <div>{{ money(e.outputValueMyr || e.inputCostMyr) }}</div>
                <div v-if="e.eventType === 'RECEIPT' && e.counterValueMyr" class="text-[11px] text-muted-foreground">清算抵扣 {{ money(e.counterValueMyr) }}</div>
                <div v-if="e.eventType === 'RECEIPT' && e.realisedGainLossMyr" class="text-[11px]" :class="e.realisedGainLossMyr >= 0 ? 'text-emerald-600' : 'text-destructive'">差额 {{ money(e.realisedGainLossMyr) }}</div>
              </td><td class="max-w-[240px] break-all font-mono text-xs">{{ e.txHash || e.externalRef || e.supplierReference || "—" }}</td>
            </tr>
            <tr v-if="!events.length"><td colspan="8" class="py-6 text-center text-muted-foreground">暂无数字资产流水</td></tr>
          </tbody>
        </table>
      </div>
    </section>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { toast } from "vue-sonner";
import AdminPageHeader from "@/components/admin/AdminPageHeader.vue";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { runTelefunc, userErrorMessage } from "@/lib/telefunc-client";
import { errorCode } from "@/lib/app-error";
import { onListAcctAccounts } from "@/server/accounting/settlement.admin.telefunc";
import { onCreateDigitalAssetAccount, onCreateDigitalAssetEvent, onExportDigitalAssetLedger, onGetDigitalAssetLedger } from "@/server/accounting/digital-assets.admin.telefunc";
import { onCreateMooGoldReload, onListSupplierAccounts } from "@/server/supplier/admin.telefunc";
import { onAttachSideShiftWalletTransferHash, onConfirmSideShiftSupplierCredit, onCreateSideShiftMooGoldReload, onGetSideShiftAutoReloadPolicy, onGetSideShiftReloads, onPreviewSideShiftSupplierCredit, onResolveUnknownMooGoldReloadSubmission, onSaveSideShiftAutoReloadPolicy, onTestTurnkeyEvmAssetSigner, onTestAllTurnkeyEvmAssetSigners } from "@/server/supplier/sideshift.admin.telefunc";

type AssetAccount = { accountId: string; accountName: string; providerKey: string | null; custodianKey: string | null; assetSymbol: string | null; network: string | null; walletAddress: string | null; tokenContractAddress?: string | null; balanceQuantity: string; balanceMyr: number };
type ContraAccount = { accountId: string; accountName: string; accountType: string; isActive?: boolean };
type AssetEvent = { eventId: string; eventDate: string; eventType: string; sourceAccountName: string | null; destinationAccountName: string | null; assetSymbol: string; network: string; quantity: string; outputQuantity: string | null; outputAssetSymbol: string | null; outputNetwork: string | null; outputValueMyr: number; counterValueMyr: number; inputCostMyr: number; realisedGainLossMyr: number; supplierReference: string | null; externalRef: string | null; txHash: string | null };

function localDateTime() { return new Date().toLocaleString("sv-SE", { timeZone: "Asia/Kuala_Lumpur" }).replace(" ", "T").slice(0, 16); }
function todayKL() { return localDateTime().slice(0, 10); }
const accounts = ref<AssetAccount[]>([]);
const contraAccounts = ref<ContraAccount[]>([]);
const events = ref<AssetEvent[]>([]);
const moogoldAccounts = ref<Array<{ id: string; name: string }>>([]);
const loading = ref(false), savingAccount = ref(false), savingEvent = ref(false), creatingReload = ref(false), exporting = ref(false);
const reloadResult = ref<null | { orderId: string; paymentAddress: string; amount: string; requestedAmount: string; walletCurrency: string; myrEstimate: null | { amountMyr: number; rateToMyr: number; yearMonth: string; source: string } }>(null);
const accountForm = reactive({ accountName: "", providerKey: "PAYMEGATE", custodianKey: "TURNKEY", assetSymbol: "USDC", network: "BASE", walletAddress: "", tokenContractAddress: "", notes: "" });
const eventForm = reactive({
  eventType: "RECEIPT", eventDate: localDateTime(), quantity: "", sourceAccountId: "", destinationAccountId: "", counterAccountId: "",
  outputQuantity: "", outputValueMyr: 0, counterValueMyr: 0, assetSymbol: "USD", network: "OFFCHAIN", supplierKey: "moogold", supplierReference: "",
  txHash: "", counterpartyAddress: "", exchangeRateSource: "", evidenceRef: "", notes: "",
});
const reloadForm = reactive({ supplierAccountId: "", amountUsdt: "" });
type SideShiftReloadRow = { reloadId:string; supplierAccountId:string; moogoldOrderId:string; moogoldPaymentAddress:string; moogoldAmount:string; walletCurrency:string; depositAssetAccountId:string|null; depositCoin:string|null; depositNetwork:string|null; depositTokenContractAddress:string|null; depositAssetDecimals:number|null; walletTransferHash:string|null; walletTransferStatus:string; walletTransferAttemptedAt:string|null; walletTransferErrorCode:string|null; walletTransferFeeQuantity:string|null; walletTransferFeeAsset:string|null; walletTransferFeeMyr:number|null; sourceAssetCostMyr:number|null; supplierCreditStatus:string; supplierCreditAttemptedAt:string|null; supplierCreditConfirmedAt:string|null; supplierCreditTxHash:string|null; shiftId:string|null; status:string; sideShiftStatus:string|null; depositAddress:string|null; depositAmount:string|null; settleAmount:string|null; rate:string|null; expiresAt:string|null; depositHash:string|null; settleHash:string|null; errorCode:string|null; createdAt:string; };
const sideShiftRows = ref<SideShiftReloadRow[]>([]);
const sideShiftConfigured = ref(false);
const sideShiftLoading = ref(false), sideShiftCreating = ref(false);
const sideShiftConfirmingId = ref("");
const sideShiftPolicySaving = ref(false);
const turnkeySignerTesting = ref(false);
const turnkeyTestAssetAccountId = ref("");
const turnkeyAutomationAssets = ref<Array<{ network: string; assetSymbol: string; tokenContractAddress: string }>>([]);
const turnkeyNativeAutomationAssets = ref<Array<{ network: string; assetSymbol: string }>>([]);
const turnkeySignerTestAt = ref("");
const turnkeySignerTestOk = ref(false);
const turnkeyBatchTesting = ref(false);
const turnkeyBatchResult = ref<Awaited<ReturnType<typeof onTestAllTurnkeyEvmAssetSigners>> | null>(null);
const autoReloadPolicy = reactive({ enabled: false, minimumBalanceMyr: 0, targetBalanceMyr: 0, maxReloadMyr: 0, maxDailyReloadMyr: 0, cooldownMinutes: 1440, maximumUsdtMyrRate: 0 });
const turnkeyRejectionHold = ref(false);
const turnkeyRejectionErrorCode = ref("");
type UnknownSupplierSubmission = { claimId: string; requestedMyrMinor: number; requestedUsdt: string; createdAt: string; errorCode: string | null };
const unknownSupplierSubmissions = ref<UnknownSupplierSubmission[]>([]);
const sideShiftBalancePreviews = ref<Record<string, { beforeMinor: number; afterMinor: number; creditedMinor: number; checkedAt: string }>>({});
const sideShiftForm = reactive({ supplierAccountId: "", amountUsdt: "", sourceAssetAccountId: "AUTO" });
const turnkeyPreflightAssets = computed(() => accounts.value.filter((account) => {
  if (account.providerKey !== "PAYMEGATE" || account.custodianKey !== "TURNKEY" || !/^0x[0-9a-f]{40}$/i.test(account.walletAddress || "") || !account.network) return false;
  const network = account.network.toUpperCase();
  const assetSymbol = (account.assetSymbol || "").toUpperCase();
  if (account.tokenContractAddress && ["USDC", "USDT"].includes(assetSymbol)) {
    return turnkeyAutomationAssets.value.some((allowed) =>
      allowed.network === network
      && allowed.assetSymbol === assetSymbol
      && allowed.tokenContractAddress.toLowerCase() === account.tokenContractAddress!.toLowerCase());
  }
  return !account.tokenContractAddress && turnkeyNativeAutomationAssets.value.some((allowed) =>
    allowed.network === network && allowed.assetSymbol === assetSymbol);
}));
const selectedTurnkeyPreflightAsset = computed(() =>
  turnkeyPreflightAssets.value.find((account) => account.accountId === turnkeyTestAssetAccountId.value)
  ?? turnkeyPreflightAssets.value[0]
  ?? null,
);
const nativeAssetByNetwork: Record<string, string> = {
  ETHEREUM: "ETH", BASE: "ETH", ARBITRUM: "ETH", OPTIMISM: "ETH",
  POLYGON: "POL", BSC: "BNB", AVALANCHE: "AVAX",
};
const paymegateEvmAssetAccounts = computed(() => accounts.value.filter((account) => {
  if (account.providerKey !== "PAYMEGATE"
    || account.custodianKey !== "TURNKEY"
    || !/^0x[0-9a-f]{40}$/i.test(account.walletAddress || "")
    || !account.network
    || Number(account.balanceQuantity) <= 0
    || !["ETHEREUM", "BASE", "ARBITRUM", "OPTIMISM", "POLYGON", "BSC", "AVALANCHE"].includes(account.network.toUpperCase())) return false;
  const network = account.network.toUpperCase();
  const assetSymbol = (account.assetSymbol || "").toUpperCase();
  if (account.tokenContractAddress) return ["USDC", "USDT"].includes(assetSymbol);
  return nativeAssetByNetwork[network] === assetSymbol;
}));
const exportStart = ref(todayKL().slice(0,7) + "-01");
const exportEnd = ref(todayKL());

const needsSource = computed(() => ["TRANSFER","EXCHANGE","SALE","SUPPLIER_TOPUP","FIAT_WITHDRAWAL","FEE"].includes(eventForm.eventType));
const requiresSource = computed(() => needsSource.value && eventForm.eventType !== "FEE");
const needsDestination = computed(() => ["OPENING_BALANCE","RECEIPT","TRANSFER","EXCHANGE","SALE"].includes(eventForm.eventType));
const needsCounter = computed(() => ["OPENING_BALANCE","RECEIPT","FIAT_WITHDRAWAL"].includes(eventForm.eventType) || (eventForm.eventType === "FEE" && !eventForm.sourceAccountId));

function accountLabel(a: AssetAccount) { return [a.accountName, a.assetSymbol, a.network].filter(Boolean).join(" · "); }
function money(v: number) { return Number(v || 0).toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function eventLabel(type: string) { return ({ OPENING_BALANCE:"期初余额", RECEIPT:"收到资产", TRANSFER:"钱包转账 / 跨链桥接", EXCHANGE:"币币兑换", SALE:"出售换 MYR", SUPPLIER_TOPUP:"供应商充值", FIAT_WITHDRAWAL:"法币提现", FEE:"手续费" } as Record<string,string>)[type] || type; }

async function load() {
  loading.value = true;
  try {
    // Load the ledger first: it ensures the system contra accounts exist.
    // Only then fetch the account list so the first page load includes Owner Current
    // and Supplier Prepaid in the contra-account selector.
    const ledger = await runTelefunc(() => onGetDigitalAssetLedger());
    const [accountResult, suppliers] = await Promise.all([
      runTelefunc(() => onListAcctAccounts()),
      runTelefunc(() => onListSupplierAccounts({ page: 1, pageSize: 50 })),
    ]);
    accounts.value = ledger.accounts || [];
    events.value = ledger.events || [];
    contraAccounts.value = (accountResult.items || []).filter((a: ContraAccount) => a.isActive !== false && a.accountType !== "DIGITAL_ASSET").map((a: ContraAccount) => ({ accountId: a.accountId, accountName: a.accountName, accountType: a.accountType }));
    moogoldAccounts.value = (suppliers.items || []).filter((a: { id: string; name: string; provider: string; enabled: boolean }) => a.provider === "moogold" && a.enabled).map((a: { id: string; name: string }) => ({ id: a.id, name: a.name }));
    if (!reloadForm.supplierAccountId && moogoldAccounts.value.length) reloadForm.supplierAccountId = moogoldAccounts.value[0]!.id;
    if (!sideShiftForm.supplierAccountId && moogoldAccounts.value.length) sideShiftForm.supplierAccountId = moogoldAccounts.value[0]!.id;
    if (!paymegateEvmAssetAccounts.value.length) sideShiftForm.sourceAssetAccountId = "";
    else if (!sideShiftForm.sourceAssetAccountId || (sideShiftForm.sourceAssetAccountId !== "AUTO" && !paymegateEvmAssetAccounts.value.some((a) => a.accountId === sideShiftForm.sourceAssetAccountId))) sideShiftForm.sourceAssetAccountId = "AUTO";
    await loadSideShiftReloads();
  } catch (e) { toast.error(userErrorMessage(e, "读取数字资产账本失败")); }
  finally { loading.value = false; }
}

async function loadSideShiftReloads() {
  sideShiftLoading.value = true;
  try {
    const [result, policy] = await Promise.all([
      runTelefunc(() => onGetSideShiftReloads()),
      runTelefunc(() => onGetSideShiftAutoReloadPolicy()),
    ]);
    sideShiftConfigured.value = Boolean(result.configured);
    sideShiftRows.value = (result.rows || []) as SideShiftReloadRow[];
    turnkeyAutomationAssets.value = result.turnkeyAutomationAssets || [];
    turnkeyNativeAutomationAssets.value = result.turnkeyNativeAutomationAssets || [];
    autoReloadPolicy.enabled = Boolean(policy.enabled);
    autoReloadPolicy.minimumBalanceMyr = Number(policy.minimumBalanceMinor || 0) / 100;
    autoReloadPolicy.targetBalanceMyr = Number(policy.targetBalanceMinor || 0) / 100;
    autoReloadPolicy.maxReloadMyr = Number(policy.maxReloadMinor || 0) / 100;
    autoReloadPolicy.maxDailyReloadMyr = Number(policy.maxDailyReloadMinor || 0) / 100;
    autoReloadPolicy.cooldownMinutes = Number(policy.cooldownMinutes || 1440);
    autoReloadPolicy.maximumUsdtMyrRate = Number(policy.maximumUsdtMyrRate || 0);
    turnkeyRejectionHold.value = Boolean(policy.turnkeyRejectionHold);
    turnkeyRejectionErrorCode.value = String(policy.turnkeyRejectionErrorCode || "");
    unknownSupplierSubmissions.value = (policy.pendingSupplierSubmissions || []) as UnknownSupplierSubmission[];
  } catch (e) {
    toast.error(userErrorMessage(e, "读取 SideShift 充值记录失败"));
  } finally {
    sideShiftLoading.value = false;
  }
}

async function resolveUnknownSupplierSubmission(claimId: string) {
  const accepted = window.confirm("只有在你已登录 MooGold 后台，按订单时间和金额核对，确认没有创建对应充值订单时，才能释放此锁。若找得到订单，请不要继续。");
  if (!accepted) return;
  const confirmation = window.prompt("请输入 MOO_GOLD_ORDER_NOT_FOUND 以确认已核对 MooGold 订单历史：") || "";
  const reason = window.prompt("请记录核对依据（至少 12 个字符，例如检查时间范围、订单列表及金额）：") || "";
  try {
    await runTelefunc(() => onResolveUnknownMooGoldReloadSubmission({ claimId, confirmation, reason }));
    toast.success("已记录核对结果并解除该笔不确定请求锁");
    await loadSideShiftReloads();
  } catch (e) {
    toast.error(userErrorMessage(e, "解除不确定充值锁失败"));
  }
}

async function testAllTurnkeySigners() {
  const count = turnkeyAutomationAssets.value.length + turnkeyNativeAutomationAssets.value.length;
  if (!count) {
    toast.error("Worker 尚未配置可测试的 Turnkey EVM 资产白名单");
    return;
  }
  if (!window.confirm(`将按顺序测试 Worker 白名单中的全部 ${count} 项 EVM 资产。每项会在 Turnkey 新增一条签名 Activity，但签名内容会立即丢弃，不广播、不转账、不消耗链上 Gas。是否继续？`)) return;
  turnkeyBatchTesting.value = true;
  turnkeyBatchResult.value = null;
  try {
    const aggregate = {
      testedAt: new Date().toISOString(),
      startIndex: 0,
      nextIndex: 0,
      total: turnkeyAutomationAssets.value.length + turnkeyNativeAutomationAssets.value.length,
      tested: 0,
      succeeded: 0,
      failed: 0,
      complete: true,
      broadcast: false as const,
      results: [] as Array<{ network: string; assetSymbol: string; status: "SIGNED_NOT_BROADCAST" | "FAILED"; errorCode?: string; errorDetail?: string; broadcast: false }>,
    };
    let startIndex = 0;
    while (startIndex < aggregate.total) {
      const batch = await runTelefunc(() => onTestAllTurnkeyEvmAssetSigners({ startIndex, limit: 1 }));
      if (batch.broadcast !== false || batch.startIndex !== startIndex || batch.tested !== batch.results.length
        || batch.succeeded + batch.failed !== batch.tested || batch.nextIndex <= startIndex) {
        throw new Error("TURNKEY_BATCH_PREFLIGHT_RESULT_INVALID");
      }
      aggregate.succeeded += batch.succeeded;
      aggregate.failed += batch.failed;
      aggregate.tested += batch.tested;
      aggregate.results.push(...batch.results);
      startIndex = batch.nextIndex;
      aggregate.nextIndex = startIndex;
    }
    if (aggregate.results.length !== aggregate.total) throw new Error("TURNKEY_BATCH_PREFLIGHT_RESULT_INCOMPLETE");
    turnkeyBatchResult.value = aggregate;
    toast.success(`批量自检完成：${aggregate.succeeded}/${aggregate.total} 项签名成功；所有交易均未广播。`);
  } catch (e) {
    const code = errorCode(e);
    toast.error(`批量签名自检失败：${userErrorMessage(e, `错误码 ${code}`)}。请查看 Worker 日志；自动转账仍保持关闭。`);
  } finally {
    turnkeyBatchTesting.value = false;
  }
}

async function testTurnkeySigner() {
  const asset = selectedTurnkeyPreflightAsset.value;
  if (!asset?.network || !asset.assetSymbol) {
    toast.error("没有可供测试的白名单 Paymegate EVM 资产账户");
    return;
  }
  if (!window.confirm(`将请求 Turnkey 签署一笔零数量 ${asset.network} ${asset.assetSymbol} 自转测试交易。不会广播，也不会转出资产或消耗链上 Gas；Turnkey 会新增一条签名 Activity。是否继续？`)) return;
  turnkeySignerTesting.value = true;
  try {
    const result = await runTelefunc(() => onTestTurnkeyEvmAssetSigner({
      network: asset.network!,
      assetSymbol: asset.assetSymbol!,
    }));
    const expectedNetwork = asset.network.toUpperCase() === "AVAX" ? "AVALANCHE" : asset.network.toUpperCase();
    turnkeySignerTestOk.value = result.status === "SIGNED_NOT_BROADCAST"
      && result.broadcast === false
      && result.network === expectedNetwork
      && result.asset === asset.assetSymbol.toUpperCase();
    turnkeySignerTestAt.value = new Date(result.testedAt).toLocaleString("zh-MY", { timeZone: "Asia/Kuala_Lumpur" });
    if (!turnkeySignerTestOk.value) throw new Error("TURNKEY_PREFLIGHT_RESULT_INVALID");
    toast.success(`Turnkey ${asset.network} ${asset.assetSymbol} 签名成功；交易未广播，自动转账仍保持关闭`);
  } catch (e) {
    turnkeySignerTestOk.value = false;
    turnkeySignerTestAt.value = new Date().toLocaleString("zh-MY", { timeZone: "Asia/Kuala_Lumpur" });
    const code = errorCode(e);
    const detail = userErrorMessage(e, code === "REQUEST_FAILED" ? "服务器没有返回可识别的错误码，请查看 Worker 日志" : `错误码 ${code}`);
    toast.error(`Turnkey 签名测试失败：${detail}。自动转账关闭是正常安全状态，不是本次签名失败的原因；签名器自检不需要开启自动转账。`);
  } finally {
    turnkeySignerTesting.value = false;
  }
}

async function saveSideShiftAutoReloadPolicy() {
  sideShiftPolicySaving.value = true;
  try {
    await runTelefunc(() => onSaveSideShiftAutoReloadPolicy({
      enabled: autoReloadPolicy.enabled,
      minimumBalanceMinor: Math.round(autoReloadPolicy.minimumBalanceMyr * 100),
      targetBalanceMinor: Math.round(autoReloadPolicy.targetBalanceMyr * 100),
      maxReloadMinor: Math.round(autoReloadPolicy.maxReloadMyr * 100),
      maxDailyReloadMinor: Math.round(autoReloadPolicy.maxDailyReloadMyr * 100),
      cooldownMinutes: Math.round(autoReloadPolicy.cooldownMinutes),
      maximumUsdtMyrRate: autoReloadPolicy.maximumUsdtMyrRate,
    }));
    toast.success(autoReloadPolicy.enabled ? "自动补充策略已保存；Worker 将按 5 分钟周期检查" : "自动补充策略已关闭");
    await loadSideShiftReloads();
  } catch (e) {
    toast.error(userErrorMessage(e, "保存自动补充策略失败"));
  } finally {
    sideShiftPolicySaving.value = false;
  }
}

function sideShiftStatusLabel(status: string) {
  return ({
    WAITING_DEPOSIT: "等待存入",
    PENDING: "待处理",
    PROCESSING: "兑换处理中",
    REVIEW: "人工审核",
    SETTLING: "正在发送 USDT",
    SETTLED_PENDING_CONFIRMATION: "兑换完成，待核对供应商余额",
    RECONCILING: "正在记账核对",
    COMPLETED: "供应商到账并已记账",
    REFUNDING: "退款处理中",
    REFUNDED: "已退款",
    EXPIRED: "已过期",
    FAILED: "创建失败",
    MANUAL_REVIEW: "需要人工检查",
  } as Record<string,string>)[status] || status;
}

async function createSideShiftReload() {
  if (!sideShiftForm.supplierAccountId || !sideShiftForm.sourceAssetAccountId || !sideShiftForm.amountUsdt.trim()) {
    toast.error("请选择 MooGold 账户、EVM 来源资产并填写目标 USDT 金额");
    return;
  }
  sideShiftCreating.value = true;
  try {
    await runTelefunc(() => onCreateSideShiftMooGoldReload({ ...sideShiftForm }));
    toast.success("SideShift 固定兑换订单已创建；系统已按实时固定报价选择来源资产路线");
    await loadSideShiftReloads();
  } catch (e) {
    toast.error(userErrorMessage(e, "创建 SideShift 充值订单失败"));
  } finally {
    sideShiftCreating.value = false;
  }
}

function sideShiftCreditStatusLabel(status: string) {
  return ({
    PENDING: "等待 TRON 链上付款核验",
    VERIFYING: "正在核验 TRON 交易并记账",
    PAYMENT_CONFIRMED: "链上付款已确认，等待 MooGold 余额自动核对",
    BALANCE_CONFIRMED: "供应商余额已核对",
  } as Record<string, string>)[status] || status;
}

function sideShiftTransferStatusLabel(status: string) {
  const labels: Record<string, string> = {
    NOT_SENT: "尚未发送",
    MANUAL_REQUIRED: "需要 MetaMask 手动转账",
    SIGNING: "Turnkey 正在签名",
    BROADCAST: "已广播，等待链上确认",
    CONFIRMED: "链上确认并已记 Gas",
    FAILED: "自动签名失败，可手动发送",
    REJECTED: "Turnkey 明确拒绝签名（未广播）",
    REVERTED: "链上交易失败",
    BROADCAST_UNKNOWN: "广播结果不确定，禁止重复发送",
  };
  return labels[status] || status;
}

async function attachSideShiftWalletTx(reloadId: string) {
  const row = sideShiftRows.value.find((item) => item.reloadId === reloadId);
  if (!row) return;
  const txHash = window.prompt(
    row.walletTransferStatus === "BROADCAST_UNKNOWN"
      ? `不要再次发送资金。请先检查 MetaMask 活动记录或区块浏览器，找出这笔 ${row.depositAmount} ${row.depositCoin} 转账是否已经广播，再粘贴现有交易 Hash。系统会验证收款地址、合约和金额。`
      : row.walletTransferStatus === "REJECTED"
        ? `Turnkey 已明确拒绝这次签名请求，系统没有广播交易。只有在你已经手动从 MetaMask 发送了精确的 ${row.depositAmount} ${row.depositCoin} 后，才粘贴现有交易 Hash；不要重复发送。`
        : `请先在 MetaMask 选择 ${row.depositNetwork} 网络，向 SideShift 显示的地址发送精确数量 ${row.depositAmount} ${row.depositCoin}，再粘贴钱包交易 Hash。系统会自行核实，不会只凭 Hash 入账。`,
  );
  if (!txHash) return;
  try {
    await runTelefunc(() => onAttachSideShiftWalletTransferHash({ reloadId, txHash: txHash.trim() }));
    toast.success("已收到交易 Hash，正在独立核实链上转账和 Gas");
    await loadSideShiftReloads();
  } catch (e) {
    toast.error(userErrorMessage(e, "附加交易 Hash 失败"));
  }
}

async function previewSideShiftCredit(reloadId: string) {
  sideShiftConfirmingId.value = reloadId;
  try {
    const result = await runTelefunc(() => onPreviewSideShiftSupplierCredit({ reloadId }));
    sideShiftBalancePreviews.value = {
      ...sideShiftBalancePreviews.value,
      [reloadId]: { beforeMinor: result.beforeMinor, afterMinor: result.afterMinor, creditedMinor: result.creditedMinor, checkedAt: result.checkedAt },
    };
    toast.success(`已读取 MooGold 余额，净增加 RM ${money(result.creditedMyr)}`);
  } catch (e) {
    delete sideShiftBalancePreviews.value[reloadId];
    toast.error(userErrorMessage(e, "读取 MooGold 实时余额失败"));
  } finally { sideShiftConfirmingId.value = ""; }
}

async function confirmSideShiftCredit(reloadId: string) {
  const preview = sideShiftBalancePreviews.value[reloadId];
  if (!preview) { toast.error("请先读取 MooGold 实时余额"); return; }
  const paymentAlreadyBooked = sideShiftRows.value.find((row) => row.reloadId === reloadId)?.supplierCreditStatus === "PAYMENT_CONFIRMED";
  const confirmationText = paymentAlreadyBooked
    ? "链上 TRON 付款和供应商预付款已自动核验入账。现在只确认 MooGold 钱包余额已同步，不会重复记账。"
    : "系统会再次读取 MooGold 余额；核对净变化和供应商记录后，才会创建供应商预付款分录。";
  if (!window.confirm(`确认 MooGold 余额由 RM ${money(preview.beforeMinor / 100)} 变为 RM ${money(preview.afterMinor / 100)}，净增加 RM ${money(preview.creditedMinor / 100)}？${confirmationText}`)) return;
  sideShiftConfirmingId.value = reloadId;
  try {
    const result = await runTelefunc(() => onConfirmSideShiftSupplierCredit({ reloadId, expectedBalanceAfterMinor: preview.afterMinor }));
    delete sideShiftBalancePreviews.value[reloadId];
    toast.success(paymentAlreadyBooked
      ? `已确认 MooGold 余额同步，预付款此前已自动入账（RM ${money(result.creditedMyr)}），不会重复记账`
      : `MooGold 实际余额增加 RM ${money(result.creditedMyr)}，数字资产与供应商预付款已记账`);
    await load();
  } catch (e) {
    delete sideShiftBalancePreviews.value[reloadId];
    toast.error(userErrorMessage(e, "余额已变化或核对失败，请重新读取后再确认"));
  } finally {
    sideShiftConfirmingId.value = "";
    await loadSideShiftReloads();
  }
}

async function saveAccount() {
  if (!accountForm.accountName.trim() || !accountForm.assetSymbol.trim() || !accountForm.network.trim()) { toast.error("请填写账户名称、资产代码和网络"); return; }
  const network = accountForm.network.trim().toUpperCase();
  const asset = accountForm.assetSymbol.trim().toUpperCase();
  const isEvmNetwork = ["ETHEREUM", "BASE", "ARBITRUM", "OPTIMISM", "POLYGON", "BSC", "AVALANCHE"].includes(network);
  if (accountForm.providerKey === "PAYMEGATE" && isEvmNetwork && accountForm.custodianKey !== "TURNKEY") {
    toast.error("当前 Paymegate EVM 自动签名链路必须使用 Sparkpay 的 Turnkey 钱包保管方");
    return;
  }
  if (accountForm.providerKey === "PAYMEGATE" && isEvmNetwork && !/^0x[0-9a-f]{40}$/i.test(accountForm.walletAddress.trim())) {
    toast.error("Paymegate EVM 资产必须填写 Sparkpay Turnkey 的 0x 钱包地址");
    return;
  }
  if (isEvmNetwork && ["USDC", "USDT"].includes(asset) && !/^0x[0-9a-f]{40}$/i.test(accountForm.tokenContractAddress.trim())) {
    toast.error("EVM USDC / USDT 账户必须填写该网络对应的 Token 合约地址");
    return;
  }
  if (isEvmNetwork && ["ETH", "BNB", "POL", "AVAX"].includes(asset) && accountForm.tokenContractAddress.trim()) {
    toast.error("原生币不填写 Token 合约地址");
    return;
  }
  savingAccount.value = true;
  try {
    await runTelefunc(() => onCreateDigitalAssetAccount({ ...accountForm }));
    toast.success("数字资产账户已创建");
    accountForm.accountName = ""; accountForm.walletAddress = ""; accountForm.tokenContractAddress = ""; accountForm.notes = "";
    await load();
  } catch (e) { toast.error(userErrorMessage(e, "建立账户失败")); }
  finally { savingAccount.value = false; }
}

async function saveEvent() {
  if (!eventForm.quantity.trim()) { toast.error("请填写数量"); return; }
  if (requiresSource.value && !eventForm.sourceAccountId) { toast.error("请选择来源账户"); return; }
  if (needsDestination.value && !eventForm.destinationAccountId) { toast.error("请选择目标账户"); return; }
  if (needsCounter.value && !eventForm.counterAccountId) { toast.error("请选择对应的会计账户"); return; }
  savingEvent.value = true;
  try {
    await runTelefunc(() => onCreateDigitalAssetEvent({
      eventDate: new Date(eventForm.eventDate + ":00+08:00").toISOString(),
      eventType: eventForm.eventType as never,
      sourceAccountId: eventForm.sourceAccountId || null,
      destinationAccountId: eventForm.destinationAccountId || null,
      counterAccountId: eventForm.counterAccountId || null,
      quantity: eventForm.quantity,
      outputQuantity: eventForm.outputQuantity || null,
      outputValueMyr: Number(eventForm.outputValueMyr) || 0,
      counterValueMyr: Number(eventForm.counterValueMyr) || 0,
      assetSymbol: eventForm.assetSymbol,
      network: eventForm.network,
      supplierKey: eventForm.supplierKey,
      supplierReference: eventForm.supplierReference,
      externalRef: eventForm.txHash || "",
      txHash: eventForm.txHash,
      counterpartyAddress: eventForm.counterpartyAddress,
      exchangeRateSource: eventForm.exchangeRateSource,
      evidenceRef: eventForm.evidenceRef,
      notes: eventForm.notes,
    }));
    toast.success("数字资产流水已记录");
    eventForm.quantity = ""; eventForm.outputQuantity = ""; eventForm.outputValueMyr = 0; eventForm.counterValueMyr = 0; eventForm.txHash = ""; eventForm.supplierReference = ""; eventForm.notes = ""; eventForm.evidenceRef = "";
    await load();
  } catch (e) { toast.error(userErrorMessage(e, "数字资产流水记录失败")); }
  finally { savingEvent.value = false; }
}

function prepareReloadTopup() {
  if (!reloadResult.value) return;
  const wallet = accounts.value.find((account) => account.assetSymbol?.toUpperCase() === "USDT" && ["TRC20", "TRON"].includes(account.network?.toUpperCase() ?? ""));
  if (!wallet) { toast.error("请先建立 USDT · TRC20 / TRON 数字资产来源账户"); return; }
  eventForm.eventType = "SUPPLIER_TOPUP";
  eventForm.eventDate = localDateTime();
  eventForm.quantity = reloadResult.value.requestedAmount;
  eventForm.sourceAccountId = wallet.accountId;
  eventForm.supplierKey = "moogold";
  eventForm.supplierReference = reloadResult.value.orderId;
  eventForm.outputValueMyr = reloadResult.value.myrEstimate?.amountMyr ?? 0;
  eventForm.exchangeRateSource = reloadResult.value.myrEstimate ? `USD/MYR ${reloadResult.value.myrEstimate.rateToMyr} (${reloadResult.value.myrEstimate.yearMonth}, ${reloadResult.value.myrEstimate.source}); verify against confirmed reload` : "";
  eventForm.txHash = "";
  eventForm.evidenceRef = "";
  eventForm.notes = "MooGold Reload；请在供应商确认到账后核实并保存";
  document.getElementById("digital-asset-event-form")?.scrollIntoView({ behavior: "smooth", block: "start" });
  toast.success("已预填充值记账资料；确认供应商到账后才保存");
}

async function createReload() {
  if (!reloadForm.supplierAccountId || !reloadForm.amountUsdt.trim()) { toast.error("请选择 MooGold 账户并填写 USDT 金额"); return; }
  creatingReload.value = true; reloadResult.value = null;
  try {
    reloadResult.value = await runTelefunc(() => onCreateMooGoldReload({ ...reloadForm })) as typeof reloadResult.value;
    toast.success("MooGold Reload 订单已创建，请核对 TRC20 收款信息");
  } catch (e) { toast.error(userErrorMessage(e, "创建 MooGold Reload 失败")); }
  finally { creatingReload.value = false; }
}

async function copy(value: string) {
  try { await navigator.clipboard.writeText(value); toast.success("已复制"); }
  catch { toast.error("复制失败，请手动选择文字"); }
}

async function exportCsv() {
  exporting.value = true;
  try {
    const result = await runTelefunc(() => onExportDigitalAssetLedger({ startDate: exportStart.value, endDate: exportEnd.value }));
    const url = URL.createObjectURL(new Blob([result.csv || ""], { type: "text/csv;charset=utf-8" }));
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = `Sparkpay-digital-assets-${exportStart.value}-to-${exportEnd.value}.csv`; anchor.click(); URL.revokeObjectURL(url);
    toast.success("数字资产流水 CSV 已导出");
  } catch (e) { toast.error(userErrorMessage(e, "导出失败")); }
  finally { exporting.value = false; }
}

onMounted(() => { void load(); });
</script>
