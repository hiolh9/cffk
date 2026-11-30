<template>
  <section class="flex w-full flex-col gap-6">
    <AdminPageHeader />

    <div class="rounded-xl border bg-card p-4">
      <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 class="text-sm font-semibold">收据／发票商家资料</h2>
          <p class="text-xs text-muted-foreground">请填入真实 SSM、TIN、商业地址及 SST 注册资料；系统不会替你编造编号。</p>
        </div>
        <Button size="sm" :disabled="savingProfile || profileLoading" @click="saveBusinessProfile">{{ savingProfile ? "保存中..." : "保存商家资料" }}</Button>
      </div>
      <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div class="grid gap-1"><Label>商家名称</Label><Input v-model="businessProfile.businessName" placeholder="SSM 注册商号" /></div>
        <div class="grid gap-1"><Label>SSM 注册编号</Label><Input v-model="businessProfile.registrationNumber" placeholder="Enterprise 注册编号" /></div>
        <div class="grid gap-1"><Label>TIN</Label><Input v-model="businessProfile.tin" placeholder="税务编号" /></div>
        <div class="grid gap-1"><Label>SST 注册编号（如适用）</Label><Input v-model="businessProfile.sstRegistrationNumber" placeholder="未注册可留空" /></div>
        <div class="grid gap-1 sm:col-span-2"><Label>商业地址</Label><Input v-model="businessProfile.businessAddress" placeholder="完整商业地址" /></div>
        <div class="grid gap-1"><Label>商业邮箱</Label><Input v-model="businessProfile.businessEmail" type="email" /></div>
        <div class="grid gap-1"><Label>商业电话</Label><Input v-model="businessProfile.businessPhone" /></div>
        <div class="grid gap-1 sm:col-span-2"><Label>网站</Label><Input v-model="businessProfile.website" placeholder="https://..." /></div>
      </div>
      <div class="mt-4 flex flex-wrap items-end gap-2 border-t pt-3">
        <div class="grid gap-1"><Label>审计档案月份（马来西亚时间）</Label><Input v-model="documentMonth" type="month" class="h-9 w-44" /></div>
        <Button variant="outline" :disabled="exportingDocuments" @click="exportDocumentPack">{{ exportingDocuments ? "生成中..." : "生成月度档案（JSON／CSV）" }}</Button>
        <span class="text-xs text-muted-foreground">另有可打印的 A4 合并文件，可在打印窗口选择「另存为 PDF」。</span>
      </div>
      <p class="mt-2 text-xs text-muted-foreground">普通 PDF Invoice／Receipt 不是 MyInvois 已验证的 e-Invoice；此处保存的是交易凭证及审计资料快照。</p>
    </div>
    <div class="flex flex-wrap items-end gap-3">
      <div class="grid gap-1">
        <Label>开始日期</Label>
        <Input v-model="startDate" type="date" class="h-9 w-40" />
      </div>
      <div class="grid gap-1">
        <Label>结束日期</Label>
        <Input v-model="endDate" type="date" class="h-9 w-40" />
      </div>
      <div class="grid gap-1">
        <Label>搜索</Label>
        <Input v-model="query" class="h-9 w-56" placeholder="订单号 / 发票号 / 邮箱" @keyup.enter="load" />
      </div>
      <Button variant="outline" :disabled="loading" @click="load">查询</Button>
      <Button variant="outline" :disabled="exporting" @click="exportCsv">{{ exporting ? "导出中..." : "导出 CSV" }}</Button>
      <Button @click="openManualOrder">手动开单（银行转账）</Button>
    </div>

    <div class="grid gap-2 rounded-lg border bg-muted/30 p-4 text-sm text-muted-foreground">
      <p>收入按 <strong class="text-foreground">Gross（全额）</strong> 记账；手续费单独记费用。银行直转订单 Fee 强制为 0。</p>
      <p>预存款扣款记入 COGS（来自供应商采购成本）。订单不删除，仅变更状态；关键操作写入审计日志。</p>
      <p>Root / 管理员下单与前台订单同一履约链路：供应商商品会调用上游 API 发货。</p>
    </div>

    <AdminDataTable :columns="columns" :rows="rows" row-key="orderId" empty-text="暂无账本记录。">
      <template #cell-grossAmountCents="{ row }">{{ money(row.grossAmountCents) }}</template>
      <template #cell-feeAmountCents="{ row }">{{ money(row.feeAmountCents) }}</template>
      <template #cell-netReceivedCents="{ row }">{{ money(row.netReceivedCents) }}</template>
      <template #cell-cogsCostCents="{ row }">{{ money(row.cogsCostCents) }}</template>
      <template #pagination>
        <Pagination :total="total" :page="page" :page-size="pageSize" :page-size-options="[20, 50, 100]" @update:page="changePage" @update:page-size="changePageSize" />
      </template>
    </AdminDataTable>

    <Dialog v-model:open="manualOpen">
      <DialogContent class="max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain">
        <DialogHeader>
          <DialogTitle>手动开单（银行直转）</DialogTitle>
          <DialogDescription>可以先建立待收款订单，也可以登记已到账的银行转账。人工 Portal 模式不会调用供应商 API。</DialogDescription>
        </DialogHeader>
        <div class="grid gap-3">
          <div class="grid gap-1">
            <Label>履约方式</Label>
            <select v-model="manual.fulfillmentMode" class="h-9 rounded-md border bg-background px-2 text-sm">
              <option value="AUTOMATIC">自动履约（供应商 API／自动卡密）</option>
              <option value="MANUAL">人工履约（登录 Reseller Portal）</option>
            </select>
            <p v-if="manual.fulfillmentMode === 'MANUAL'" class="text-xs text-muted-foreground">保存为 LOCAL + MANUAL；不会触发供应商 API，需到订单后台手动确认完成。</p>
          </div>
          <div class="grid gap-1">
            <Label>收款状态</Label>
            <select v-model="manual.paymentStatus" class="h-9 rounded-md border bg-background px-2 text-sm">
              <option value="PAID">已经收到款项</option>
              <option value="UNPAID">尚未收到款项（先建立订单）</option>
            </select>
          </div>
          <div class="grid gap-2">
            <Label>查找商品 / SKU / SKU ID</Label>
            <div class="flex gap-2">
              <Input v-model="manualSkuSearch" placeholder="输入商品名、规格名或 SKU ID" @keyup.enter="searchManualSkus" />
              <Button type="button" variant="outline" :disabled="loadingManualSkuOptions" @click="searchManualSkus">
                {{ loadingManualSkuOptions ? "搜索中..." : "搜索" }}
              </Button>
            </div>
            <div class="max-h-40 overflow-y-auto overscroll-contain rounded-md border">
              <button
                v-for="sku in manualSkuOptions"
                :key="sku.id"
                type="button"
                class="flex w-full flex-col gap-1 border-b px-3 py-2 text-left text-sm last:border-0 hover:bg-muted/50"
                :class="{ 'bg-primary/5': manual.productSkuId === sku.id }"
                @click="selectManualSku(sku)"
              >
                <span class="font-medium">{{ sku.productName }} · {{ sku.skuName }}</span>
                <span class="text-xs text-muted-foreground">SKU #{{ sku.id }} · {{ sku.fulfillmentSource }} · RM {{ (sku.price / 100).toFixed(2) }} · 数量 {{ sku.minBuy }}–{{ sku.maxBuy }}</span>
              </button>
              <p v-if="manualSkuSearchError" class="px-3 py-4 text-center text-sm text-destructive">{{ manualSkuSearchError }}</p>
              <p v-else-if="!manualSkuOptions.length && manualSkuSearchDone && !loadingManualSkuOptions" class="px-3 py-4 text-center text-sm text-muted-foreground">没有找到可开单的启用 SKU。</p>
              <p v-else-if="!manualSkuOptions.length && loadingManualSkuOptions" class="px-3 py-4 text-center text-sm text-muted-foreground">正在读取 SKU…</p>
            </div>
            <p v-if="manualSkuLabel" class="text-xs text-muted-foreground">已选择：{{ manualSkuLabel }}</p>
          </div>
          <BuyerFormFields
            v-if="manualBuyerFields.length"
            v-model:model-value="manual.validateFields"
            :fields="manualBuyerFields"
          />
          <div v-if="manualFieldsError" class="text-sm text-destructive">{{ manualFieldsError }}</div>
          <div class="grid gap-1">
            <Label>数量</Label>
            <Input v-model.number="manual.quantity" type="number" :min="manualSkuMinBuy" :max="manualSkuMaxBuy" />
          </div>
          <div class="grid gap-1">
            <Label>客户邮箱</Label>
            <Input v-model="manual.customerEmail" type="email" />
          </div>
          <div v-if="manual.paymentStatus === 'PAID'" class="grid gap-1">
            <Label>实际收款银行账户</Label>
            <select v-model="manual.bankAccountId" required class="h-9 rounded-md border bg-background px-2 text-sm">
              <option value="" disabled>选择客户实际转入的银行</option>
              <option v-for="bank in bankAccounts" :key="bank.accountId" :value="bank.accountId">{{ bank.accountName }}</option>
            </select>
            <p class="text-xs text-muted-foreground">只有实际收到款项时才增加银行余额；顾客未付款时不选银行。</p>
          </div>
          <div v-if="manual.paymentStatus === 'PAID'" class="grid gap-1">
            <Label>银行转账 Reference（必填）</Label>
            <Input v-model="manual.paymentReference" placeholder="银行交易编号／TNG reference" maxlength="160" />
          </div>
          <div class="grid gap-1">
            <Label>金额（元，可选）</Label>
            <Input v-model.number="manual.grossAmount" type="number" step="0.01" min="0" placeholder="留空用商品价" />
          </div>
                    <div class="grid gap-1">
            <Label>币种</Label>
            <select v-model="manual.currency" class="h-9 rounded-md border bg-background px-2">
              <option value="MYR">MYR（马币）</option>
              <option value="SGD">SGD</option>
              <option value="USD">USD</option>
              <option value="AUD">AUD</option>
              <option value="JPY">JPY</option>
            </select>
          </div>
          <div class="grid gap-1">
            <Label>备注</Label>
            <Input v-model="manual.note" />
          </div>
        </div>
        <DialogFooter class="sticky bottom-0 z-10 border-t bg-background pt-3">
          <Button variant="outline" @click="manualOpen = false">取消</Button>
          <Button :disabled="saving || !manual.productSkuId || (manual.paymentStatus === &quot;PAID&quot; &amp;&amp; (!manual.bankAccountId || !manual.paymentReference.trim())) || loadingManualFields" @click="createManual">{{ saving ? "保存中..." : manual.paymentStatus === "UNPAID" ? "建立待收款订单" : manual.fulfillmentMode === "MANUAL" ? "确认收款并建立人工订单" : "确认收款并处理履约" }}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </section>
</template>

<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import BuyerFormFields from "@/components/storefront/BuyerFormFields.vue";
import type { BuyerFormField } from "@/lib/buyer-form";
import AdminDataTable, { type AdminTableColumn } from "@/components/admin/AdminDataTable.vue";
import AdminPageHeader from "@/components/admin/AdminPageHeader.vue";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import Pagination from "@/components/ui/pagination/Pagination.vue";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { runTelefunc } from "@/lib/telefunc-client";
import { onListAcctAccounts } from "@/server/accounting/settlement.admin.telefunc";
import { onCreateManualBankOrder, onExportAccountingCsv, onListAccountingLedger, onGetManualBankOrderBuyerFields, onSearchManualBankOrderSkus, onGetAcctBusinessProfile, onUpdateAcctBusinessProfile, onExportAccountingDocumentPack } from "@/server/accounting/admin.telefunc";

type Row = Awaited<ReturnType<typeof onListAccountingLedger>>["rows"][number];
type ManualSkuOption = Awaited<ReturnType<typeof onSearchManualBankOrderSkus>>["items"][number];

const columns: AdminTableColumn<Row>[] = [
  { key: "orderNo", label: "Order_ID" },
  { key: "invoiceNo", label: "Invoice" },
  { key: "date", label: "Date" },
  { key: "customerEmail", label: "Email" },
  { key: "paymentMethod", label: "Method" },
  { key: "grossAmountCents", label: "Gross" },
  { key: "feeAmountCents", label: "Fee" },
  { key: "netReceivedCents", label: "Net" },
  { key: "cogsCostCents", label: "COGS" },
  { key: "status", label: "Status" },
];

const rows = ref<Row[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = ref(50);
const loading = ref(false);
const exporting = ref(false);
const startDate = ref("");
const endDate = ref("");
const query = ref("");
const manualOpen = ref(false);
const saving = ref(false);
const manual = reactive({
  productSkuId: 0,
  quantity: 1,
  customerEmail: "",
  grossAmount: undefined as number | undefined,
  currency: "MYR",
  note: "",
  bankAccountId: "",
  paymentReference: "",
  paymentStatus: "PAID" as "PAID" | "UNPAID",
  fulfillmentMode: "AUTOMATIC" as "AUTOMATIC" | "MANUAL",
  validateFields: {} as Record<string, string>,
});
const manualBuyerFields = ref<BuyerFormField[]>([]);
const bankAccounts = ref<Array<{ accountId: string; accountName: string }>>([]);
const manualSkuLabel = ref("");
const manualSkuSearch = ref("");
const manualSkuOptions = ref<ManualSkuOption[]>([]);
const manualSkuSearchDone = ref(false);
const manualSkuSearchError = ref("");
const loadingManualSkuOptions = ref(false);
const manualFieldsError = ref("");
const loadingManualFields = ref(false);
const manualSkuMinBuy = ref(1);
const manualSkuMaxBuy = ref(100);
const businessProfile = reactive({
  businessName: "",
  registrationNumber: "",
  tin: "",
  sstRegistrationNumber: "",
  businessAddress: "",
  businessEmail: "",
  businessPhone: "",
  website: "",
});
const profileLoading = ref(false);
const savingProfile = ref(false);
const exportingDocuments = ref(false);
const documentMonth = ref(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kuala_Lumpur" }).slice(0, 7));

async function openManualOrder() {
  manualOpen.value = true;
  try {
    const result = await runTelefunc(() => onListAcctAccounts());
    bankAccounts.value = result.items.filter((account: { accountType: string; isActive: boolean }) => account.accountType === "BANK" && account.isActive).map((account: { accountId: string; accountName: string }) => ({ accountId: account.accountId, accountName: account.accountName }));
  } catch {
    bankAccounts.value = [];
  }
  manual.bankAccountId = bankAccounts.value[0]?.accountId ?? "";
  manual.paymentReference = "";
  manual.paymentStatus = "PAID";
  manual.fulfillmentMode = "AUTOMATIC";
  manualSkuSearch.value = "";
  manualSkuOptions.value = [];
  manualSkuSearchDone.value = false;
  manualSkuSearchError.value = "";
  manual.productSkuId = 0;
  manual.quantity = 1;
  manualSkuMinBuy.value = 1;
  manualSkuMaxBuy.value = 100;
  manualSkuLabel.value = "";
  manualBuyerFields.value = [];
  manual.validateFields = {};
  manualFieldsError.value = "";
  void searchManualSkus();
}

async function searchManualSkus() {
  loadingManualSkuOptions.value = true;
  try {
    const result = await runTelefunc(
      () => onSearchManualBankOrderSkus({ query: manualSkuSearch.value.trim() || undefined, limit: 60 }),
      { errorMessage: "读取 SKU 列表失败" },
    );
    manualSkuOptions.value = result.items;
    manualSkuSearchDone.value = true;
    manualSkuSearchError.value = "";
  } catch {
    manualSkuOptions.value = [];
    manualSkuSearchDone.value = true;
    manualSkuSearchError.value = "搜索 SKU 失败，请重试。";
  } finally {
    loadingManualSkuOptions.value = false;
  }
}

function selectManualSku(sku: ManualSkuOption) {
  manual.productSkuId = sku.id;
  manual.quantity = sku.minBuy;
  manualSkuMinBuy.value = sku.minBuy;
  manualSkuMaxBuy.value = sku.maxBuy;
  manualSkuLabel.value = `${sku.productName} · ${sku.skuName} · #${sku.id} · ${sku.fulfillmentSource}`;
  manual.validateFields = {};
  manualBuyerFields.value = [];
  manualFieldsError.value = "";
  void loadManualBuyerFields();
}

async function loadManualBuyerFields() {
  if (!manual.productSkuId || !Number.isInteger(manual.productSkuId)) {
    manualBuyerFields.value = [];
    manualSkuLabel.value = "";
    manual.productSkuId = 0;
    manual.quantity = 1;
    manualSkuMinBuy.value = 1;
    manualSkuMaxBuy.value = 100;
    manual.validateFields = {};
    manualBuyerFields.value = [];
    return;
  }
  loadingManualFields.value = true;
  manualFieldsError.value = "";
  try {
    const result = await runTelefunc(
      () => onGetManualBankOrderBuyerFields({ productSkuId: manual.productSkuId }),
      { errorMessage: "读取商品 Field 失败" },
    );
    manualBuyerFields.value = result.fields;
    manualSkuLabel.value = result.productName + " · " + result.skuName + " · #" + manual.productSkuId + " · " + result.fulfillmentSource;
    manual.validateFields = {};
  } catch {
    manualBuyerFields.value = [];
    manualSkuLabel.value = "";
    manualFieldsError.value = "无法读取该 SKU 的商品 Field，请检查 SKU ID。";
  } finally {
    loadingManualFields.value = false;
  }
}

function money(cents: number) {
  return (cents / 100).toFixed(2);
}

async function load() {
  loading.value = true;
  try {
    const data = await runTelefunc(
      () =>
        onListAccountingLedger({
          startDate: startDate.value ? `${startDate.value}T00:00:00.000Z` : undefined,
          endDate: endDate.value ? `${endDate.value}T23:59:59.999Z` : undefined,
          query: query.value || undefined,
          page: page.value,
          pageSize: pageSize.value,
        }),
      { errorMessage: "读取账本失败" },
    );
    rows.value = data.rows;
    total.value = data.total;
  } finally {
    loading.value = false;
  }
}

function changePage(p: number) {
  page.value = p;
  void load();
}
function changePageSize(s: number) {
  pageSize.value = s;
  page.value = 1;
  void load();
}

async function exportCsv() {
  exporting.value = true;
  try {
    const data = await runTelefunc(
      () =>
        onExportAccountingCsv({
          startDate: startDate.value ? `${startDate.value}T00:00:00.000Z` : undefined,
          endDate: endDate.value ? `${endDate.value}T23:59:59.999Z` : undefined,
          query: query.value || undefined,
        }),
      { successMessage: "CSV 已生成" },
    );
    const blob = new Blob([data.csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `ledger-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  } finally {
    exporting.value = false;
  }
}

async function createManual() {
  saving.value = true;
  try {
    await runTelefunc(
      () => onCreateManualBankOrder({
        productSkuId: manual.productSkuId,
        quantity: manual.quantity,
        contactEmail: manual.customerEmail,
        amountCents: manual.grossAmount != null && manual.grossAmount !== ""
          ? Math.round(Number(manual.grossAmount) * 100)
          : undefined,
        buyerNote: manual.note || undefined,
        currency: manual.currency || "MYR",
        validateFields: manual.validateFields,
        paymentStatus: manual.paymentStatus,
        fulfillmentMode: manual.fulfillmentMode,
        bankAccountId: manual.paymentStatus === "PAID" ? manual.bankAccountId : undefined,
        paymentReference: manual.paymentStatus === "PAID" ? manual.paymentReference : undefined,
      }),
      {
        successMessage: manual.paymentStatus === "UNPAID"
          ? "待收款订单已建立；尚未入账，也未生成收据。"
          : manual.fulfillmentMode === "MANUAL"
            ? "收款已入账，Invoice 和 Receipt 已生成；订单等待人工履约。"
            : "收款已入账并开始自动履约。",
      },
    );
    manualOpen.value = false;
    await load();
  } finally {
    saving.value = false;
  }
}
async function loadBusinessProfile() {
  profileLoading.value = true;
  try {
    const result = await runTelefunc(() => onGetAcctBusinessProfile());
    if (result.profile) Object.assign(businessProfile, result.profile);
  } finally {
    profileLoading.value = false;
  }
}

async function saveBusinessProfile() {
  savingProfile.value = true;
  try {
    await runTelefunc(() => onUpdateAcctBusinessProfile({ ...businessProfile }), { successMessage: "商家凭证资料已保存。" });
  } finally {
    savingProfile.value = false;
  }
}

function downloadText(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

async function exportDocumentPack() {
  if (!/^\\d{4}-(0[1-9]|1[0-2])$/.test(documentMonth.value)) {
    window.alert("请选择有效月份。");
    return;
  }
  exportingDocuments.value = true;
  try {
    const pack = await runTelefunc(() => onExportAccountingDocumentPack({ yearMonth: documentMonth.value }));
    downloadText(`sparkpay-${documentMonth.value}-documents.json`, pack.json, "application/json;charset=utf-8");
    downloadText(`sparkpay-${documentMonth.value}-documents.csv`, pack.csv, "text/csv;charset=utf-8");
    const blob = new Blob([pack.printHtml], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const popup = window.open(url, "_blank");
    if (!popup) window.alert("浏览器阻止了打印窗口，请允许弹出窗口。");
    else window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    window.alert(pack.archivedToR2 ? "月度文件已生成并存入 R2。" : "月度文件已生成；请保存本地副本（当前未配置 R2）。");
  } finally {
    exportingDocuments.value = false;
  }
}

onMounted(() => {
  void load();
  void loadBusinessProfile();
});
</script>
