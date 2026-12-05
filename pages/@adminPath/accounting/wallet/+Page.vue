<template>
  <main class="mx-auto max-w-3xl space-y-8 p-4 sm:p-6">
    <div>
      <h1 class="text-xl font-bold">Supplier prepaid wallet</h1>
      <p class="mt-1 text-sm text-muted-foreground">
        记录供应商预存充值、Owner Clearing（公司转入私人户口的待核销款）、老板个人垫款及平台费，并生成钱包对账单 / COGS CSV。
      </p>
    </div>

    <section class="space-y-3 rounded-xl border p-4">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h2 class="font-semibold">1. 记录公司转入私人户口（Owner Clearing）</h2>
        <span class="text-sm font-semibold tabular-nums">待核销余额：RM {{ ownerClearingBalanceMyr.toFixed(2) }}</span>
      </div>
      <p class="text-xs text-muted-foreground">
        公司银行转账给你、只是暂时由私人户口代付业务供应商时，先在这里登记。它只把 Business Bank 转成 Owner Clearing，不记 Owner Drawing，也不记 Owner Advance。
      </p>
      <div class="grid gap-2 sm:grid-cols-2">
        <label class="grid gap-1 text-sm">转账日期<input v-model="clearingTransfer.date" type="date" class="h-9 rounded-md border px-2" /></label>
        <label class="grid gap-1 text-sm">转出公司银行
          <select v-model="clearingTransfer.bankAccountId" class="h-9 rounded-md border bg-background px-2">
            <option value="" disabled>选择实际扣款的公司银行</option>
            <option v-for="bank in bankAccounts" :key="bank.accountId" :value="bank.accountId">{{ bank.accountName }}</option>
          </select>
        </label>
        <label class="grid gap-1 text-sm">转账金额 MYR（块）<input v-model.number="clearingTransfer.amount" type="number" step="0.01" min="0.01" class="h-9 rounded-md border px-2" placeholder="例如 1000.00" /></label>
        <label class="grid gap-1 text-sm">银行流水参考编号<input v-model="clearingTransfer.reference" class="h-9 rounded-md border px-2" placeholder="填写公司银行转出记录的 Reference" /></label>
        <label class="grid gap-1 text-sm sm:col-span-2">备注 / 转入哪个私人户口（可选）<input v-model="clearingTransfer.notes" class="h-9 rounded-md border px-2" placeholder="例如转入个人 Maybank，仅用于支付 MooGold" /></label>
      </div>
      <button type="button" class="rounded-lg border px-3 py-2 text-sm font-medium" :disabled="busy || !bankAccounts.length" @click="saveOwnerClearingTransfer">
        记录公司转款
      </button>
      <p v-if="!bankAccounts.length" class="text-xs text-destructive">尚未建立公司银行账户，请先在会计账户中建立 BANK 账户。</p>
    </section>

    <section class="space-y-3 rounded-xl border p-4">
      <h2 class="font-semibold">2. 记录供应商钱包充值 (Top-up)</h2>
      <p v-if="topup.fundedBy === 'company'" class="text-xs text-muted-foreground">直接由公司银行账户支付供应商充值和手续费；钱包只增加充值金额，手续费单独记为费用。</p>
      <p v-else-if="topup.fundedBy === 'owner'" class="text-xs text-muted-foreground">真正使用你原有的个人资金充值：增加供应商预付款资产，同时增加 Owner Advance；手续费也作为个人垫付费用。</p>
      <p v-else-if="topup.fundedBy === 'owner-capital'" class="text-xs text-muted-foreground">你明确将个人资金永久投入 Sparkpay：借记 Supplier Prepaid，贷记 Owner Capital 权益，不形成公司欠款；手续费计入费用并冲减资本投入。</p>
      <p v-else class="text-xs text-muted-foreground">使用上面已登记的公司转款余额支付供应商充值和手续费：系统会记录正常 Prepayment，并核销 Owner Clearing，不会增加 Owner Advance。</p>
      <div class="grid gap-2 sm:grid-cols-2">
        <label class="grid gap-1 text-sm">日期<input v-model="topup.date" type="date" class="h-9 rounded-md border px-2" /></label>
        <label class="grid gap-1 text-sm">充值金额 MYR（块）<input v-model.number="topup.amount" type="number" step="0.01" min="0" class="h-9 rounded-md border px-2" placeholder="1000.00" /></label>
        <label class="grid gap-1 text-sm">渠道手续费 MYR（块）<input v-model.number="topup.fee" type="number" step="0.01" min="0" class="h-9 rounded-md border px-2" placeholder="1.50" /></label>
        <label class="grid gap-1 text-sm">实际付款人
          <select v-model="topup.fundedBy" class="h-9 rounded-md border bg-background px-2">
            <option value="company">公司账户付款</option>
            <option value="owner">老板个人垫付（增加 Owner Advance，可报销）</option>
            <option value="owner-capital">老板个人资金永久投入（Owner Capital，不形成公司欠款）</option>
            <option value="owner-clearing">公司资金已转入私人户口（使用 Owner Clearing）</option>
          </select>
        </label>
        <label v-if="topup.fundedBy === 'company'" class="grid gap-1 text-sm sm:col-span-2">实际扣款的公司银行账户
          <select v-model="topup.bankAccountId" class="h-9 rounded-md border bg-background px-2">
            <option value="">选择实际扣款银行</option>
            <option v-for="bank in bankAccounts" :key="bank.accountId" :value="bank.accountId">{{ bank.accountName }}</option>
          </select>
        </label>
        <label class="grid gap-1 text-sm">付款渠道
          <select v-model="topup.channel" class="h-9 rounded-md border bg-background px-2">
            <option value="">（未指定）</option>
            <option value="fpx">FPX</option>
            <option value="tng">TnG</option>
            <option value="wire">银行转账</option>
            <option value="other">其他</option>
          </select>
        </label>
        <label class="grid gap-1 text-sm sm:col-span-2">Invoice #<input v-model="topup.invoice" class="h-9 rounded-md border px-2" placeholder="Invoice #12345" /></label>
        <label class="grid gap-1 text-sm">
          供应商
          <select v-model="topup.supplier" class="h-9 rounded-md border bg-background px-2">
            <option v-for="s in supplierOptions" :key="s.key" :value="s.key">
              {{ s.label }} ({{ s.key }})
            </option>
          </select>
        </label>
      </div>
      <button type="button" class="rounded-lg bg-brand px-3 py-2 text-sm font-medium text-white" :disabled="busy" @click="saveTopup">保存充值</button>
    </section>

    <section class="space-y-3 rounded-xl border p-4">
      <h2 class="font-semibold">3. 平台 / 会员费 (非 COGS)</h2>
      <div class="grid gap-2 sm:grid-cols-2">
        <label class="grid gap-1 text-sm">日期<input v-model="fee.date" type="date" class="h-9 rounded-md border px-2" /></label>
        <label class="grid gap-1 text-sm">金额 MYR（块）<input v-model.number="fee.amount" type="number" step="0.01" class="h-9 rounded-md border px-2" /></label>
        <label class="grid gap-1 text-sm">
          供应商
          <select v-model="fee.supplier" class="h-9 rounded-md border bg-background px-2">
            <option v-for="s in supplierOptions" :key="s.key" :value="s.key">
              {{ s.label }} ({{ s.key }})
            </option>
          </select>
        </label>
        <label class="grid gap-1 text-sm sm:col-span-2">备注<input v-model="fee.note" class="h-9 rounded-md border px-2" placeholder="Monthly membership" /></label>
      </div>
      <button type="button" class="rounded-lg border px-3 py-2 text-sm font-medium" :disabled="busy" @click="saveFee">保存平台费</button>
    </section>

    <section class="space-y-3 rounded-xl border p-4">
      <h2 class="font-semibold">4. MooGold API 余额核对（MYR）</h2>
      <p class="text-xs text-muted-foreground">
        比较 MooGold 最近一次 API 查询的余额与本月内部 Supplier Prepaid 月结余额。不会自动生成充值、退款或调整分录；发现差额时，请先核对 Reload、API 订单扣款、人工充值及手续费。
      </p>
      <div class="grid gap-2 sm:grid-cols-2">
        <label class="grid gap-1 text-sm">MooGold 供应商账户
          <select v-model="moogoldSelectedAccountId" class="h-9 rounded-md border bg-background px-2">
            <option value="">选择 MooGold API 账户</option>
            <option v-for="account in moogoldAccounts" :key="account.id" :value="account.id">{{ account.name }}</option>
          </select>
        </label>
        <div class="flex items-end">
          <button type="button" class="h-9 rounded-lg bg-brand px-3 text-sm font-medium text-white" :disabled="busy || refreshingMoogold || !moogoldSelectedAccountId || moogoldAccounts.length !== 1" @click="refreshMoogoldReconciliation">
            {{ refreshingMoogold ? "读取 MooGold 余额中..." : "刷新 API 余额并核对" }}
          </button>
        </div>
      </div>
      <div class="grid gap-2 sm:grid-cols-3">
        <div class="rounded-lg bg-muted/40 p-3">
          <p class="text-xs text-muted-foreground">MooGold API 余额</p>
          <p class="mt-1 text-lg font-semibold tabular-nums">RM {{ selectedMoogoldBalanceMyr === null ? "—" : selectedMoogoldBalanceMyr.toFixed(2) }}</p>
          <p class="mt-1 text-xs text-muted-foreground">{{ selectedMoogoldSyncedAt ? '上次同步：' + formatSyncTime(selectedMoogoldSyncedAt) : '尚未同步' }}</p>
        </div>
        <div class="rounded-lg bg-muted/40 p-3">
          <p class="text-xs text-muted-foreground">本月内部预付款余额</p>
          <p class="mt-1 text-lg font-semibold tabular-nums">RM {{ moogoldInternalBalanceMyr === null ? "—" : moogoldInternalBalanceMyr.toFixed(2) }}</p>
          <p class="mt-1 text-xs text-muted-foreground">{{ moogoldInternalYearMonth ? moogoldInternalYearMonth + ' 月结口径' : '刷新后计算' }}</p>
        </div>
        <div class="rounded-lg bg-muted/40 p-3">
          <p class="text-xs text-muted-foreground">API 与内部账面差额</p>
          <p class="mt-1 text-lg font-semibold tabular-nums">RM {{ moogoldDifferenceMyr === null ? "—" : moogoldDifferenceMyr.toFixed(2) }}</p>
          <p class="mt-1 text-xs text-muted-foreground">{{ moogoldDifferenceMyr === null ? '等待核对' : Math.abs(moogoldDifferenceMyr) <= 0.01 ? '余额一致（容差 RM0.01）' : moogoldDifferenceMyr > 0 ? 'API 余额高于内部账面' : 'API 余额低于内部账面' }}</p>
        </div>
      </div>
      <p v-if="!moogoldAccounts.length" class="text-xs text-muted-foreground">尚未配置可用的 MooGold 供应商账户。</p>
      <p v-else-if="moogoldAccounts.length > 1" class="text-xs text-destructive">目前配置了多个 MooGold API 账户，但内部钱包账本按供应商代码 moogold 汇总，没有按 supplierAccount ID 分账。为避免把总账余额错误地与单一 API 账户比较，暂不计算差额。</p>
      <p v-else-if="selectedMoogoldAccount && (selectedMoogoldAccount.currency !== 'MYR' || selectedMoogoldAccount.currencyDecimals !== 2)" class="text-xs text-muted-foreground">该账户仍有旧币种缓存，尚不能当作 MYR 显示。请刷新 API 余额以校正为 MYR。</p>
      <p v-else class="text-xs text-muted-foreground">刷新会调用所选账户的 MooGold user/balance API，并保存最新同步时间。API 余额单位固定为 MYR；这里不会再次换算成 USD。历史上使用 USD 设置的缓存值会在刷新前隐藏。</p>
    </section>

    <section class="space-y-3 rounded-xl border p-4">
      <h2 class="font-semibold">5. 月度对账单</h2>
      <div class="grid gap-2 sm:grid-cols-3">
        <label class="grid gap-1 text-sm">月份<input v-model="stmt.ym" type="month" class="h-9 rounded-md border px-2" /></label>
        <label class="grid gap-1 text-sm">手动期初余额（留空自动结转）<input v-model.number="stmt.opening" type="number" step="0.01" class="h-9 rounded-md border px-2" placeholder="自动计算" /></label>
        <label class="grid gap-1 text-sm">
          供应商
          <select v-model="stmt.supplier" class="h-9 rounded-md border bg-background px-2">
            <option v-for="s in supplierOptions" :key="s.key" :value="s.key">
              {{ s.label }} ({{ s.key }})
            </option>
          </select>
        </label>
      </div>
      <div class="flex flex-wrap gap-2">
        <button type="button" class="rounded-lg bg-brand px-3 py-2 text-sm font-medium text-white" :disabled="busy" @click="loadStmt">生成对账单</button>
        <button type="button" class="rounded-lg border px-3 py-2 text-sm font-medium" :disabled="busy" @click="exportCsv">导出 COGS CSV</button>
      </div>
      <pre v-if="stmtText" class="overflow-x-auto rounded-lg bg-muted p-3 text-xs leading-relaxed">{{ stmtText }}</pre>
    </section>
  </main>
</template>

<script lang="ts" setup>
import { computed, reactive, ref, onMounted } from "vue";
import { toast } from "vue-sonner";
import { runTelefunc } from "@/lib/telefunc-client";
import {
  onRecordSupplierTopup,
  onRecordSupplierPlatformFee,
  onGetSupplierWalletStatement,
  onExportSupplierCogsCsv,
} from "@/server/accounting/admin.telefunc";
import { onTestSupplierAccount } from "@/server/supplier/admin.telefunc";
import { onCreateOwnerClearingTransfer, onListAcctAccounts } from "@/server/accounting/settlement.admin.telefunc";
import { onListSupplierAccounts } from "@/server/supplier/admin.telefunc";

const busy = ref(false);
const stmtText = ref("");
const bankAccounts = ref<Array<{ accountId: string; accountName: string }>>([]);
const ownerClearingBalanceMyr = ref(0);
const moogoldAccounts = ref<Array<{
  id: string;
  name: string;
  currency: string;
  currencyDecimals: number;
  balanceMinor: string | null;
  balanceSyncedAt: string | null;
}>>([]);
const moogoldSelectedAccountId = ref("");
const refreshingMoogold = ref(false);
const moogoldInternalBalanceMyr = ref<number | null>(null);
const moogoldInternalYearMonth = ref<string | null>(null);
const selectedMoogoldAccount = computed(() =>
  moogoldAccounts.value.find((account) => account.id === moogoldSelectedAccountId.value) ?? null,
);
const selectedMoogoldBalanceMyr = computed(() => {
  const account = selectedMoogoldAccount.value;
  // Older MooGold cached values may have been stored under legacy USD settings.
  // Never present those cached figures as MYR until a successful MYR API refresh.
  if (
    !account ||
    account.currency !== "MYR" ||
    account.currencyDecimals !== 2 ||
    account.balanceMinor === null ||
    account.balanceMinor === ""
  ) return null;
  const minor = Number(account.balanceMinor);
  if (!Number.isFinite(minor)) return null;
  return minor / (10 ** account.currencyDecimals);
});
const selectedMoogoldSyncedAt = computed(() => selectedMoogoldAccount.value?.balanceSyncedAt ?? null);
const moogoldDifferenceMyr = computed(() =>
  selectedMoogoldBalanceMyr.value === null || moogoldInternalBalanceMyr.value === null
    ? null
    : Math.round((selectedMoogoldBalanceMyr.value - moogoldInternalBalanceMyr.value) * 100) / 100,
);
function formatSyncTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "时间未知" : date.toLocaleString("zh-MY", { timeZone: "Asia/Kuala_Lumpur" });
}

function localDateToday() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
const clearingTransfer = reactive({
  date: localDateToday(),
  bankAccountId: "",
  amount: 0,
  reference: "",
  notes: "",
});

type SupplierOption = { key: string; label: string };
const supplierOptions = ref<SupplierOption[]>([]);

const topup = reactive({ date: localDateToday(), amount: 0, fee: 0, invoice: "", supplier: "moogold", channel: "", fundedBy: "company" as "company" | "owner" | "owner-clearing" | "owner-capital", bankAccountId: "" });
const fee = reactive({ date: new Date().toISOString().slice(0, 10), amount: 0, note: "Monthly membership fee", supplier: "moogold" });
const stmt = reactive({
  ym: new Date().toISOString().slice(0, 7),
  opening: undefined as number | undefined,
  supplier: "moogold",
});

async function loadSuppliers() {
  try {
    const res = await runTelefunc(() => onListSupplierAccounts({}));
    const list =
      (res as { items?: Array<{
        id?: string;
        provider?: string;
        name?: string;
        enabled?: boolean;
        currency?: string;
        currencyDecimals?: number;
        balanceMinor?: string | null;
        balanceSyncedAt?: Date | string | null;
      }> })?.items ??
      (res as { accounts?: Array<{
        id?: string;
        provider?: string;
        name?: string;
        enabled?: boolean;
        currency?: string;
        currencyDecimals?: number;
        balanceMinor?: string | null;
        balanceSyncedAt?: Date | string | null;
      }> })?.accounts ??
      (Array.isArray(res) ? res as Array<{
        id?: string;
        provider?: string;
        name?: string;
        enabled?: boolean;
        currency?: string;
        currencyDecimals?: number;
        balanceMinor?: string | null;
        balanceSyncedAt?: Date | string | null;
      }> : []);

    moogoldAccounts.value = list
      .filter((account) => account.enabled !== false && account.provider?.toLowerCase() === "moogold" && account.id)
      .map((account) => ({
        id: String(account.id),
        name: account.name?.trim() || "MooGold",
        currency: account.currency || "MYR",
        currencyDecimals: Number.isInteger(account.currencyDecimals) ? Number(account.currencyDecimals) : 2,
        balanceMinor: account.balanceMinor === null || account.balanceMinor === undefined ? null : String(account.balanceMinor),
        balanceSyncedAt: account.balanceSyncedAt ? new Date(account.balanceSyncedAt).toISOString() : null,
      }));
    if (!moogoldAccounts.value.some((account) => account.id === moogoldSelectedAccountId.value)) {
      moogoldSelectedAccountId.value = moogoldAccounts.value[0]?.id ?? "";
      moogoldInternalBalanceMyr.value = null;
      moogoldInternalYearMonth.value = null;
    }

    const map = new Map<string, string>();
    for (const a of list) {
      if (a.enabled === false) continue;
      const key = String(a.provider || "").trim().toLowerCase();
      if (!key) continue;
      if (!map.has(key)) {
        map.set(key, a.name?.trim() || key);
      }
    }

    if (map.size > 0) {
      supplierOptions.value = [...map.entries()].map(([key, label]) => ({ key, label }));
    } else {
      supplierOptions.value = [{ key: "moogold", label: "MooGold" }];
    }

    const firstKey = supplierOptions.value[0].key;
    if (!supplierOptions.value.some((s) => s.key === topup.supplier)) topup.supplier = firstKey;
    if (!supplierOptions.value.some((s) => s.key === fee.supplier)) fee.supplier = firstKey;
    if (!supplierOptions.value.some((s) => s.key === stmt.supplier)) stmt.supplier = firstKey;
  } catch {
    supplierOptions.value = [{ key: "moogold", label: "MooGold" }];
  }
}

async function loadAccountingAccounts() {
  try {
    const result = await runTelefunc(() => onListAcctAccounts(), { errorMessage: "读取会计账户失败" });
    bankAccounts.value = result.items
      .filter((item) => item.accountType === "BANK" && item.isActive)
      .map((item) => ({ accountId: item.accountId, accountName: item.accountName }));
    ownerClearingBalanceMyr.value = Number(result.items.find((item) => item.accountType === "OWNER_CLEARING")?.balanceMyr ?? 0);
    if (!bankAccounts.value.some((item) => item.accountId === clearingTransfer.bankAccountId)) {
      clearingTransfer.bankAccountId = bankAccounts.value[0]?.accountId ?? "";
    }
    if (!bankAccounts.value.some((item) => item.accountId === topup.bankAccountId)) {
      topup.bankAccountId = bankAccounts.value[0]?.accountId ?? "";
    }
  } catch {
    bankAccounts.value = [];
    ownerClearingBalanceMyr.value = 0;
  }
}

onMounted(() => {
  loadSuppliers();
  void loadAccountingAccounts();
});

async function saveOwnerClearingTransfer() {
  if (!clearingTransfer.bankAccountId || !Number.isFinite(clearingTransfer.amount) || clearingTransfer.amount <= 0 || !clearingTransfer.reference.trim()) {
    toast.error("请填写公司转出银行、正数金额和银行流水参考编号");
    return;
  }
  busy.value = true;
  try {
    await runTelefunc(() => onCreateOwnerClearingTransfer({
      bankAccountId: clearingTransfer.bankAccountId,
      amountMyr: clearingTransfer.amount,
      transferDate: clearingTransfer.date,
      bankReference: clearingTransfer.reference.trim(),
      notes: clearingTransfer.notes.trim() || undefined,
    }), { successMessage: "公司转入私人户口的款项已记入 Owner Clearing（待核销款）" });
    clearingTransfer.amount = 0;
    clearingTransfer.reference = "";
    clearingTransfer.notes = "";
    await loadAccountingAccounts();
  } finally {
    busy.value = false;
  }
}

async function saveTopup() {
  if (topup.fundedBy === "company" && !topup.bankAccountId) {
    toast.error("公司付款必须选择实际扣款的银行账户");
    return;
  }
  busy.value = true;
  try {
    await runTelefunc(
      () =>
        onRecordSupplierTopup({
          entryDate: topup.date,
          amountMyr: topup.amount,
          invoiceRef: topup.invoice,
          supplierKey: topup.supplier,
          processingFeeMyr: Number(topup.fee) || 0,
          paymentChannel: topup.channel || undefined,
          fundedBy: topup.fundedBy,
          bankAccountId: topup.fundedBy === "company" ? topup.bankAccountId : undefined,
        }),
      { successMessage:
        topup.fundedBy === "owner"
          ? "个人垫付充值已记账（预付款 + Owner Advance）"
          : topup.fundedBy === "owner-capital"
            ? "老板资本投入充值已记账（预付款 + Owner Capital，不形成公司欠款）"
            : topup.fundedBy === "owner-clearing"
              ? "已记录正常 Prepayment，并核销 Owner Clearing（没有新增 Owner Advance）"
              : "公司充值已记入供应商预付款",
      },
    );
    await loadAccountingAccounts();
  } finally {
    busy.value = false;
  }
}

async function refreshMoogoldReconciliation() {
  const accountId = moogoldSelectedAccountId.value;
  if (!accountId) {
    toast.error("请先选择 MooGold 供应商账户");
    return;
  }
  if (moogoldAccounts.value.length !== 1) {
    toast.error("内部钱包账本目前按供应商汇总，配置多个 MooGold API 账户时不能逐账户核对");
    return;
  }
  refreshingMoogold.value = true;
  try {
    const result = await runTelefunc(() => onTestSupplierAccount({ id: accountId }));
    const balance = (result as { balance?: { amountMinor?: string | number; currency?: string } })?.balance;
    if (!balance || balance.currency !== "MYR" || !Number.isFinite(Number(balance.amountMinor))) {
      throw new Error("MooGold API 未返回有效的 MYR 余额");
    }
    const syncedAt = new Date().toISOString();
    moogoldAccounts.value = moogoldAccounts.value.map((account) => account.id === accountId
      ? { ...account, currency: "MYR", currencyDecimals: 2, balanceMinor: String(balance.amountMinor), balanceSyncedAt: syncedAt }
      : account);
    const yearMonth = localDateToday().slice(0, 7);
    const statement = await runTelefunc(() => onGetSupplierWalletStatement({
      yearMonth,
      supplierKey: "moogold",
    }));
    const closing = Number((statement as { closingBalanceMyr?: number })?.closingBalanceMyr);
    if (!Number.isFinite(closing)) throw new Error("内部 Supplier Prepaid 月结余额无效");
    moogoldInternalBalanceMyr.value = closing;
    moogoldInternalYearMonth.value = yearMonth;
    toast.success("MooGold API MYR 余额与内部预付款账面已刷新");
  } catch (error) {
    const message = error instanceof Error ? error.message : "刷新 MooGold 余额失败";
    toast.error(message);
  } finally {
    refreshingMoogold.value = false;
  }
}

async function saveFee() {
  busy.value = true;
  try {
    await runTelefunc(
      () =>
        onRecordSupplierPlatformFee({
          entryDate: fee.date,
          amountMyr: fee.amount,
          supplierKey: fee.supplier,
          description: fee.note,
        }),
      { successMessage: "平台费已记入 GL (Expense)" },
    );
  } finally {
    busy.value = false;
  }
}

async function loadStmt() {
  busy.value = true;
  try {
    const res = await runTelefunc(() =>
      onGetSupplierWalletStatement({
        yearMonth: stmt.ym,
        supplierKey: stmt.supplier,
        openingBalanceMyr: Number.isFinite(stmt.opening) ? stmt.opening : undefined,
      }),
    );
    stmtText.value = (res as { text?: string })?.text || JSON.stringify(res, null, 2);
  } catch {
    /* runTelefunc toasts */
  } finally {
    busy.value = false;
  }
}

async function exportCsv() {
  busy.value = true;
  try {
    const res = (await runTelefunc(() => onExportSupplierCogsCsv({ yearMonth: stmt.ym }))) as {
      csv?: string;
      yearMonth?: string;
    };
    const blob = new Blob([res.csv || ""], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `supplier-cogs-${res.yearMonth || stmt.ym}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast.success("CSV 已下载");
  } finally {
    busy.value = false;
  }
}
</script>
