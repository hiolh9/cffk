<template>
  <section class="flex w-full flex-col gap-6">
    <AdminPageHeader />


    <AdminDataTable :columns="columns" :rows="orders" row-key="id" empty-text="没有符合条件的订单。">
      <template #toolbar>
        <div class="flex flex-wrap items-center gap-2">
          <Input v-model="filters.query" class="h-8 w-56" placeholder="按订单号搜索" @keyup.enter="resetAndLoad" />
          <Select :model-value="filters.status || 'ALL'" @update:model-value="filters.status = $event === 'ALL' ? '' : $event as Order['status']"><SelectTrigger size="sm" class="w-36 shrink-0"><SelectValue placeholder="全部订单状态" /></SelectTrigger><SelectContent><SelectItem value="ALL">全部订单状态</SelectItem><SelectItem value="PENDING">待支付</SelectItem><SelectItem value="PAID">已支付</SelectItem><SelectItem value="DELIVERED">已发货</SelectItem><SelectItem value="CLOSED">已关闭</SelectItem><SelectItem value="FAILED">失败</SelectItem></SelectContent></Select>
          <Select :model-value="filters.deliveryStatus || 'ALL'" @update:model-value="filters.deliveryStatus = $event === 'ALL' ? '' : $event as Order['deliveryStatus']"><SelectTrigger size="sm" class="w-36 shrink-0"><SelectValue placeholder="全部发货状态" /></SelectTrigger><SelectContent><SelectItem value="ALL">全部发货状态</SelectItem><SelectItem value="NOT_DELIVERED">未发货</SelectItem><SelectItem value="DELIVERING">发货中</SelectItem><SelectItem value="DELIVERED">已发货</SelectItem><SelectItem value="FAILED">发货失败</SelectItem></SelectContent></Select>
          <div class="w-64 shrink-0"><DateRangePicker v-model="dateRange" /></div>
          <Button size="sm" @click="resetAndLoad">查询</Button>
          <Button variant="outline" size="sm" @click="resetFilters">重置</Button>
        </div>
        <Button variant="outline" size="sm" :disabled="loading" aria-label="刷新" title="刷新" @click="loadOrders"><RefreshCwIcon :class="loading ? 'animate-spin' : ''" />刷新</Button>
      </template>
      <template #cell-orderNo="{ row }"><span class="font-mono text-xs">{{ row.orderNo }}</span></template>
      <template #cell-productName="{ value }"><span class="font-medium">{{ value }}</span></template>
      <template #cell-quantity="{ value }"><span>{{ value }}</span></template>
      <template #cell-deliveryType="{ value }"><span class="text-sm">{{ deliveryTypeLabel(value) }}</span></template>
      <template #cell-contactValue="{ value }"><span class="text-sm text-muted-foreground">{{ value || "-" }}</span></template>
      <template #cell-amount="{ row }">¥{{ row.amount }}</template>
      <template #cell-payment="{ row }"><Badge :variant="row.paymentStatus === 'PAID' ? 'default' : 'secondary'">{{ paymentLabel(row.paymentStatus) }}</Badge></template>
      <template #cell-delivery="{ row }"><Badge :variant="row.deliveryStatus === 'FAILED' ? 'destructive' : row.deliveryStatus === 'DELIVERED' ? 'default' : 'secondary'">{{ deliveryLabel(row.deliveryStatus) }}</Badge></template>
      <template #cell-createdAt="{ row }"><span class="whitespace-nowrap text-xs">{{ formatDate(row.createdAt) }}</span></template>
      <template #actions="{ row }"><div class="flex min-w-[22rem] justify-end gap-1"><Button variant="ghost" size="sm" @click="showDetail(row.id)">查看</Button><Button v-if="row.status === 'PENDING'" variant="ghost" size="sm" @click="closeOrder(row.id)">关闭</Button><Button v-if="row.paymentStatus === 'UNPAID' && row.orderOrigin === 'MANUAL_ADMIN'" variant="ghost" size="sm" @click="openPaymentRecord(row)">登记收款</Button><Button v-else-if="row.paymentStatus === 'UNPAID'" variant="ghost" size="sm" :disabled="replenishingOrderId === row.id" @click="openReplenish(row)">{{ replenishingOrderId === row.id ? '补单中...' : '补单' }}</Button><Button v-if="row.paymentStatus === 'PAID' && row.deliveryStatus !== 'DELIVERED'" variant="ghost" size="sm" @click="row.deliveryType === 'SUPPLIER' ? retrySupplierOrder(row.id) : openDelivery(row.id)">{{ row.deliveryType === 'SUPPLIER' ? '重试供应商发货' : '处理发货' }}</Button></div></template>
      <template #pagination><Pagination :total="total" :page="page" :page-size="pageSize" :page-size-options="[10, 20, 50, 100]" @update:page="changePage" @update:page-size="changePageSize" /></template>
    </AdminDataTable>

    <Dialog v-model:open="detailOpen">
      <DialogContent class="grid max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0 sm:max-w-5xl">
        <DialogHeader class="border-b px-5 py-4 pr-16 sm:px-6 sm:py-5 sm:pr-20">
          <div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
            <div class="min-w-0">
              <DialogTitle>订单详情</DialogTitle>
              <DialogDescription v-if="detail" class="mt-1 break-all font-mono text-xs">{{ detail.order.orderNo }}</DialogDescription>
            </div>
            <div v-if="detail" class="flex flex-wrap gap-2 sm:shrink-0 sm:justify-end">
              <Badge :variant="detail.order.paymentStatus === 'PAID' ? 'secondary' : 'outline'">{{ paymentLabel(detail.order.paymentStatus) }}</Badge>
              <Badge :variant="detail.order.deliveryStatus === 'FAILED' ? 'destructive' : detail.order.deliveryStatus === 'DELIVERED' ? 'secondary' : 'outline'">{{ deliveryLabel(detail.order.deliveryStatus) }}</Badge>
            </div>
          </div>
        </DialogHeader>

        <div v-if="detail" class="@container min-h-0 overflow-y-auto bg-muted/20 p-4 sm:p-6">
          <div class="grid items-start gap-4 @3xl:grid-cols-[minmax(0,1.35fr)_minmax(20rem,1fr)] @3xl:gap-6">
            <div class="grid min-w-0 gap-4">
              <Card class="gap-0 py-0">
                <CardHeader class="border-b px-4 py-4 sm:px-5">
                  <CardTitle class="text-sm">订单信息</CardTitle>
                </CardHeader>
                <CardContent class="p-4 sm:p-5">
                  <dl class="grid gap-x-8 gap-y-5 text-sm sm:grid-cols-[minmax(0,1fr)_8rem]">
                    <div class="min-w-0">
                      <dt class="text-xs text-muted-foreground">商品</dt>
                      <dd class="mt-1 wrap-break-word font-medium">{{ detail.order.productNameSnapshot }}</dd>
                    </div>
                    <div>
                      <dt class="text-xs text-muted-foreground">数量</dt>
                      <dd class="mt-1 font-medium">{{ detail.order.quantity }}</dd>
                    </div>
                    <div>
                      <dt class="text-xs text-muted-foreground">优惠券</dt>
                      <dd class="mt-1 font-medium">{{ detail.order.discountCodeStr || "未使用" }}</dd>
                    </div>
                    <div>
                      <dt class="text-xs text-muted-foreground">订单金额</dt>
                      <dd class="mt-1 text-base font-semibold">¥{{ detail.order.amount }}</dd>
                    </div>
                    <div class="min-w-0 sm:col-span-2">
                      <dt class="text-xs text-muted-foreground">联系方式</dt>
                      <dd class="mt-1 wrap-break-word">{{ detail.order.contactType }} · {{ detail.order.contactValue || "-" }}</dd>
                    </div>
                  </dl>
                </CardContent>
              </Card>

              <Card class="gap-0 py-0">
                <CardHeader class="border-b px-4 py-4 sm:px-5">
                  <CardTitle class="text-sm">收货信息</CardTitle>
                </CardHeader>
                <CardContent class="grid gap-5 p-4 text-sm sm:p-5">
                  <div v-if="detail.order.addressSnapshot" class="grid gap-4 leading-6 sm:grid-cols-[11rem_minmax(0,1fr)] sm:gap-6">
                    <div class="min-w-0">
                      <p class="text-xs text-muted-foreground">收货人</p>
                      <p class="mt-1 wrap-break-word font-medium">{{ detail.order.addressSnapshot.recipientName }}</p>
                      <p class="wrap-break-word text-muted-foreground">{{ detail.order.addressSnapshot.phone }}</p>
                    </div>
                    <div class="min-w-0">
                      <p class="text-xs text-muted-foreground">收货地址</p>
                      <p class="mt-1 wrap-break-word">{{ detail.order.addressSnapshot.country }} {{ detail.order.addressSnapshot.province }} {{ detail.order.addressSnapshot.city }} {{ detail.order.addressSnapshot.district }} {{ detail.order.addressSnapshot.addressLine }}</p>
                      <p v-if="detail.order.addressSnapshot.postalCode" class="text-xs text-muted-foreground">邮编：{{ detail.order.addressSnapshot.postalCode }}</p>
                    </div>
                  </div>
                  <p v-else class="text-muted-foreground">此订单无需收货地址</p>
                  <dl class="border-t pt-5">
                    <div class="min-w-0">
                      <dt class="text-xs text-muted-foreground">买家备注</dt>
                      <dd class="mt-1 whitespace-pre-wrap wrap-break-word">{{ detail.order.buyerNote || "无" }}</dd>
                    </div>
                  </dl>
                </CardContent>
              </Card>
            </div>

            <div class="grid min-w-0 gap-4">
              <Card class="gap-0 py-0">
                <CardHeader class="border-b px-4 py-4 sm:px-5">
                  <div class="flex items-center justify-between gap-3">
                    <CardTitle class="text-sm">发货内容</CardTitle>
                    <Badge variant="outline">{{ deliveryContents.length }} 条</Badge>
                  </div>
                </CardHeader>
                <CardContent class="p-4 sm:p-5">
                  <div v-if="deliveryContents.length" class="grid max-h-64 gap-2 overflow-y-auto">
                    <pre v-for="(content, index) in deliveryContents" :key="index" class="whitespace-pre-wrap wrap-break-word rounded-md border bg-muted/40 p-3 font-mono text-xs leading-5">{{ content }}</pre>
                  </div>
                  <p v-else class="text-sm text-muted-foreground">暂无成功发货内容</p>
                </CardContent>
              </Card>

              <Card class="gap-0 py-0">
                <CardHeader class="border-b px-4 py-4 sm:px-5">
                  <div class="flex items-center justify-between gap-3">
                    <CardTitle class="text-sm">支付日志</CardTitle>
                    <Badge variant="outline">{{ detail.payments.length }} 条</Badge>
                  </div>
                </CardHeader>
                <CardContent class="p-4 sm:p-5">
                  <div v-if="detail.payments.length" class="grid max-h-80 gap-3 overflow-y-auto">
                    <div v-for="item in detail.payments" :key="item.id" class="rounded-md border bg-muted/30 p-3 text-xs">
                      <div class="flex flex-wrap items-center justify-between gap-2">
                        <time class="text-muted-foreground">{{ formatDate(item.createdAt) }}</time>
                        <Badge variant="outline" class="font-normal">{{ item.verifyStatus }}</Badge>
                      </div>
                      <p class="mt-2 wrap-break-word font-medium leading-5">{{ item.message || item.eventType }}</p>
                    </div>
                  </div>
                  <p v-else class="text-sm text-muted-foreground">暂无支付日志</p>
                </CardContent>
              </Card>

              <Card class="gap-0 py-0">
                <CardHeader class="border-b px-4 py-4 sm:px-5">
                  <div class="flex items-center justify-between gap-3">
                    <CardTitle class="text-sm">采购成本与个人垫付</CardTitle>
                    <Badge variant="outline">{{ detail.personalPurchases.length }} 笔采购</Badge>
                  </div>
                  <p class="text-xs text-muted-foreground">记录淘宝等供应商实际采购金额。老板个人付款会形成 Owner Current Account；日后公司报销时在同一笔采购下冲销。</p>
                </CardHeader>
                <CardContent class="grid gap-4 p-4 sm:p-5">
                  <div v-if="detail.personalPurchases.length" class="grid gap-2">
                    <div v-for="purchase in detail.personalPurchases" :key="purchase.purchaseId" class="rounded-md border p-3 text-xs">
                      <div class="flex flex-wrap items-start justify-between gap-2">
                        <div class="min-w-0">
                          <p class="font-semibold">{{ purchase.supplierName }} · {{ purchase.supplierOrderRef || purchase.invoiceRef || purchase.purchaseId }}</p>
                          <p class="mt-1 text-muted-foreground">{{ formatDate(purchase.purchaseDate) }} · {{ purchase.paidBy === 'OWNER' ? '老板个人垫付' : '公司账户付款' }} · {{ purchase.paymentChannel || '未注明渠道' }}</p>
                        </div>
                        <p class="shrink-0 text-sm font-semibold tabular-nums">RM {{ Number(purchase.amountMyr).toFixed(2) }}</p>
                      </div>
                      <p class="mt-2 text-muted-foreground">{{ purchase.currency }} {{ Number(purchase.originalAmount).toFixed(2) }} × {{ Number(purchase.exchangeRateToMyr).toFixed(4) }} · 发票 {{ purchase.invoiceRef || '无' }} · {{ purchase.isTaxDeductible ? '税前可扣除' : '税务加回' }}</p>
                      <p v-if="purchase.receiptUrl" class="mt-1 break-all text-muted-foreground">凭证：{{ purchase.receiptUrl }}</p>
                      <div v-if="purchase.paidBy === 'OWNER'" class="mt-2 flex flex-wrap items-center justify-between gap-2 border-t pt-2">
                        <span>已报销 RM {{ Number(purchase.reimbursementMyr).toFixed(2) }} · 未报销 RM {{ Math.max(0, Number(purchase.amountMyr) - Number(purchase.reimbursementMyr)).toFixed(2) }}</span>
                        <Button v-if="Number(purchase.amountMyr) - Number(purchase.reimbursementMyr) > 0.009" size="sm" variant="outline" :disabled="reimbursingPurchaseId === purchase.purchaseId || !reimbursementBankAccountId" @click="reimbursePurchase(purchase)">
                          {{ reimbursingPurchaseId === purchase.purchaseId ? '报销中...' : '全额报销' }}
                        </Button>
                      </div>
                    </div>
                    <div v-if="detail.personalPurchases.some((purchase) => purchase.paidBy === 'OWNER' && Number(purchase.amountMyr) - Number(purchase.reimbursementMyr) > 0.009)" class="grid gap-2 rounded-md bg-muted/40 p-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                      <Select :model-value="reimbursementBankAccountId || 'NONE'" @update:model-value="reimbursementBankAccountId = $event === 'NONE' ? '' : String($event)">
                        <SelectTrigger><SelectValue placeholder="选择报销付款银行" /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="NONE" disabled>请选择公司付款银行</SelectItem>
                          <SelectItem v-for="bank in accountingBankAccounts" :key="bank.accountId" :value="bank.accountId">{{ bank.accountName }}</SelectItem>
                        </SelectContent>
                      </Select>
                      <span class="text-xs text-muted-foreground">报销会减少 Owner Current Account，不会再次计入成本。</span>
                    </div>
                  </div>
                  <p v-else class="text-sm text-muted-foreground">该订单尚未录入人工采购成本。</p>

                  <div class="grid gap-3 border-t pt-4">
                    <p class="text-xs font-semibold">新增采购凭证</p>
                    <div class="grid gap-2 sm:grid-cols-2">
                      <Input v-model="purchaseForm.supplierName" placeholder="供应商，例如 淘宝" />
                      <Input v-model="purchaseForm.supplierOrderRef" placeholder="淘宝订单号 / 供应商订单号" />
                      <Input v-model="purchaseForm.purchaseDate" type="date" />
                      <Select :model-value="purchaseForm.currency" @update:model-value="purchaseForm.currency = String($event)">
                        <SelectTrigger><SelectValue placeholder="原币种" /></SelectTrigger>
                        <SelectContent><SelectItem value="CNY">CNY 人民币</SelectItem><SelectItem value="MYR">MYR 马币</SelectItem><SelectItem value="USD">USD 美元</SelectItem></SelectContent>
                      </Select>
                      <Input v-model.number="purchaseForm.originalAmount" type="number" min="0" step="0.01" placeholder="供应商原币金额" />
                      <Input v-model.number="purchaseForm.amountMyr" type="number" min="0" step="0.01" placeholder="实际支付 MYR（必填）" />
                      <Input v-model.number="purchaseForm.exchangeRateToMyr" type="number" min="0" step="0.0001" placeholder="实际汇率（可留空自动按 MYR/原币计算）" class="sm:col-span-2" />
                      <Select :model-value="purchaseForm.paidBy" @update:model-value="purchaseForm.paidBy = $event as 'OWNER' | 'BUSINESS'">
                        <SelectTrigger><SelectValue placeholder="付款方" /></SelectTrigger>
                        <SelectContent><SelectItem value="OWNER">我个人先垫付</SelectItem><SelectItem value="BUSINESS">公司银行付款</SelectItem></SelectContent>
                      </Select>
                      <Input v-model="purchaseForm.paymentChannel" placeholder="付款渠道，例如 TNG / 个人银行卡" />
                      <Select v-if="purchaseForm.paidBy === 'BUSINESS'" :model-value="purchaseForm.bankAccountId || 'NONE'" @update:model-value="purchaseForm.bankAccountId = $event === 'NONE' ? '' : String($event)">
                        <SelectTrigger><SelectValue placeholder="公司付款银行" /></SelectTrigger>
                        <SelectContent><SelectItem value="NONE" disabled>请选择银行账户</SelectItem><SelectItem v-for="bank in accountingBankAccounts" :key="bank.accountId" :value="bank.accountId">{{ bank.accountName }}</SelectItem></SelectContent>
                      </Select>
                      <Input v-model="purchaseForm.invoiceRef" placeholder="发票号 / 订单凭证编号" />
                      <Input v-model="purchaseForm.receiptUrl" placeholder="凭证 URL（可选）" class="sm:col-span-2" />
                      <label class="flex items-center gap-2 text-xs sm:col-span-2"><input v-model="purchaseForm.isTaxDeductible" type="checkbox" /> 该采购成本可作为业务税前扣除（请按真实用途与凭证判断）</label>
                      <Textarea v-model="purchaseForm.notes" rows="2" placeholder="备注，例如剪映会员开通账号或购买内容" class="sm:col-span-2" />
                    </div>
                    <div class="flex flex-wrap items-center justify-between gap-2">
                      <p class="text-xs text-muted-foreground">实际 MYR 扣款金额是成本主金额；CNY 与汇率用于留存采购换汇证据。</p>
                      <Button size="sm" :disabled="savingPurchase" @click="savePersonalPurchase">{{ savingPurchase ? '保存中...' : '保存采购并记入成本' }}</Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>

    <Dialog v-model:open="deliveryOpen" @update:open="onDeliveryOpenChange">
      <DialogContent class="grid max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-xl grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden p-0" @interact-outside.prevent @escape-key-down.prevent>
        <DialogHeader class="border-b px-6 py-5 pr-14"><DialogTitle>处理发货</DialogTitle><DialogDescription>人工或物流订单填写发货内容；自动卡密订单执行恢复发货。</DialogDescription></DialogHeader>
        <div class="min-h-0 overflow-y-auto px-6 py-5"><label class="grid gap-2 text-sm font-medium">发货内容<Textarea v-model="deliveryContent" rows="6" class="min-h-28 w-full" placeholder="人工发货说明、物流单号或物流信息" /></label><p class="mt-3 text-xs text-muted-foreground">标记失败不会占用成功发货快照，修正内容后可再次完成发货。</p></div>
        <DialogFooter class="flex flex-wrap border-t px-6 py-4"><Button :disabled="delivering" @click="completeDelivery">确认发货</Button><Button variant="outline" :disabled="delivering" @click="retryAutomatic">重试自动发货</Button><Button variant="destructive" :disabled="delivering" @click="markDeliveryFailed">标记发货失败</Button><Button variant="ghost" :disabled="delivering" @click="closeDelivery">取消</Button></DialogFooter>
      </DialogContent>
    </Dialog>

    <Dialog v-model:open="paymentRecordOpen">
      <DialogContent class="max-w-md">
        <DialogHeader>
          <DialogTitle>登记银行收款</DialogTitle>
          <DialogDescription>订单 {{ paymentRecordTarget?.orderNo }}。登记实际到账后，系统才会入账、生成 Invoice／Receipt 并通知顾客。</DialogDescription>
        </DialogHeader>
        <div class="grid gap-3">
          <div class="grid gap-1">
            <label class="text-sm font-medium">实际到账银行</label>
            <select v-model="manualPaymentForm.bankAccountId" class="h-9 rounded-md border bg-background px-2 text-sm">
              <option value="" disabled>选择银行账户</option>
              <option v-for="bank in accountingBankAccounts" :key="bank.accountId" :value="bank.accountId">{{ bank.accountName }}</option>
            </select>
          </div>
          <div class="grid gap-1">
            <label class="text-sm font-medium">银行／TNG 交易 Reference</label>
            <Input v-model="manualPaymentForm.paymentReference" maxlength="160" placeholder="输入银行结单上的交易编号" />
          </div>
          <div class="grid gap-1">
            <label class="text-sm font-medium">实际收款日期</label>
            <Input v-model="manualPaymentForm.paidAt" type="date" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" :disabled="savingManualPayment" @click="paymentRecordOpen = false">取消</Button>
          <Button :disabled="savingManualPayment || !manualPaymentForm.bankAccountId || !manualPaymentForm.paymentReference.trim()" @click="recordManualPayment">{{ savingManualPayment ? "保存中..." : "确认收款并发送凭证" }}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <Dialog v-model:open="replenishDialogOpen">
      <DialogContent class="max-w-md">
        <DialogHeader>
          <DialogTitle>确认补单</DialogTitle>
          <DialogDescription>确定将订单 {{ replenishTarget?.orderNo }} 按支付成功处理吗？此操作会触发后续发货和支付成功通知，请先确认已收到款项。</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" :disabled="replenishingOrderId !== null" @click="replenishDialogOpen = false">取消</Button>
          <Button :disabled="replenishingOrderId !== null" @click="confirmReplenish">{{ replenishingOrderId !== null ? "补单中..." : "确认补单" }}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </section>
</template>

<script lang="ts" setup>
import { computed, onMounted, reactive, ref } from "vue";
import AdminDataTable, { type AdminTableColumn } from "@/components/admin/AdminDataTable.vue";
import AdminPageHeader from "@/components/admin/AdminPageHeader.vue";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DateRangePicker } from "@/components/ui/date-range-picker";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import Pagination from "@/components/ui/pagination/Pagination.vue";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { RefreshCwIcon } from "@lucide/vue";
import { runTelefunc, userErrorMessage } from "@/lib/telefunc-client";
import { toast } from "vue-sonner";
import { formatDateInTimezone, useSiteTimezone } from "@/lib/site-timezone";
import { onCloseAdminOrder, onCreatePersonalPurchase, onGetAdminOrderDetail, onGetAdminOrders, onRecordManualDelivery, onReimbursePersonalPurchase, onReplenishAdminOrder, onRetryAutomaticDelivery } from "@/server/order/admin.telefunc";
import { onRecordManualBankOrderPayment } from "@/server/accounting/admin.telefunc";
import { onListAcctAccounts } from "@/server/accounting/settlement.admin.telefunc";

type Order = Awaited<ReturnType<typeof onGetAdminOrders>>["orders"][number];
const timezone = useSiteTimezone();
type Detail = Awaited<ReturnType<typeof onGetAdminOrderDetail>>;
const deliveryContents = computed(() => detail.value?.deliveries.flatMap((item) => {
  if (!item.contentSnapshot) return [];
  try {
    const parsed: unknown = JSON.parse(item.contentSnapshot);
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string") : [item.contentSnapshot];
  } catch {
    return [item.contentSnapshot];
  }
}) ?? []);
const columns: AdminTableColumn<Order>[] = [
  { key: "orderNo", label: "订单" }, { key: "productName", label: "商品" }, { key: "quantity", label: "数量" }, { key: "deliveryType", label: "发货方式" }, { key: "contactValue", label: "联系方式" }, { key: "amount", label: "金额" }, { key: "payment", label: "支付" }, { key: "delivery", label: "发货" }, { key: "createdAt", label: "创建时间" },
];
const accountingBankAccounts = ref<Array<{ accountId: string; accountName: string }>>([]);
const savingPurchase = ref(false);
const reimbursingPurchaseId = ref<string | null>(null);
const reimbursementBankAccountId = ref("");
const purchaseForm = reactive({
  supplierName: "淘宝",
  supplierOrderRef: "",
  purchaseDate: new Date().toISOString().slice(0, 10),
  currency: "CNY",
  originalAmount: 0,
  exchangeRateToMyr: 0,
  amountMyr: 0,
  paidBy: "OWNER" as "OWNER" | "BUSINESS",
  paymentChannel: "TNG",
  bankAccountId: "",
  invoiceRef: "",
  receiptUrl: "",
  notes: "",
  isTaxDeductible: true,
});
const orders = ref<Order[]>([]); const detail = ref<Detail | null>(null); const paymentRecordOpen = ref(false); const paymentRecordTarget = ref<Order | null>(null); const savingManualPayment = ref(false); const manualPaymentForm = reactive({ bankAccountId: "", paymentReference: "", paidAt: new Date().toISOString().slice(0, 10) }); const detailOpen = ref(false); const loading = ref(false); const delivering = ref(false); const replenishingOrderId = ref<number | null>(null); const replenishDialogOpen = ref(false); const replenishTarget = ref<Order | null>(null); const page = ref(1); const pageSize = ref(10); const total = ref(0); const deliveryOpen = ref(false); const deliveryOrderId = ref<number | null>(null); const deliveryContent = ref("");
const filters = reactive<{ query: string; status: "" | Order["status"]; deliveryStatus: "" | Order["deliveryStatus"]; startDate: string; endDate: string }>({ query: "", status: "", deliveryStatus: "", startDate: "", endDate: "" });
const dateRange = computed({ get: () => ({ start: filters.startDate, end: filters.endDate }), set: (value: { start: string; end: string }) => { filters.startDate = value.start; filters.endDate = value.end; } });
async function loadOrders() { loading.value = true; try { const result = await runTelefunc(() => onGetAdminOrders({ page: page.value, pageSize: pageSize.value, ...(filters.query ? { query: filters.query } : {}), ...(filters.status ? { status: filters.status } : {}), ...(filters.deliveryStatus ? { deliveryStatus: filters.deliveryStatus } : {}), ...(filters.startDate ? { startDate: filters.startDate } : {}), ...(filters.endDate ? { endDate: filters.endDate } : {}) }), { errorMessage: "读取订单失败，请稍后重试。" }); orders.value = result.orders; total.value = result.total; page.value = result.page; } finally { loading.value = false; } }
async function loadAccountingBankAccounts() {
  try {
    const result = await runTelefunc(() => onListAcctAccounts());
    accountingBankAccounts.value = result.items
      .filter((account: { accountType: string; isActive: boolean }) => account.accountType === "BANK" && account.isActive)
      .map((account: { accountId: string; accountName: string }) => ({ accountId: account.accountId, accountName: account.accountName }));
    if (!reimbursementBankAccountId.value && accountingBankAccounts.value.length) {
      reimbursementBankAccountId.value = accountingBankAccounts.value[0]!.accountId;
    }
  } catch {
    accountingBankAccounts.value = [];
  }
}

function resetPurchaseForm() {
  Object.assign(purchaseForm, {
    supplierName: "淘宝",
    supplierOrderRef: "",
    purchaseDate: new Date().toISOString().slice(0, 10),
    currency: "CNY",
    originalAmount: 0,
    exchangeRateToMyr: 0,
    amountMyr: 0,
    paidBy: "OWNER",
    paymentChannel: "TNG",
    bankAccountId: "",
    invoiceRef: "",
    receiptUrl: "",
    notes: "",
    isTaxDeductible: true,
  });
}

async function savePersonalPurchase() {
  const current = detail.value;
  if (!current) return;
  if (!purchaseForm.supplierName.trim() || Number(purchaseForm.originalAmount) <= 0 || Number(purchaseForm.amountMyr) <= 0) {
    toast.error("请填写供应商、原币金额和实际 MYR 支付金额");
    return;
  }
  if (purchaseForm.paidBy === "BUSINESS" && !purchaseForm.bankAccountId) {
    toast.error("公司付款时必须选择银行账户");
    return;
  }
  savingPurchase.value = true;
  try {
    await runTelefunc(() => onCreatePersonalPurchase({
      sourceOrderPk: current.order.id,
      supplierName: purchaseForm.supplierName,
      supplierOrderRef: purchaseForm.supplierOrderRef || undefined,
      purchaseDate: purchaseForm.purchaseDate,
      currency: purchaseForm.currency,
      originalAmount: Number(purchaseForm.originalAmount),
      exchangeRateToMyr: Number(purchaseForm.exchangeRateToMyr) > 0 ? Number(purchaseForm.exchangeRateToMyr) : undefined,
      amountMyr: Number(purchaseForm.amountMyr),
      paidBy: purchaseForm.paidBy,
      paymentChannel: purchaseForm.paymentChannel || undefined,
      bankAccountId: purchaseForm.paidBy === "BUSINESS" ? purchaseForm.bankAccountId : undefined,
      invoiceRef: purchaseForm.invoiceRef || undefined,
      receiptUrl: purchaseForm.receiptUrl || undefined,
      notes: purchaseForm.notes || undefined,
      isTaxDeductible: purchaseForm.isTaxDeductible,
    }));
    toast.success("采购成本已记录；个人垫付已计入 Owner Current Account");
    resetPurchaseForm();
    await showDetail(current.order.id);
    await loadOrders();
  } catch (error) {
    toast.error(userErrorMessage(error, "保存采购成本失败"));
  } finally {
    savingPurchase.value = false;
  }
}

async function reimbursePurchase(purchase: NonNullable<Detail["personalPurchases"]>[number]) {
  if (!reimbursementBankAccountId.value) {
    toast.error("请先选择公司付款银行");
    return;
  }
  const outstanding = Math.max(0, Number(purchase.amountMyr) - Number(purchase.reimbursementMyr));
  if (outstanding <= 0) return;
  reimbursingPurchaseId.value = purchase.purchaseId;
  try {
    await runTelefunc(() => onReimbursePersonalPurchase({
      purchaseId: purchase.purchaseId,
      bankAccountId: reimbursementBankAccountId.value,
      amountMyr: outstanding,
      reimbursementDate: new Date().toISOString(),
    }));
    toast.success("老板垫付款已从公司银行报销，未重复计入成本");
    if (detail.value) await showDetail(detail.value.order.id);
    await loadOrders();
    await loadAccountingBankAccounts();
  } catch (error) {
    toast.error(userErrorMessage(error, "报销失败"));
  } finally {
    reimbursingPurchaseId.value = null;
  }
}

async function showDetail(orderId: number) { detail.value = await runTelefunc(() => onGetAdminOrderDetail({ orderId }), { errorMessage: "读取订单详情失败，请稍后重试。" }); detailOpen.value = true; }
async function closeOrder(orderId: number) { try { await runTelefunc(() => onCloseAdminOrder({ orderId }), { successMessage: "订单已关闭，已释放预占资源。" }); await loadOrders(); if (detail.value?.order.id === orderId) await showDetail(orderId); } catch { /* runTelefunc already displayed the error toast. */ } }
function openPaymentRecord(order: Order) {
  paymentRecordTarget.value = order;
  manualPaymentForm.bankAccountId = accountingBankAccounts.value[0]?.accountId ?? "";
  manualPaymentForm.paymentReference = "";
  manualPaymentForm.paidAt = new Date().toISOString().slice(0, 10);
  paymentRecordOpen.value = true;
}
async function recordManualPayment() {
  const target = paymentRecordTarget.value;
  if (!target || !manualPaymentForm.bankAccountId || !manualPaymentForm.paymentReference.trim()) return;
  savingManualPayment.value = true;
  try {
    await runTelefunc(() => onRecordManualBankOrderPayment({
      orderId: target.id,
      bankAccountId: manualPaymentForm.bankAccountId,
      paymentReference: manualPaymentForm.paymentReference.trim(),
      paidAt: new Date(manualPaymentForm.paidAt + "T12:00:00+08:00").toISOString(),
    }), { successMessage: "收款已记账，Invoice 和 Receipt 已发送。" });
    paymentRecordOpen.value = false;
    await loadOrders();
    if (detail.value?.order.id === target.id) await showDetail(target.id);
  } catch {
    /* runTelefunc already displayed the error toast. */
  } finally {
    savingManualPayment.value = false;
    paymentRecordTarget.value = null;
  }
}
function openReplenish(order: Order) { if (replenishingOrderId.value !== null) return; replenishTarget.value = order; replenishDialogOpen.value = true; }
async function confirmReplenish() { const target = replenishTarget.value; if (!target || replenishingOrderId.value !== null) return; replenishingOrderId.value = target.id; try { await runTelefunc(() => onReplenishAdminOrder({ orderId: target.id }), { successMessage: "补单成功，订单已按支付成功处理。" }); replenishDialogOpen.value = false; await loadOrders(); if (detail.value?.order.id === target.id) await showDetail(target.id); } catch { /* runTelefunc already displayed the error toast. */ } finally { replenishingOrderId.value = null; replenishTarget.value = null; } }
function openDelivery(orderId: number) { deliveryOrderId.value = orderId; deliveryContent.value = ""; deliveryOpen.value = true; }
function closeDelivery() { deliveryOpen.value = false; deliveryOrderId.value = null; deliveryContent.value = ""; }
function onDeliveryOpenChange(open: boolean) { if (!open && !delivering.value) closeDelivery(); }
async function completeDelivery() { if (!deliveryOrderId.value) return; delivering.value = true; try { await runTelefunc(() => onRecordManualDelivery({ orderId: deliveryOrderId.value!, content: deliveryContent.value }), { successMessage: "订单已完成发货。" }); closeDelivery(); await loadOrders(); } catch { /* runTelefunc already displayed the error toast. */ } finally { delivering.value = false; } }
async function markDeliveryFailed() { if (!deliveryOrderId.value) return; delivering.value = true; try { await runTelefunc(() => onRecordManualDelivery({ orderId: deliveryOrderId.value!, content: deliveryContent.value, failed: true }), { successMessage: "已标记发货失败。" }); closeDelivery(); await loadOrders(); } catch { /* runTelefunc already displayed the error toast. */ } finally { delivering.value = false; } }
async function retryAutomatic() { if (!deliveryOrderId.value) return; await retrySupplierOrAutomatic(deliveryOrderId.value, "自动发货已完成。", "自动发货尚未完成，请检查订单和卡密库存。"); }
async function retrySupplierOrder(orderId: number) { await retrySupplierOrAutomatic(orderId, "供应商订单已提交处理。", "供应商订单尚未完成发货，请查看供应商订单详情。"); }
async function retrySupplierOrAutomatic(orderId: number, successMessage: string, errorMessage: string) { delivering.value = true; try { await runTelefunc(() => onRetryAutomaticDelivery({ orderId }), { successMessage, errorMessage }); closeDelivery(); await loadOrders(); } catch { /* runTelefunc already displayed the error toast. */ } finally { delivering.value = false; } }
function resetAndLoad() { page.value = 1; void loadOrders(); }
function resetFilters() { Object.assign(filters, { query: "", status: "", deliveryStatus: "", startDate: "", endDate: "" }); resetAndLoad(); }
function changePage(value: number) { page.value = value; void loadOrders(); }
function changePageSize(value: number) { pageSize.value = value; page.value = 1; void loadOrders(); }

function formatDate(value: Date | string | number) { return formatDateInTimezone(value, timezone.value); }
function paymentLabel(value: Order["paymentStatus"]) { return { UNPAID: "待支付", PAID: "已支付", FAILED: "支付失败" }[value]; }
function deliveryLabel(value: Order["deliveryStatus"]) { return { NOT_DELIVERED: "未发货", DELIVERING: "发货中", DELIVERED: "已发货", FAILED: "发货失败" }[value]; }
function deliveryTypeLabel(value: unknown) {
  return { CARD_AUTO: "自动卡密", FIXED_CARD: "固定内容", MANUAL: "人工发货", EXPRESS: "快递发货", SUPPLIER: "供应商履约" }[value as Order["deliveryType"]] ?? "-";
}
onMounted(() => { void loadOrders(); void loadAccountingBankAccounts(); });
</script>
