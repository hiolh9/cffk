<template>
  <section class="flex w-full flex-col gap-6">
    <AdminPageHeader>
      <template #actions>
        <div class="flex flex-wrap gap-2">
          <Button variant="outline" :disabled="loading" @click="load">{{ loading ? "读取中..." : "刷新" }}</Button>
          <Button variant="outline" :disabled="previewing || loading" @click="runPreview">{{ previewing ? "扫描中..." : "只读扫描" }}</Button>
          <Button variant="outline" :disabled="provisioning || loading" @click="provisionAccounts">{{ provisioning ? "补齐中..." : "补齐 EVM 账本账户" }}</Button>
          <Button variant="outline" :disabled="preflighting || !preflightStatus || preflightStatus.ready" @click="testNextSigner">{{ preflighting ? "测试中..." : "测试下一项稳定币签名" }}</Button>
        </div>
      </template>
    </AdminPageHeader>

    <div v-if="provisionResult" class="rounded-lg border p-3 text-sm">
      已创建 {{ provisionResult.createdCount }} 个账户，复用 {{ provisionResult.skippedCount }} 个账户。所有新账户的期初数量均为零。
    </div>

    <div class="rounded-lg border p-4">
      <h2 class="font-semibold">自动化安全开关</h2>
      <div class="mt-3 flex flex-wrap gap-2">
        <Badge :variant="automation.autoTransferEnabled ? 'default' : 'secondary'">全局自动签名：{{ automation.autoTransferEnabled ? "开启" : "关闭" }}</Badge>
        <Badge :variant="automation.autoCreateEnabled ? 'default' : 'secondary'">Gas 自动建单：{{ automation.autoCreateEnabled ? "开启" : "关闭" }}</Badge>
        <Badge :variant="automation.signerPreflightAcknowledged ? 'default' : 'destructive'">Turnkey 预检确认：{{ automation.signerPreflightAcknowledged ? "已确认" : "未确认" }}</Badge>
        <Badge :variant="automation.signerPreflightReady ? 'default' : 'destructive'">稳定币签名实测：{{ automation.signerPreflightReady ? "全部通过" : "未全部通过" }}</Badge>
        <Badge :variant="automation.policyAcknowledged ? 'default' : 'secondary'">动态收款地址风险确认：{{ automation.policyAcknowledged ? "已确认" : "未确认" }}</Badge>
      </div>
      <p class="mt-3 text-sm text-muted-foreground">
        这里只管理每条链的储备政策，不会自动开启 Worker Secrets。Turnkey 配额或签名预检未解决前，请保持全局自动签名、Gas 自动建单关闭，并且不要设置预检确认值。
      </p>
    </div>

    <div class="rounded-lg border p-4">
      <h2 class="font-semibold">稳定币 Turnkey 签名预检</h2>
      <p class="mt-1 text-sm text-muted-foreground">每次只测试一个已配置的 USDC / USDT / PYUSD 资产，签署零金额自转账后立即丢弃，不会广播。遇到 Turnkey 429 会自动冷却一小时，避免继续冲击组织配额。</p>
      <div v-if="preflightStatus" class="mt-3">
        <div class="mb-2 flex flex-wrap gap-2 text-sm">
          <Badge>通过 {{ preflightStatus.passed }} / {{ preflightStatus.total }}</Badge>
          <Badge variant="destructive">失败 {{ preflightStatus.failed }}</Badge>
          <Badge>待测 {{ preflightStatus.remaining }}</Badge>
        </div>
        <div class="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          <div v-for="asset in preflightStatus.assets" :key="asset.network + ':' + asset.assetSymbol" class="rounded-md border p-2 text-sm">
            <div class="flex items-center justify-between gap-2">
              <span class="font-medium">{{ asset.network }} · {{ asset.assetSymbol }}</span>
              <Badge :variant="asset.status === 'PASSED' ? 'default' : asset.status === 'FAILED' ? 'destructive' : 'secondary'">{{ asset.status }}</Badge>
            </div>
            <p v-if="asset.errorCode" class="mt-1 break-all text-xs text-muted-foreground">{{ asset.errorCode }}</p>
            <p v-if="asset.retryAt && new Date(asset.retryAt).getTime() > Date.now()" class="mt-1 text-xs text-muted-foreground">可重试：{{ formatDate(asset.retryAt) }}</p>
          </div>
        </div>
      </div>
      <p v-if="preflightMessage" class="mt-3 text-sm text-muted-foreground">{{ preflightMessage }}</p>
    </div>
    <div class="grid gap-4 xl:grid-cols-2">
      <div v-for="row in rows" :key="row.network" class="rounded-lg border p-4">
        <div class="mb-4 flex items-center justify-between gap-3">
          <div>
            <h2 class="font-semibold">{{ row.network }} · {{ row.gasAssetSymbol }}</h2>
            <p class="text-xs text-muted-foreground">原生 Gas 储备政策</p>
          </div>
          <div class="flex items-center gap-2">
            <Label :for="'enabled-' + row.network">启用扫描</Label>
            <Switch :id="'enabled-' + row.network" v-model:model-value="row.enabled" :disabled="savingNetwork === row.network" />
          </div>
        </div>
        <div class="grid grid-cols-2 gap-3">
          <div class="grid gap-1">
            <Label>最低储备（{{ row.gasAssetSymbol }}）</Label>
            <Input v-model="row.minimumReserveQuantity" inputmode="decimal" placeholder="例如 0.01" />
          </div>
          <div class="grid gap-1">
            <Label>目标储备（{{ row.gasAssetSymbol }}）</Label>
            <Input v-model="row.targetReserveQuantity" inputmode="decimal" placeholder="例如 0.03" />
          </div>
          <div class="grid gap-1">
            <Label>单次上限（MYR）</Label>
            <Input v-model.number="row.maxTopupMyr" type="number" min="0.01" step="0.01" />
          </div>
          <div class="grid gap-1">
            <Label>每日上限（MYR）</Label>
            <Input v-model.number="row.maxDailyTopupMyr" type="number" min="0.01" step="0.01" />
          </div>
          <div class="grid gap-1">
            <Label>冷却时间（分钟）</Label>
            <Input v-model.number="row.cooldownMinutes" type="number" min="0" max="43200" step="1" />
          </div>
          <div class="grid gap-1">
            <Label>单笔 Gas 费上限（MYR）</Label>
            <Input v-model.number="row.maximumGasFeeMyr" type="number" min="0.01" step="0.01" />
          </div>
        </div>
        <div class="mt-4 flex items-center justify-between gap-2">
          <span class="text-xs text-muted-foreground">保存后只更新该网络的政策。</span>
          <Button size="sm" :disabled="savingNetwork === row.network || !validRow(row)" @click="save(row)">
            {{ savingNetwork === row.network ? "保存中..." : "保存政策" }}
          </Button>
        </div>
      </div>
    </div>

    <div v-if="preview" class="rounded-lg border p-4">
      <div class="mb-3 flex items-center justify-between">
        <h2 class="font-semibold">只读扫描结果</h2>
        <span class="text-xs text-muted-foreground">不会创建 SideShift 订单或签名</span>
      </div>
      <div class="mb-3 flex flex-wrap gap-2 text-sm">
        <Badge>检查 {{ preview.checked }}</Badge>
        <Badge>Gas 缺口 {{ preview.deficits }}</Badge>
        <Badge>有资金来源 {{ preview.eligible }}</Badge>
        <Badge variant="destructive">错误 {{ preview.errors }}</Badge>
      </div>
      <div class="overflow-x-auto">
        <table class="w-full min-w-[720px] text-sm">
          <thead><tr class="border-b text-left"><th class="p-2">网络</th><th class="p-2">状态</th><th class="p-2">Gas 链上</th><th class="p-2">账本</th><th class="p-2">计划补充</th><th class="p-2">可用来源</th><th class="p-2">原因</th></tr></thead>
          <tbody>
            <tr v-for="item in preview.networks" :key="item.network" class="border-b">
              <td class="p-2 font-medium">{{ item.network }}</td>
              <td class="p-2">{{ item.status }}</td>
              <td class="p-2">{{ item.onChainBalance ?? "—" }}</td>
              <td class="p-2">{{ item.ledgerBalance ?? "—" }}</td>
              <td class="p-2">{{ item.plan?.eligible ? item.plan.topupQuantity : "—" }}</td>
              <td class="p-2">{{ item.sourceAssets?.join(", ") || "—" }}</td>
              <td class="p-2 text-muted-foreground">{{ item.reason || item.plan?.reason || "—" }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div class="rounded-lg border p-4">
      <h2 class="mb-3 font-semibold">最近 Gas 补充任务</h2>
      <div v-if="!topups.length" class="text-sm text-muted-foreground">暂无 Gas 补充任务。</div>
      <div v-else class="overflow-x-auto">
        <table class="w-full min-w-[760px] text-sm">
          <thead><tr class="border-b text-left"><th class="p-2">创建时间</th><th class="p-2">网络</th><th class="p-2">来源</th><th class="p-2">预期 Gas</th><th class="p-2">报价成本 MYR</th><th class="p-2">状态</th><th class="p-2">错误</th></tr></thead>
          <tbody>
            <tr v-for="row in topups" :key="row.topupId" class="border-b">
              <td class="p-2">{{ formatDate(row.createdAt) }}</td>
              <td class="p-2">{{ row.network }} · {{ row.gasAssetSymbol }}</td>
              <td class="p-2">{{ row.sourceAssetSymbol }} {{ row.sourceAmount }}</td>
              <td class="p-2">{{ row.expectedGasAmount }}</td>
              <td class="p-2">{{ row.quotedSourceCostMyrMinor === null ? "—" : (row.quotedSourceCostMyrMinor / 100).toFixed(2) }}</td>
              <td class="p-2"><Badge :variant="row.status === 'COMPLETED' ? 'default' : row.status === 'PAUSED_MANUAL_REVIEW' ? 'destructive' : 'secondary'">{{ row.status }}</Badge></td>
              <td class="p-2 text-muted-foreground">{{ row.failureCode || "—" }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { onMounted, ref } from "vue";
import AdminPageHeader from "@/components/admin/AdminPageHeader.vue";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { runTelefunc } from "@/lib/telefunc-client";
import { onProvisionTurnkeyEvmAutomationAccounts } from "@/server/accounting/digital-assets.admin.telefunc";
import { onTestNextTurnkeyGasSourceSigner } from "@/server/supplier/sideshift.admin.telefunc";
import {
  onGetSideShiftGasReserveDashboard,
  onPreviewSideShiftGasReserveScan,
  onSaveSideShiftGasReservePolicy,
} from "@/server/supplier/sideshift.admin.telefunc";

const NETWORKS = [
  { network: "ETHEREUM", gasAssetSymbol: "ETH" },
  { network: "BASE", gasAssetSymbol: "ETH" },
  { network: "ARBITRUM", gasAssetSymbol: "ETH" },
  { network: "OPTIMISM", gasAssetSymbol: "ETH" },
  { network: "POLYGON", gasAssetSymbol: "POL" },
  { network: "BSC", gasAssetSymbol: "BNB" },
  { network: "AVALANCHE", gasAssetSymbol: "AVAX" },
] as const;

type PolicyForm = {
  network: string;
  gasAssetSymbol: string;
  enabled: boolean;
  minimumReserveQuantity: string;
  targetReserveQuantity: string;
  maxTopupMyr: number;
  maxDailyTopupMyr: number;
  cooldownMinutes: number;
  maximumGasFeeMyr: number;
};
type Topup = Awaited<ReturnType<typeof onGetSideShiftGasReserveDashboard>>["topups"][number];
type Preview = {
  checked: number;
  deficits: number;
  eligible: number;
  skipped: number;
  errors: number;
  networks: Array<{
    network: string;
    status: string;
    reason?: string;
    onChainBalance?: string;
    ledgerBalance?: string;
    sourceAssets?: string[];
    plan?: { eligible: boolean; topupQuantity?: string; reason?: string };
  }>;
};

const rows = ref<PolicyForm[]>([]);
const topups = ref<Topup[]>([]);
const automation = ref({
  autoTransferEnabled: false,
  autoCreateEnabled: false,
  signerPreflightAcknowledged: false,
  signerPreflightReady: false,
  policyAcknowledged: false,
});
const preview = ref<Preview | null>(null);
const preflightStatus = ref<{
  ready: boolean;
  total: number;
  passed: number;
  failed: number;
  remaining: number;
  assets: Array<{ network: string; assetSymbol: string; status: "PASSED" | "FAILED" | "NOT_TESTED"; errorCode: string | null; retryAt: string | null }>;
} | null>(null);
const preflighting = ref(false);
const preflightMessage = ref("");
const loading = ref(false);
const previewing = ref(false);
const provisioning = ref(false);
const provisionResult = ref<{ createdCount: number; skippedCount: number } | null>(null);
const savingNetwork = ref<string | null>(null);

onMounted(load);

async function load() {
  loading.value = true;
  try {
    const data = await runTelefunc(() => onGetSideShiftGasReserveDashboard(), { errorMessage: "读取 Gas 储备政策失败。" });
    rows.value = NETWORKS.map((network) => {
      const saved = data.policies.find((item) => item.network === network.network);
      return {
        network: network.network,
        gasAssetSymbol: network.gasAssetSymbol,
        enabled: saved?.enabled ?? false,
        minimumReserveQuantity: saved?.minimumReserveQuantity ?? "",
        targetReserveQuantity: saved?.targetReserveQuantity ?? "",
        maxTopupMyr: saved ? saved.maxTopupMyrMinor / 100 : 0,
        maxDailyTopupMyr: saved ? saved.maxDailyTopupMyrMinor / 100 : 0,
        cooldownMinutes: saved?.cooldownMinutes ?? 360,
        maximumGasFeeMyr: saved?.maximumGasFeeMyr ?? 0,
      };
    });
    topups.value = data.topups;
    automation.value = data.automation;
    preflightStatus.value = data.signerPreflightStatus;
  } finally {
    loading.value = false;
  }
}

function validRow(row: PolicyForm) {
  return Boolean(row.minimumReserveQuantity.trim() && row.targetReserveQuantity.trim()
    && Number.isFinite(row.maxTopupMyr) && row.maxTopupMyr > 0
    && Number.isFinite(row.maxDailyTopupMyr) && row.maxDailyTopupMyr >= row.maxTopupMyr
    && Number.isSafeInteger(row.cooldownMinutes) && row.cooldownMinutes >= 0
    && Number.isFinite(row.maximumGasFeeMyr) && row.maximumGasFeeMyr > 0);
}

async function save(row: PolicyForm) {
  savingNetwork.value = row.network;
  try {
    await runTelefunc(() => onSaveSideShiftGasReservePolicy({
      network: row.network,
      enabled: row.enabled,
      minimumReserveQuantity: row.minimumReserveQuantity,
      targetReserveQuantity: row.targetReserveQuantity,
      maxTopupMyrMinor: Math.round(row.maxTopupMyr * 100),
      maxDailyTopupMyrMinor: Math.round(row.maxDailyTopupMyr * 100),
      cooldownMinutes: row.cooldownMinutes,
      maximumGasFeeMyr: row.maximumGasFeeMyr,
    }), { successMessage: row.network + " Gas 储备政策已保存。", errorMessage: "保存 Gas 储备政策失败。" });
    await load();
  } finally {
    savingNetwork.value = null;
  }
}

async function testNextSigner() {
  preflighting.value = true;
  preflightMessage.value = "";
  try {
    const result = await runTelefunc(() => onTestNextTurnkeyGasSourceSigner(), { errorMessage: "Turnkey 稳定币签名预检请求失败。" });
    preflightStatus.value = result.preflight;
    if (result.status === "PASSED") {
      preflightMessage.value = "已通过 " + result.asset.network + " " + result.asset.assetSymbol + "；再次点击才会测试下一项。";
    } else if (result.status === "FAILED") {
      preflightMessage.value = "预检失败：" + result.errorCode + "。请先解决原因；系统会在冷却结束前阻止重复测试。";
    } else if (result.status === "BLOCKED") {
      preflightMessage.value = "预检暂时冷却，最早可于 " + formatDate(result.retryAt) + " 重试。";
    } else {
      preflightMessage.value = "所有已配置稳定币签名预检均已通过。";
    }
    await load();
  } finally {
    preflighting.value = false;
  }
}
async function provisionAccounts() {
  provisioning.value = true;
  try {
    const result = await runTelefunc(() => onProvisionTurnkeyEvmAutomationAccounts(), {
      successMessage: "Turnkey EVM 账本账户检查完成。",
      errorMessage: "补齐 Turnkey EVM 账本账户失败。",
    });
    provisionResult.value = { createdCount: result.createdCount, skippedCount: result.skippedCount };
    await load();
  } finally {
    provisioning.value = false;
  }
}

async function runPreview() {
  previewing.value = true;
  try {
    preview.value = await runTelefunc(() => onPreviewSideShiftGasReserveScan(), { errorMessage: "Gas 储备只读扫描失败。" }) as unknown as Preview;
  } finally {
    previewing.value = false;
  }
}

function formatDate(value: string) {
  return new Date(value).toLocaleString("en-MY", { timeZone: "Asia/Kuala_Lumpur" });
}
</script>
