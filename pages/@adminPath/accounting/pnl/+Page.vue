<template>
  <section class="flex w-full flex-col gap-6">
    <AdminPageHeader />

    <div class="grid gap-6 lg:grid-cols-2">
      <div class="rounded-xl border bg-card p-4">
        <h2 class="text-sm font-semibold">录入通用日记账 (General Ledger)</h2>
        <p class="mt-1 text-xs text-muted-foreground">
          广告费、域名、公司邮箱、SST、WHT、服务器费等都可以记。选对<strong>类型</strong>：营业费用用
          Expense（所有经营支出都会进入账面 P&L，是否可税前扣除另行分类）；个人垫付用 Expense_Personal_Advance /
          Cogs_Personal_Advance（记录 Owner Current Account）；公司还款用 Reimburse_Owner（只减少老板往来余额，不进 P&L）。
          金额按类型填写：支出/垫付/还款为负数，收入/注资/钱包退款为正数。
        </p>

        <div class="mt-3 flex flex-wrap gap-1.5">
          <button
            v-for="preset in expensePresets"
            :key="preset.label"
            type="button"
            class="rounded-full border bg-muted/40 px-2.5 py-1 text-[11px] font-medium hover:border-brand hover:bg-brand-soft hover:text-brand"
            @click="applyPreset(preset)"
          >
            {{ preset.label }}
          </button>
        </div>

        <div class="mt-4 space-y-3">
          <div class="space-y-1">
            <label class="text-xs font-medium">日期</label>
            <Input v-model="gl.entryDate" type="date" />
          </div>
          <div class="space-y-1">
            <label class="text-xs font-medium">类型</label>
            <select v-model="gl.type" class="flex h-9 w-full rounded-md border bg-background px-3 text-sm" @change="onTypeChange">
              <option value="Expense">Expense（营业费用：广告/域名/邮箱/SST/WHT/服务器）</option>
              <option value="Expense_Personal_Advance">Expense Personal Advance（个人垫付费用 → 进 P&L + 负债）</option>
              <option value="Cogs_Personal_Advance">COGS Personal Advance（个人垫付进货/材料 → 进 COGS + 负债）</option>
              <option value="Reimburse_Owner">Reimburse Owner（公司还款给老板 → 只清负债，不进 P&L）</option>
              <option value="Other_Income">Other Income（其他收入：利息/理赔等，进 P&L）</option>
              <option value="Owner_Drawing">Owner Drawing（老板提款，不进 P&L）</option>
              <option value="Prepayment">Prepayment（供应商预存款，资产）</option>
              <option value="Capital_Injection">Capital Injection（注资）</option>
              <option value="Asset_Transfer">Asset Transfer（资产划转）</option>
            </select>
          </div>
          <div class="space-y-1">
            <label class="text-xs font-medium">金额 MYR（支出填负数，如 -150）</label>
            <Input v-model.number="gl.amountMyr" type="number" step="0.01" />
          </div>
          <div class="space-y-1">
            <label class="text-xs font-medium">描述</label>
            <Input
              v-model="gl.description"
              placeholder="Repay owner advance - Taobao order #..."
            />
          </div>
          <div v-if="gl.type === 'Reimburse_Owner' || gl.type === 'Expense_Personal_Advance'" class="grid gap-2 sm:grid-cols-2">
            <div class="space-y-1">
              <label class="text-xs font-medium">关联订单 ID（可选）</label>
              <Input v-model="gl.relatedOrderPk" inputmode="numeric" placeholder="系统订单 ID" />
            </div>
            <div class="space-y-1">
              <label class="text-xs font-medium">淘宝单号 / 付款参考（可选）</label>
              <Input v-model="gl.externalRef" placeholder="淘宝订单号或银行参考" />
            </div>
          </div>
          <div v-if="['Expense', 'Owner_Drawing', 'Prepayment', 'Capital_Injection', 'Other_Income', 'Reimburse_Owner'].includes(gl.type)" class="space-y-1">
            <label class="text-xs font-medium">资金使用 / 进入哪个银行账户（可选）</label>
            <select v-model="gl.cashAccountId" class="h-9 w-full rounded-md border bg-background px-3 text-sm">
              <option value="">暂不指定银行账户</option>
              <option v-for="account in bankAccounts" :key="account.accountId" :value="account.accountId">{{ account.name }}</option>
            </select>
          </div>
          <label class="flex items-center gap-2 text-xs">
            <input
              v-model="gl.isTaxDeductible"
              type="checkbox"
              :disabled="!taxDeductibleEditable"
            />
            可税前扣除
            <span class="text-muted-foreground">
              （仅用于税务分类，不会决定该支出是否进入账面 P&L）
            </span>
          </label>
          <p v-if="gl.type === 'Cogs_Personal_Advance'" class="text-[11px] text-amber-700 dark:text-amber-400">
            直接对应某笔顾客订单的淘宝成本，请优先在「订单管理」使用「录入个人垫付成本」；这里仅用于没有单一订单对应的汇总采购。
          </p>
          <p v-else-if="gl.type === 'Expense_Personal_Advance'" class="text-[11px] text-amber-700 dark:text-amber-400">
            请保留供应商订单、个人 TNG/银行卡扣款截图及业务用途证明；之后用 Reimburse_Owner 记录公司还款。
          </p>
          <p v-else-if="gl.type === 'Reimburse_Owner'" class="text-[11px] text-muted-foreground">
            此笔只清偿 Owner Advance 负债，不会再次计入利润表费用。建议描述：Reimburse Owner Advance - Taobao order #…
          </p>
          <Button :disabled="savingGl" @click="createGl">{{ savingGl ? "保存中..." : "记一笔" }}</Button>
        </div>
      </div>

      <div class="rounded-xl border bg-card p-4">
        <h2 class="text-sm font-semibold">月度 P&L 与一键归档</h2>
        <p class="mt-1 text-xs text-muted-foreground">
          收入/COGS 来自已支付订单；经营费用全部进入账面利润。可抵扣与不可抵扣费用分开显示，方便报税时调整。
          一键导出为 <strong>单个 ZIP</strong>。
        </p>
        <div class="mt-4 flex flex-wrap items-end gap-2">
          <div class="space-y-1">
            <label class="text-xs font-medium">年月</label>
            <Input v-model="yearMonth" class="w-36" placeholder="2026-11" />
          </div>
          <Button :disabled="running" @click="runPnL">{{ running ? "计算中..." : "生成本月 P&L" }}</Button>
          <Button v-if="csv" variant="outline" @click="downloadCsv">下载 P&L CSV</Button>
          <Button :disabled="exporting" variant="secondary" @click="exportPack">
            {{ exporting ? "打包中..." : "一键下载 ZIP（当月全表）" }}
          </Button>
        </div>

        <table v-if="pnl" class="mt-4 w-full text-sm">
          <tbody>
            <tr class="border-t"><td class="py-2">Gross Sales Revenue</td><td class="text-right">{{ fmt(pnl.grossSalesRevenueMyr) }}</td></tr>
            <tr class="border-t"><td class="py-2 text-muted-foreground">Less: Sales Discounts</td><td class="text-right">({{ fmt(pnl.salesDiscountsMyr) }})</td></tr>
            <tr class="border-t"><td class="py-2 text-muted-foreground">Less: Refunds / Sales Returns</td><td class="text-right">({{ fmt(pnl.salesReturnsMyr) }})</td></tr>
            <tr class="border-t"><td class="py-2 font-medium">Net Sales Revenue</td><td class="text-right font-medium">{{ fmt(pnl.salesRevenueMyr) }}</td></tr>
            <tr class="border-t"><td class="py-2 text-muted-foreground">Less: COGS</td><td class="text-right">({{ fmt(pnl.cogsMyr) }})</td></tr>
            <tr v-if="pnl.cogsPersonalAdvanceMyr" class="border-t">
              <td class="py-1 pl-4 text-xs text-muted-foreground">of which personal-advance COGS</td>
              <td class="text-right text-xs">({{ fmt(pnl.cogsPersonalAdvanceMyr) }})</td>
            </tr>
            <tr class="border-t"><td class="py-2 font-medium">Gross Profit</td><td class="text-right font-medium">{{ fmt(pnl.grossProfitMyr) }}</td></tr>
            <tr class="border-t"><td class="py-2 text-muted-foreground">Less: Gateway Fees</td><td class="text-right">({{ fmt(pnl.gatewayFeesMyr) }})</td></tr>
            <tr class="border-t"><td class="py-2 text-muted-foreground">Less: 所有账面经营费用</td><td class="text-right">({{ fmt(pnl.glExpensesMyr) }})</td></tr>
            <tr class="border-t"><td class="py-1 pl-4 text-xs text-muted-foreground">其中：标记为可税前扣除</td><td class="text-right text-xs">({{ fmt(pnl.taxDeductibleExpensesMyr) }})</td></tr>
            <tr class="border-t"><td class="py-1 pl-4 text-xs text-muted-foreground">其中：标记为不可税前扣除</td><td class="text-right text-xs">({{ fmt(pnl.nonDeductibleExpensesMyr) }})</td></tr>
            <tr v-if="pnl.otherIncomeMyr" class="border-t">
              <td class="py-2 text-muted-foreground">Add: Other Income</td>
              <td class="text-right">{{ fmt(pnl.otherIncomeMyr) }}</td>
            </tr>
            <tr class="border-t"><td class="py-2 text-muted-foreground">FX Gain/Loss</td><td class="text-right" :class="pnl.realisedFxGainLossMyr >= 0 ? 'text-emerald-600' : 'text-destructive'">{{ fmt(pnl.realisedFxGainLossMyr) }}</td></tr>
            <tr class="border-t border-t-2"><td class="py-2 font-semibold">Net Profit (Form B)</td><td class="text-right font-semibold">{{ fmt(pnl.netProfitMyr) }}</td></tr>
          </tbody>
        </table>

        <div v-if="pnl" class="mt-4 rounded-md bg-muted/50 p-3 text-xs text-muted-foreground space-y-1">
          <p>
            不进 P&L：提款 {{ fmt(pnl.excluded.ownerDrawingsMyr) }} · 预存款
            {{ fmt(pnl.excluded.prepaymentsMyr) }} · 注资 {{ fmt(pnl.excluded.capitalInjectionMyr) }}
          </p>
          <p>
            Owner Current Account 本月净变动：
            <span class="font-medium text-foreground">{{ fmt(pnl.excluded.ownerAdvanceMyr) }}</span>
            · 截至月末累计余额：
            <span class="font-medium text-foreground">{{ fmt(pnl.ownerAdvanceBalanceMyr) }}</span>
            （正数 = 企业尚未归还的老板垫付款）
          </p>
        </div>
        <p v-if="lastExportNote" class="mt-2 text-xs text-muted-foreground">{{ lastExportNote }}</p>
      </div>
    </div>

    <div class="rounded-xl border bg-card">
      <div class="flex items-center justify-between border-b px-4 py-3">
        <h2 class="text-sm font-semibold">近期 GL 分录</h2>
        <Button size="sm" variant="outline" :disabled="loading" @click="load">刷新</Button>
      </div>
      <table class="w-full text-sm">
        <thead class="text-left text-muted-foreground">
          <tr>
            <th class="px-3 py-2">ID</th>
            <th class="px-3 py-2">日期</th>
            <th class="px-3 py-2">类型</th>
            <th class="px-3 py-2">描述</th>
            <th class="px-3 py-2">金额</th>
            <th class="px-3 py-2">可抵扣</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in entries" :key="row.entryId" class="border-t">
            <td class="px-3 py-2 font-mono text-xs">{{ row.entryId }}</td>
            <td class="px-3 py-2">{{ row.entryDate.slice(0, 10) }}</td>
            <td class="px-3 py-2">{{ row.type }}</td>
            <td class="px-3 py-2">{{ row.description }}</td>
            <td class="px-3 py-2">{{ row.amountMyr }}</td>
            <td class="px-3 py-2">{{ row.isTaxDeductible ? "是" : "否" }}</td>
          </tr>
          <tr v-if="!entries.length">
            <td colspan="6" class="px-3 py-8 text-center text-muted-foreground">暂无分录</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from "vue";
import { toast } from "vue-sonner";
import AdminPageHeader from "@/components/admin/AdminPageHeader.vue";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { runTelefunc, userErrorMessage } from "@/lib/telefunc-client";
import {
  onCreateGlEntry,
  onExportMonthlyPack,
  onGenerateMonthlyPnL,
  onListGlEntries,
} from "@/server/accounting/pnl.admin.telefunc";
import { onListAcctFinancialAccounts } from "@/server/accounting/settlement.admin.telefunc";

type GlType =
  | "Expense"
  | "Expense_Personal_Advance"
  | "Cogs_Personal_Advance"
  | "Reimburse_Owner"
  | "Other_Income"
  | "Owner_Drawing"
  | "Prepayment"
  | "Capital_Injection"
  | "Asset_Transfer";

const loading = ref(false);
const savingGl = ref(false);
const running = ref(false);
const exporting = ref(false);
const lastExportNote = ref("");
const bankAccounts = ref<Array<{ accountId: string; name: string }>>([]);
const entries = ref<
  Array<{
    entryId: string;
    entryDate: string;
    type: string;
    description: string;
    amountMyr: number;
    isTaxDeductible: boolean;
  }>
>([]);

const yearMonth = ref(new Date().toISOString().slice(0, 7));
const pnl = ref<null | {
  grossSalesRevenueMyr: number;
  salesDiscountsMyr: number;
  salesReturnsMyr: number;
  salesRevenueMyr: number;
  cogsMyr: number;
  grossProfitMyr: number;
  gatewayFeesMyr: number;
  glExpensesMyr: number;
  taxDeductibleExpensesMyr: number;
  nonDeductibleExpensesMyr: number;
  ownerAdvanceBalanceMyr: number;
  otherIncomeMyr?: number;
  realisedFxGainLossMyr: number;
  netProfitMyr: number;
  cogsPersonalAdvanceMyr?: number;
  excluded: {
    ownerDrawingsMyr: number;
    prepaymentsMyr: number;
    capitalInjectionMyr: number;
    assetTransferMyr?: number;
    ownerAdvanceMyr?: number;
  };
}>(null);
const csv = ref("");

const gl = reactive({
  entryDate: new Date().toISOString().slice(0, 10),
  type: "Expense" as GlType,
  description: "",
  amountMyr: 0,
  isTaxDeductible: true,
  relatedOrderPk: "",
  externalRef: "",
  cashAccountId: "",
});

watch(() => gl.type, (type) => {
  const bankLinkedTypes: GlType[] = ["Expense", "Owner_Drawing", "Prepayment", "Capital_Injection", "Other_Income", "Reimburse_Owner"];
  if (!bankLinkedTypes.includes(type)) gl.cashAccountId = "";
});

const taxDeductibleEditable = computed(
  () =>
    gl.type === "Expense" ||
    gl.type === "Expense_Personal_Advance" ||
    gl.type === "Cogs_Personal_Advance",
);

/** Quick-fill common business costs. */
const expensePresets = [
  { label: "广告费", description: "Advertising / Meta / Google ads", type: "Expense" as const, deductible: true },
  { label: "域名", description: "Domain registration / renewal", type: "Expense" as const, deductible: true },
  { label: "公司邮箱", description: "Business email / Google Workspace", type: "Expense" as const, deductible: true },
  { label: "服务器/托管", description: "Server / Cloudflare / hosting", type: "Expense" as const, deductible: true },
  { label: "SST", description: "SST payment (service tax)", type: "Expense" as const, deductible: true },
  { label: "WHT", description: "Withholding tax payment", type: "Expense" as const, deductible: true },
  {
    label: "个人垫付费用",
    description: "Taobao packaging paid by personal TNG #order",
    type: "Expense_Personal_Advance" as const,
    deductible: true,
  },
  {
    label: "个人垫付COGS",
    description: "Taobao COGS paid by personal TNG #order",
    type: "Cogs_Personal_Advance" as const,
    deductible: true,
  },
  {
    label: "还款业主垫款",
    description: "Reimburse Owner Advance - Taobao order #",
    type: "Reimburse_Owner" as const,
    deductible: false,
  },
  { label: "供应商预存", description: "Supplier prepayment top-up", type: "Prepayment" as const, deductible: false },
  { label: "银行利息", description: "Bank interest", type: "Other_Income" as const, deductible: false },
  { label: "老板提款", description: "Owner drawing", type: "Owner_Drawing" as const, deductible: false },
];

function onTypeChange() {
  if (
    gl.type === "Expense" ||
    gl.type === "Expense_Personal_Advance" ||
    gl.type === "Cogs_Personal_Advance"
  ) {
    gl.isTaxDeductible = true;
  } else {
    gl.isTaxDeductible = false;
  }
}

function applyPreset(preset: (typeof expensePresets)[number]) {
  gl.type = preset.type;
  gl.description = preset.description;
  gl.isTaxDeductible = preset.deductible;
  if (gl.amountMyr === 0) {
    gl.amountMyr =
      gl.type === "Other_Income" || gl.type === "Capital_Injection" ? 0.01 : -0.01;
  }
  toast.message(`已填：${preset.label}（请改金额后点「记一笔」）`);
}

function fmt(n: number) {
  return Number(n ?? 0).toLocaleString("en-MY", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function downloadBlob(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function downloadText(filename: string, content: string, mime = "text/csv;charset=utf-8") {
  downloadBlob(filename, new Blob([content], { type: mime }));
}

/** Minimal ZIP (store only, no compression) — no extra dependency. */
function buildZipBlob(files: Array<{ filename: string; content: string }>): Blob {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  const u16 = (n: number) => {
    const b = new Uint8Array(2);
    new DataView(b.buffer).setUint16(0, n, true);
    return b;
  };
  const u32 = (n: number) => {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, n, true);
    return b;
  };
  const crc32 = (data: Uint8Array) => {
    let c = 0xffffffff;
    for (let i = 0; i < data.length; i++) {
      c ^= data[i]!;
      for (let k = 0; k < 8; k++) c = c & 1 ? (0xedb88320 ^ (c >>> 1)) : c >>> 1;
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const concat = (chunks: Uint8Array[]) => {
    const len = chunks.reduce((s, x) => s + x.length, 0);
    const out = new Uint8Array(len);
    let o = 0;
    for (const x of chunks) {
      out.set(x, o);
      o += x.length;
    }
    return out;
  };

  for (const f of files) {
    const nameBytes = enc.encode(f.filename);
    const data = enc.encode(f.content);
    const crc = crc32(data);
    const local = concat([
      u32(0x04034b50),
      u16(20),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(crc),
      u32(data.length),
      u32(data.length),
      u16(nameBytes.length),
      u16(0),
      nameBytes,
      data,
    ]);
    parts.push(local);
    central.push(
      concat([
        u32(0x02014b50),
        u16(20),
        u16(20),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u32(crc),
        u32(data.length),
        u32(data.length),
        u16(nameBytes.length),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u32(0),
        u32(offset),
        nameBytes,
      ]),
    );
    offset += local.length;
  }

  const centralBlob = concat(central);
  const end = concat([
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(files.length),
    u16(files.length),
    u32(centralBlob.length),
    u32(offset),
    u16(0),
  ]);
  return new Blob([concat([...parts, centralBlob, end])], { type: "application/zip" });
}

function downloadCsv() {
  if (!csv.value) return;
  downloadText(`Sparkpay-${yearMonth.value}-08_pnl.csv`, csv.value);
}

async function load() {
  loading.value = true;
  try {
    const [res, accounts] = await Promise.all([
      runTelefunc(() => onListGlEntries(), { notifyError: false }),
      runTelefunc(() => onListAcctFinancialAccounts(), { notifyError: false }),
    ]);
    entries.value = res?.items ?? [];
    bankAccounts.value = accounts.items.filter((account) => account.accountType === "BANK" && account.isActive)
      .map((account) => ({ accountId: account.accountId, name: account.name }));
  } catch (e) {
    toast.error(userErrorMessage(e));
  } finally {
    loading.value = false;
  }
}

async function createGl() {
  if (!gl.description.trim()) {
    toast.error("请填写描述（建议写订单号，便于 LHDN 交叉核对）");
    return;
  }
  if (!gl.amountMyr) {
    toast.error("金额不能为 0");
    return;
  }
  savingGl.value = true;
  try {
    await runTelefunc(
      () =>
        onCreateGlEntry({
          entryDate: gl.entryDate,
          type: gl.type,
          description: gl.description,
          amountMyr: gl.amountMyr,
          isTaxDeductible: gl.isTaxDeductible,
          relatedOrderPk: gl.relatedOrderPk.trim() ? Number(gl.relatedOrderPk) : undefined,
          externalRef: gl.externalRef.trim() || undefined,
          cashAccountId: gl.cashAccountId || undefined,
        }),
      { notifyError: false },
    );
    toast.success("已记账");
    gl.description = "";
    gl.amountMyr = 0;
    gl.relatedOrderPk = "";
    gl.externalRef = "";
    gl.cashAccountId = "";
    await load();
  } catch (e) {
    toast.error(userErrorMessage(e));
  } finally {
    savingGl.value = false;
  }
}

async function runPnL() {
  running.value = true;
  try {
    const res = await runTelefunc(
      () => onGenerateMonthlyPnL({ yearMonth: yearMonth.value, save: true }),
      { notifyError: false },
    );
    pnl.value = res?.pnl ?? null;
    csv.value = res?.csv ?? "";
    toast.success("P&L 已生成");
  } catch (e) {
    toast.error(userErrorMessage(e));
  } finally {
    running.value = false;
  }
}

async function exportPack() {
  exporting.value = true;
  lastExportNote.value = "";
  try {
    const pack = await runTelefunc(
      () => onExportMonthlyPack({ yearMonth: yearMonth.value }),
      { notifyError: false },
    );
    const files = pack?.files ?? [];
    if (!files.length) {
      toast.error("本月没有可导出的文件");
      return;
    }
    // One ZIP, clear name: Sparkpay-2026-11_monthly_pack.zip
    const zipName = `Sparkpay-${yearMonth.value}_monthly_pack.zip`;
    const zip = buildZipBlob(
      files.map((f: { filename: string; content: string }) => ({
        filename: f.filename,
        content: f.content,
      })),
    );
    downloadBlob(zipName, zip);
    lastExportNote.value = `已下载 ${zipName}（内含 ${files.length} 个文件）`;
    toast.success(`已下载 ZIP：${zipName}`);
  } catch (e) {
    toast.error(userErrorMessage(e));
  } finally {
    exporting.value = false;
  }
}

onMounted(() => {
  void load();
});
</script>
