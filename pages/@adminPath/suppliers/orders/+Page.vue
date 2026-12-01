<template>
  <section class="flex w-full flex-col gap-6">
    <AdminPageHeader />

    <p class="text-sm text-muted-foreground">改为人工履约前，请先核对上游状态：只有「待采购」且没有上游订单号的任务可安全切换；「下单中 / 处理中 / 待对账」或已有上游订单号时，不要重新启用自动履约，先到供应商后台确认订单结果。</p>

    <div class="flex flex-wrap items-center justify-between gap-2"><div class="flex gap-2"><Input v-model="query" class="w-72" placeholder="搜索本地订单号" @keyup.enter="searchOrders" /><Select v-model="state" @update:model-value="searchOrders"><SelectTrigger class="w-44"><SelectValue placeholder="全部状态" /></SelectTrigger><SelectContent><SelectItem value="ALL">全部状态</SelectItem><SelectItem v-for="value in states" :key="value" :value="value">{{ stateLabel(value) }}</SelectItem></SelectContent></Select><Button @click="searchOrders">查询</Button></div><Button variant="outline" @click="load">刷新</Button></div>
    <AdminDataTable :columns="columns" :rows="data.items" row-key="id" empty-text="暂无供应商采购订单。"><template #cell-provider="{ row }">{{ providerLabel(row.provider) }}</template><template #cell-state="{ row }"><Badge :variant="row.state === 'supplied' ? 'default' : row.state === 'failed' ? 'destructive' : 'secondary'">{{ stateLabel(row.state) }}</Badge></template><template #cell-upstreamOrderId="{ value }"><span class="break-all font-mono text-xs">{{ value || "—" }}</span></template><template #cell-providerRequestNo="{ value }"><span class="break-all font-mono text-xs">{{ value || "—" }}</span></template><template #cell-lastErrorCode="{ row }"><span class="font-mono text-xs">{{ row.lastErrorCode || "—" }}</span></template><template #cell-lastErrorMessage="{ row }"><span class="block max-w-64 truncate text-xs text-muted-foreground" :title="row.lastErrorMessage || undefined">{{ row.lastErrorMessage || "—" }}</span></template><template #actions="{ row }"><div class="flex justify-end gap-1"><Button v-if="(row.upstreamOrderId || (row.provider === 'moogold' && row.state === 'uncertain')) && !['supplied','refunded'].includes(row.state)" size="sm" variant="ghost" :disabled="busy === row.id" @click="reconcile(row)">{{ row.upstreamOrderId ? "对账" : "按 Partner Order ID 查询" }}</Button><Button v-if="!row.upstreamOrderId && !['supplied','refunded','uncertain'].includes(row.state)" size="sm" variant="ghost" :disabled="busy === row.id" @click="reselect(row)">重选账号</Button><Button v-if="!row.upstreamOrderId && !['supplied','refunded','uncertain'].includes(row.state)" size="sm" variant="ghost" :disabled="busy === row.id" @click="retry(row)">重试</Button><Button v-if="row.state === 'uncertain' && !row.upstreamOrderId" size="sm" variant="outline" :disabled="busy === row.id" @click="openManualResolve(row)">确认人工已发货</Button></div></template><template #pagination><Pagination :total="data.total" :page="data.page" :page-size="data.pageSize" :page-size-options="[10, 20, 50, 100]" @update:page="changePage" @update:page-size="changePageSize" /></template></AdminDataTable>
    <div v-if="manualResolveTask" class="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-4">
      <section class="w-full max-w-xl space-y-4 rounded-xl border bg-background p-5 shadow-xl">
        <div class="space-y-1">
          <h2 class="text-lg font-semibold">确认供应商人工履约</h2>
          <p class="text-sm text-muted-foreground">本地订单：{{ manualResolveTask.orderNo }} · {{ providerLabel(manualResolveTask.provider) }}</p>
          <p class="text-sm text-destructive">此操作会把任务结案为「已供货」，不调用供应商 API，也不会再次提交充值。只有已在供应商后台确认充值成功时才继续。</p>
        </div>
        <div class="grid gap-3 sm:grid-cols-2">
          <label class="grid gap-1 text-sm sm:col-span-2">供应商交易 / 订单参考编号
            <input v-model="manualResolve.supplierOrderReference" class="h-9 rounded-md border bg-background px-2" placeholder="填写供应商后台实际 Reference / Receipt ID" />
          </label>
          <label class="grid gap-1 text-sm">实际供应商扣款 MYR
            <input v-model.number="manualResolve.actualSupplierDebitMyr" type="number" min="0.01" step="0.01" class="h-9 rounded-md border bg-background px-2" placeholder="例如 8.28" />
          </label>
          <label class="grid gap-1 text-sm">实际充值日期
            <input v-model="manualResolve.supplierPurchaseDate" type="date" class="h-9 rounded-md border bg-background px-2" />
          </label>
          <label class="grid gap-1 text-sm sm:col-span-2">履约记录 / 客户可见内容
            <textarea v-model="manualResolve.deliveryContent" rows="3" class="rounded-md border bg-background px-2 py-2" placeholder="例如：已通过供应商后台人工充值完成。"></textarea>
          </label>
          <label class="grid gap-1 text-sm sm:col-span-2">内部备注 / 凭证线索（可选）
            <input v-model="manualResolve.note" class="h-9 rounded-md border bg-background px-2" placeholder="例如供应商后台截图文件名" />
          </label>
        </div>
        <label class="flex items-start gap-2 text-sm">
          <input v-model="manualResolve.confirmed" type="checkbox" class="mt-1" />
          <span>我已在供应商后台核实这笔充值成功，实际扣款也已确认；我明白此操作会关闭这笔 API 履约任务，不会再重试。</span>
        </label>
        <div class="flex justify-end gap-2">
          <Button variant="outline" :disabled="busy === manualResolveTask.id" @click="closeManualResolve">取消</Button>
          <Button :disabled="busy === manualResolveTask.id || !manualResolve.confirmed" @click="confirmManualResolve">确认人工履约并结案</Button>
        </div>
      </section>
    </div>
  </section>
</template>
<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import AdminDataTable, { type AdminTableColumn } from "@/components/admin/AdminDataTable.vue";
import Pagination from "@/components/ui/pagination/Pagination.vue";
import AdminPageHeader from "@/components/admin/AdminPageHeader.vue";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { runTelefunc } from "@/lib/telefunc-client";
import { onListSupplierOrders, onReconcileSupplierOrder, onReselectSupplierOrderAccount, onRetrySupplierOrder, onConfirmManualSupplierFulfilment } from "@/server/supplier/orders.admin.telefunc";
type Data = Awaited<ReturnType<typeof onListSupplierOrders>>; type Item = Data["items"][number];
const states = ["pending", "selecting", "submitting", "processing", "uncertain", "supplied", "failed", "refunded"] as const;
const columns: AdminTableColumn<Item>[] = [{ key: "orderNo", label: "本地订单" }, { key: "provider", label: "上游" }, { key: "upstreamSkuName", label: "上游 SKU" }, { key: "quantity", label: "数量" }, { key: "totalCostMinor", label: "总成本" }, { key: "state", label: "状态" }, { key: "upstreamOrderId", label: "上游订单号" }, { key: "providerRequestNo", label: "Partner Order ID" }, { key: "attemptCount", label: "尝试" }, { key: "lastErrorCode", label: "最近错误码" }, { key: "lastErrorMessage", label: "错误详情" }];
const data = reactive<Data>({ items: [], total: 0, page: 1, pageSize: 20 }); const query = ref(""); const state = ref("ALL"); const busy = ref<number | null>(null);
const manualResolveTask = ref<Item | null>(null);
function todayLocal() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}
const manualResolve = reactive({
  supplierOrderReference: "",
  actualSupplierDebitMyr: 0,
  supplierPurchaseDate: todayLocal(),
  deliveryContent: "已通过供应商后台人工充值完成。",
  note: "",
  confirmed: false,
});
onMounted(load);
async function load() { Object.assign(data, await runTelefunc(() => onListSupplierOrders({ query: query.value, state: state.value === "ALL" ? undefined : state.value as typeof states[number], page: data.page, pageSize: data.pageSize }), { errorMessage: "读取供应商订单失败，请稍后重试。" })); }
function searchOrders() { data.page = 1; void load(); } function changePage(page: number) { data.page = page; void load(); } function changePageSize(size: number) { data.pageSize = size; data.page = 1; void load(); }
async function action(id: number, fn: () => Promise<unknown>) { busy.value = id; try { await runTelefunc(fn, { successMessage: "供应商订单已处理。" }); await load(); } finally { busy.value = null; } }
function openManualResolve(row: Item) {
  manualResolveTask.value = row;
  manualResolve.supplierOrderReference = "";
  manualResolve.actualSupplierDebitMyr = 0;
  manualResolve.supplierPurchaseDate = todayLocal();
  manualResolve.deliveryContent = "已通过供应商后台人工充值完成。";
  manualResolve.note = "";
  manualResolve.confirmed = false;
}
function closeManualResolve() {
  if (manualResolveTask.value && busy.value === manualResolveTask.value.id) return;
  manualResolveTask.value = null;
}
async function confirmManualResolve() {
  const row = manualResolveTask.value;
  if (!row) return;
  if (!manualResolve.confirmed || !manualResolve.supplierOrderReference.trim() || !Number.isFinite(manualResolve.actualSupplierDebitMyr) || manualResolve.actualSupplierDebitMyr <= 0 || !manualResolve.deliveryContent.trim()) {
    return;
  }
  busy.value = row.id;
  try {
    await runTelefunc(() => onConfirmManualSupplierFulfilment({
      id: row.id,
      supplierOrderReference: manualResolve.supplierOrderReference.trim(),
      actualSupplierDebitMyr: manualResolve.actualSupplierDebitMyr,
      supplierPurchaseDate: manualResolve.supplierPurchaseDate,
      deliveryContent: manualResolve.deliveryContent.trim(),
      note: manualResolve.note.trim() || undefined,
    }), { successMessage: "已记录人工供应商扣款、完成本地订单，并关闭 API 待对账任务" });
    manualResolveTask.value = null;
    await load();
  } finally {
    busy.value = null;
  }
}
function retry(row: Item) { return action(row.id, () => onRetrySupplierOrder({ id: row.id })); } function reconcile(row: Item) { return action(row.id, () => onReconcileSupplierOrder({ id: row.id })); } function reselect(row: Item) { return action(row.id, () => onReselectSupplierOrderAccount({ id: row.id })); }
function providerLabel(value: Item["provider"]) { return value === "moogold" ? "MooGold" : value === "acg" ? "二次元 / ACG" : "独角数卡 Next"; } function stateLabel(value: string) { return { pending: "待采购", selecting: "选账号", submitting: "下单中", processing: "处理中", uncertain: "待对账", supplied: "已供货", failed: "失败", refunded: "已退款" }[value] ?? value; }
</script>
