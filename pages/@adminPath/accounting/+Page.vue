<template>
  <section class="flex w-full flex-col gap-6">
    <AdminPageHeader />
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

    <div class="flex flex-wrap items-end gap-3 rounded-lg border bg-card p-3">
      <div class="grid gap-1">
        <Label>月度归档</Label>
        <Input v-model="exportYearMonth" type="month" class="h-9 w-44" />
      </div>
      <Button variant="outline" :disabled="monthlyDownloading" @click="downloadMonthlyArchive">
        {{ monthlyDownloading ? "正在打包..." : "下载所选月份会计归档 ZIP" }}
      </Button>
      <p class="text-xs text-muted-foreground">包含所选月份的 Invoice / Receipt JSON、CSV 及其他会计报表；解压后可运行 scripts/generate_invoice_receipt_pdfs.py 在本地批量生成 PDF。</p>
    </div>

    <div class="rounded-lg border bg-card p-4">
      <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 class="text-sm font-semibold">Invoice / Receipt 商家抬头资料</h2>
          <p class="mt-1 text-xs text-muted-foreground">已从旧发票模板带入现有 SSM 资料；请补齐 TIN、地址、联系方式及 SST 注册资料。</p>
        </div>
        <Button size="sm" variant="outline" :disabled="profileSaving || profileLoading" @click="saveReceiptProfile">
          {{ profileSaving ? "保存中..." : "保存商家资料" }}
        </Button>
      </div>
      <div class="grid gap-3 sm:grid-cols-2">
        <div class="grid gap-1"><Label>商家名称</Label><Input v-model="receiptProfile.businessName" /></div>
        <div class="grid gap-1"><Label>SSM 注册号码</Label><Input v-model="receiptProfile.registrationNo" /></div>
        <div class="grid gap-1"><Label>TIN</Label><Input v-model="receiptProfile.tin" /></div>
        <div class="grid gap-1"><Label>SST 注册号码（如适用）</Label><Input v-model="receiptProfile.sstRegistrationNo" /></div>
        <div class="grid gap-1"><Label>商业电邮</Label><Input v-model="receiptProfile.businessEmail" type="email" /></div>
        <div class="grid gap-1"><Label>联系电话</Label><Input v-model="receiptProfile.businessPhone" /></div>
        <div class="grid gap-1 sm:col-span-2"><Label>商业地址</Label><Input v-model="receiptProfile.businessAddress" /></div>
      </div>
      <p v-if="profileLoading" class="mt-2 text-xs text-muted-foreground">正在读取商家资料...</p>
    </div>

    <div class="rounded-lg border bg-card p-4">
      <div class="mb-3">
        <h2 class="text-sm font-semibold">最近收据 · 银行转账参考编号</h2>
        <p class="mt-1 text-xs text-muted-foreground">为已开出的收据补充银行流水参考编号。该字段会随月度 JSON / CSV 归档导出，不会改写原始收据快照。</p>
      </div>
      <div v-if="!receiptRows.length" class="text-sm text-muted-foreground">暂时没有已开出的收据。</div>
      <div v-else class="grid gap-3">
        <div v-for="receipt in receiptRows" :key="receipt.receiptId" class="grid gap-2 rounded-md border p-3 sm:grid-cols-[1fr_1.3fr_auto] sm:items-center">
          <div class="min-w-0">
            <p class="text-sm font-medium">{{ receipt.receiptNo }} · {{ receipt.currency }} {{ (receipt.amountMinor / 100).toFixed(2) }}</p>
            <p class="text-xs text-muted-foreground">订单 #{{ receipt.orderId }} · {{ new Date(receipt.issuedAt).toLocaleDateString("en-MY") }} · {{ receipt.paymentMethod }}</p>
          </div>
          <Input v-model="receiptReferenceDrafts[receipt.receiptId]" placeholder="银行转账参考编号（可选）" />
          <Button size="sm" variant="outline" :disabled="receiptReferenceSaving === receipt.receiptId || !(receiptReferenceDrafts[receipt.receiptId] || '').trim()" @click="saveReceiptReference(receipt.receiptId)">
            {{ receiptReferenceSaving === receipt.receiptId ? "保存中..." : "保存参考编号" }}
          </Button>
        </div>
      </div>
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
          <DialogDescription>手续费强制为 0。订单会立即记为已收款；可以选择自动 API 发货或由你去供应商后台手动充值。</DialogDescription>
        </DialogHeader>
        <div class="grid gap-3">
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
            <Input
              v-model.number="manual.quantity"
              type="number"
              :min="manual.fulfillmentMode === 'MANUAL' ? 1 : manualSkuMinBuy"
              :max="manual.fulfillmentMode === 'MANUAL' ? 1000 : manualSkuMaxBuy"
            />
            <p class="text-xs text-muted-foreground">
              {{ manual.fulfillmentMode === "MANUAL" ? "人工履约允许后台填写数量，不受 SKU maxBuy 限制；单次最多 1000。" : "自动履约仍严格遵守 SKU 的 minBuy / maxBuy。" }}
            </p>
          </div>
          <div class="grid gap-1">
            <Label>客户邮箱</Label>
            <Input v-model="manual.customerEmail" type="email" />
          </div>
          <div class="grid gap-1">
            <Label>实际收款银行账户</Label>
            <select v-model="manual.bankAccountId" required class="h-9 rounded-md border bg-background px-2 text-sm">
              <option value="" disabled>选择客户实际转入的银行</option>
              <option v-for="bank in bankAccounts" :key="bank.accountId" :value="bank.accountId">{{ bank.accountName }}</option>
            </select>
            <p class="text-xs text-muted-foreground">选择银行结单中实际收到客户款项的账户；系统会直接借记该银行，不会放进网关待结算余额。</p>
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
            <Label>履约方式</Label>
            <select v-model="manual.fulfillmentMode" class="h-9 rounded-md border bg-background px-2 text-sm">
              <option value="AUTO">自动履约（调用已配置的 API）</option>
              <option value="MANUAL">人工履约（我会在供应商 / 分销商后台充值）</option>
            </select>
            <p class="text-xs text-muted-foreground">{{ manual.fulfillmentMode === "MANUAL" ? "不会创建供应商 API 订单，也不会自动重试；之后可在订单列表记录人工发货及上游参考编号。" : "按商品当前配置调用本地自动发货或供应商 API。" }}</p>
          </div>
          <div class="grid gap-1">
            <Label>备注</Label>
            <Input v-model="manual.note" />
          </div>
        </div>
        <DialogFooter class="sticky bottom-0 z-10 border-t bg-background pt-3">
          <Button variant="outline" @click="manualOpen = false">取消</Button>
          <Button  :disabled="saving || !manual.productSkuId || !manual.bankAccountId || loadingManualFields" @click="createManual">{{ saving ? "开单中..." : manual.fulfillmentMode === "MANUAL" ? "确认开单（稍后人工充值）" : "确认开单并自动履约" }}</Button>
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
import { createStoredZip } from "@/lib/zip-store";
import { onListAcctAccounts } from "@/server/accounting/settlement.admin.telefunc";
import { onCreateManualBankOrder, onExportAccountingCsv, onExportMonthlyAccountingPack, onListAccountingLedger, onGetManualBankOrderBuyerFields, onSearchManualBankOrderSkus } from "@/server/accounting/admin.telefunc";
import { onGetReceiptProfile, onListReceiptRecords, onSaveReceiptProfile, onUpdateReceiptBankReference } from "@/server/accounting/receipt.admin.telefunc";

type Row = Awaited<ReturnType<typeof onListAccountingLedger>>["rows"][number];
type ManualSkuOption = Awaited<ReturnType<typeof onSearchManualBankOrderSkus>>["items"][number];
type ReceiptRow = Awaited<ReturnType<typeof onListReceiptRecords>>["items"][number];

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
const monthlyDownloading = ref(false);
const profileLoading = ref(false);
const profileSaving = ref(false);
const receiptRows = ref<ReceiptRow[]>([]);
const receiptReferenceDrafts = reactive<Record<string, string>>({});
const receiptReferenceSaving = ref<string | null>(null);
function localYearMonth(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}
const exportYearMonth = ref(localYearMonth());
const receiptProfile = reactive({
  businessName: "Sparkpay Digital Services",
  registrationNo: "202603310655 (PG0596685-T)",
  tin: "",
  businessAddress: "",
  businessEmail: "",
  businessPhone: "",
  sstRegistrationNo: "",
});
const manualOpen = ref(false);
const saving = ref(false);
const manual = reactive({
  productSkuId: 0,
  quantity: 1,
  customerEmail: "",
  grossAmount: undefined as number | undefined,
  currency: "MYR",
  fulfillmentMode: "AUTO" as "AUTO" | "MANUAL",
  note: "",
  bankAccountId: "",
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

async function openManualOrder() {
  manualOpen.value = true;
  try {
    const result = await runTelefunc(() => onListAcctAccounts());
    bankAccounts.value = result.items.filter((account: { accountType: string; isActive: boolean }) => account.accountType === "BANK" && account.isActive).map((account: { accountId: string; accountName: string }) => ({ accountId: account.accountId, accountName: account.accountName }));
  } catch {
    bankAccounts.value = [];
  }
  manual.bankAccountId = bankAccounts.value[0]?.accountId ?? "";
  manualSkuSearch.value = "";
  manualSkuOptions.value = [];
  manualSkuSearchDone.value = false;
  manualSkuSearchError.value = "";
  manual.productSkuId = 0;
  manual.quantity = 1;
  manual.fulfillmentMode = "AUTO";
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
      () =>
                onCreateManualBankOrder({
          productSkuId: manual.productSkuId,
          quantity: manual.quantity,
          contactEmail: manual.customerEmail,
          amountCents:
            manual.grossAmount != null && manual.grossAmount !== ""
              ? Math.round(Number(manual.grossAmount) * 100)
              : undefined,
          buyerNote: manual.note || undefined,
          currency: manual.currency || "MYR",
          validateFields: manual.validateFields,
          bankAccountId: manual.bankAccountId,
          fulfillmentMode: manual.fulfillmentMode,
        }),
      { successMessage: manual.fulfillmentMode === "MANUAL" ? "订单已开立并标记为人工履约" : "手动开单成功，已触发自动履约" },
    );
    manualOpen.value = false;
    await load();
  } finally {
    saving.value = false;
  }
}

async function downloadMonthlyArchive() {
  monthlyDownloading.value = true;
  try {
    const pack = await runTelefunc(
      () => onExportMonthlyAccountingPack({ yearMonth: exportYearMonth.value }),
      { errorMessage: "生成月度归档包失败" },
    );
    const blob = createStoredZip(pack.files.map((file: { filename: string; content: string }) => ({
      filename: file.filename,
      content: file.content,
    })));
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `Sparkpay-${pack.yearMonth}-accounting-pack.zip`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  } finally {
    monthlyDownloading.value = false;
  }
}

async function loadReceiptProfile() {
  profileLoading.value = true;
  try {
    const result = await runTelefunc(() => onGetReceiptProfile(), { errorMessage: "读取商家资料失败" });
    if (result.profile) {
      receiptProfile.businessName = result.profile.businessName || "";
      receiptProfile.registrationNo = result.profile.registrationNo || "";
      receiptProfile.tin = result.profile.tin || "";
      receiptProfile.businessAddress = result.profile.businessAddress || "";
      receiptProfile.businessEmail = result.profile.businessEmail || "";
      receiptProfile.businessPhone = result.profile.businessPhone || "";
      receiptProfile.sstRegistrationNo = result.profile.sstRegistrationNo || "";
    }
  } finally {
    profileLoading.value = false;
  }
}


async function loadReceiptRows() {
  const result = await runTelefunc(() => onListReceiptRecords(), { errorMessage: "读取收据列表失败" });
  receiptRows.value = result.items;
  for (const row of result.items) {
    receiptReferenceDrafts[row.receiptId] = row.bankTransferReference || "";
  }
}

async function saveReceiptReference(receiptId: string) {
  const reference = (receiptReferenceDrafts[receiptId] || "").trim();
  if (!reference) return;
  receiptReferenceSaving.value = receiptId;
  try {
    await runTelefunc(
      () => onUpdateReceiptBankReference({ receiptId, bankTransferReference: reference }),
      { successMessage: "银行转账参考编号已保存" },
    );
    await loadReceiptRows();
  } finally {
    receiptReferenceSaving.value = null;
  }
}

async function saveReceiptProfile() {
  profileSaving.value = true;
  try {
    await runTelefunc(() => onSaveReceiptProfile({ ...receiptProfile }), { successMessage: "商家抬头资料已保存" });
  } finally {
    profileSaving.value = false;
  }
}

onMounted(() => {
  void load();
  void loadReceiptProfile();
  void loadReceiptRows();
});
</script>
