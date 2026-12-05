<template>
  <section class="rounded-xl border bg-card p-4 space-y-3">
    <div>
      <h2 class="text-sm font-semibold">淘宝采购成本与资金来源</h2>
      <p class="text-xs text-muted-foreground">OWNER 会形成 Owner Current 欠款，可报销；OWNER_CAPITAL 是老板永久投入，不形成公司欠款；Owner Clearing 是公司已转给老板保管的资金；BUSINESS 则扣减公司银行账户。</p>
    </div>
    <div class="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
      <select v-model="form.paidBy" class="h-9 rounded-md border bg-background px-2 text-sm">
        <option value="OWNER">老板个人资金（形成 Owner Advance，可报销）</option>
        <option value="OWNER_CLEARING">Owner Clearing（已转给老板的公司资金）</option>
        <option value="OWNER_CAPITAL">老板个人资金永久投入（Owner Capital，不形成公司欠款）</option>
        <option value="BUSINESS">公司银行直接付款</option>
      </select>
      <select v-if="form.paidBy === 'BUSINESS'" v-model="form.bankAccountId" class="h-9 rounded-md border bg-background px-2 text-sm">
        <option value="">选择实际扣款的公司银行</option>
        <option v-for="b in banks" :key="b.accountId" :value="b.accountId">{{ b.accountName }}</option>
      </select>
      <div v-if="form.paidBy === 'OWNER_CLEARING'" class="rounded-md border bg-muted/30 px-3 py-2 text-xs">
        <div>Owner Clearing 当前账面余额：<strong>RM {{ (clearingBalance ?? 0).toFixed(2) }}</strong></div>
        <div class="text-muted-foreground">必须先记录公司银行转入；实际是否足额以采购日期的账面余额为准，提交时由服务器核对。</div>
      </div>
      <input v-model="form.orderReference" class="h-9 rounded-md border bg-background px-2 text-sm" placeholder="顾客订单号 / Invoice No." />
      <input v-model="form.supplierName" class="h-9 rounded-md border bg-background px-2 text-sm" placeholder="供应商" />
      <input v-model="form.supplierOrderRef" class="h-9 rounded-md border bg-background px-2 text-sm" placeholder="淘宝订单编号" />
      <input v-model="form.purchaseDate" type="date" class="h-9 rounded-md border bg-background px-2 text-sm" />
      <select v-model="form.currency" class="h-9 rounded-md border bg-background px-2 text-sm"><option>CNY</option><option>MYR</option><option>USD</option></select>
      <input v-model.number="form.originalAmount" type="number" min="0.01" step="0.01" class="h-9 rounded-md border bg-background px-2 text-sm" placeholder="商品原币金额（不含手续费）" />
      <input v-model.number="form.amountMyr" type="number" min="0.01" step="0.01" class="h-9 rounded-md border bg-background px-2 text-sm" placeholder="实际 MYR 扣款总额（含手续费）" />
      <input v-model.number="form.paymentFeeMyr" type="number" min="0" step="0.01" class="h-9 rounded-md border bg-background px-2 text-sm" placeholder="MYR 支付 / 换汇手续费" />
      <input v-model="form.paymentChannel" class="h-9 rounded-md border bg-background px-2 text-sm" placeholder="付款渠道，例如 TNG / Alipay / 银行转账" />
      <input v-model="form.invoiceRef" class="h-9 rounded-md border bg-background px-2 text-sm" placeholder="凭证编号" />
      <input v-model="form.receiptUrl" class="h-9 rounded-md border bg-background px-2 text-sm" placeholder="凭证链接（可选）" />
      <input v-model="form.notes" class="h-9 rounded-md border bg-background px-2 text-sm" placeholder="备注" />
    </div>
    <div class="rounded-lg bg-muted/30 p-3 text-xs">
      <p class="font-medium">金额拆分预览</p>
      <div class="mt-2 grid gap-1 sm:grid-cols-2">
        <p>商品成本（不含手续费）：<strong>RM {{ productAmountMyr.toFixed(2) }}</strong></p>
        <p>MYR 支付手续费：<strong>RM {{ safeFeeMyr.toFixed(2) }}</strong></p>
        <p>实际付款总额：<strong>RM {{ totalPaidMyr.toFixed(2) }}</strong></p>
        <p>商品实际汇率：<strong>1 {{ form.currency }} = {{ effectiveRate.toFixed(6) }} MYR</strong></p>
      </div>
      <p class="mt-2 text-muted-foreground">商品成本 = 实际 MYR 扣款总额 − MYR 手续费。手续费计入费用，不计入订单 COGS；Owner Clearing 和公司银行付款不会形成 Owner Advance。</p>
      <p v-if="form.currency === 'MYR' && Math.abs(productAmountMyr - Number(form.originalAmount || 0)) > 0.01" class="mt-1 text-destructive">
        原币选择 MYR 时，商品金额必须等于扣除手续费后的 MYR 商品成本。
      </p>
    </div>
    <label class="flex items-center gap-2 text-xs"><input v-model="form.isTaxDeductible" type="checkbox" /> 标记为可抵税（需保留业务凭证）</label>
    <div class="flex gap-2"><Button size="sm" :disabled="saving || (form.paidBy === 'BUSINESS' && !form.bankAccountId)" @click="create">{{ saving ? "保存中..." : "记录采购与 COGS" }}</Button><Button size="sm" variant="outline" :disabled="loading" @click="load">刷新</Button></div>
    <div class="overflow-x-auto border-t pt-2">
      <table class="w-full text-xs">
        <thead class="text-left text-muted-foreground"><tr><th class="py-2">订单</th><th>供应商</th><th>资金来源</th><th>商品原币金额</th><th>商品成本 MYR</th><th>手续费 MYR</th><th>实际扣款 MYR</th><th>已报销</th><th>待报销</th><th></th></tr></thead>
        <tbody>
          <tr v-for="p in purchases" :key="p.purchaseId" class="border-t">
            <td class="py-2">{{ p.orderNo }}<div>{{ p.purchaseDate.slice(0,10) }}</div></td>
            <td>{{ p.supplierName }}</td>
            <td>{{ fundingLabel(p.paidBy) }}</td>
            <td>{{ p.currency }} {{ Number(p.originalAmount).toFixed(2) }}</td>
            <td>RM {{ (Number(p.amountMyr) - Number(p.paymentFeeMyr || 0)).toFixed(2) }}</td>
            <td>RM {{ Number(p.paymentFeeMyr || 0).toFixed(2) }}</td>
            <td class="font-medium">RM {{ Number(p.amountMyr).toFixed(2) }}</td>
            <td v-if="p.paidBy === 'OWNER'">RM {{ Number(p.reimbursementMyr).toFixed(2) }}</td><td v-else>—</td>
            <td v-if="p.paidBy === 'OWNER'">RM {{ Math.max(0,Number(p.amountMyr)-Number(p.reimbursementMyr)).toFixed(2) }}</td><td v-else>—</td>
            <td><Button v-if="p.paidBy === 'OWNER' && Number(p.amountMyr)-Number(p.reimbursementMyr)>0.009" size="sm" variant="outline" @click="selectReimbursement(p)">报销</Button><span v-else-if="p.paidBy === 'OWNER'">已结清</span><span v-else>不适用</span></td>
          </tr>
          <tr v-if="!purchases.length"><td colspan="10" class="py-4 text-center text-muted-foreground">暂无采购成本记录</td></tr>
        </tbody>
      </table>
    </div>
    <div v-if="rep.purchaseId" class="grid gap-2 rounded-lg bg-muted/30 p-3 sm:grid-cols-4">
      <p class="text-xs sm:col-span-4">报销订单 {{ rep.orderNo }} · 待报销 RM {{ rep.outstanding.toFixed(2) }}</p>
      <select v-model="rep.bankAccountId" class="h-9 rounded-md border bg-background px-2 text-sm"><option value="">选择公司付款银行</option><option v-for="b in banks" :key="b.accountId" :value="b.accountId">{{ b.accountName }}</option></select>
      <input v-model.number="rep.amountMyr" type="number" min="0.01" step="0.01" class="h-9 rounded-md border bg-background px-2 text-sm" placeholder="本次报销 MYR" />
      <input v-model="rep.reimbursementDate" type="date" class="h-9 rounded-md border bg-background px-2 text-sm" />
      <input v-model="rep.reference" class="h-9 rounded-md border bg-background px-2 text-sm" placeholder="转账参考编号" />
      <div class="flex gap-2 sm:col-span-4"><Button size="sm" :disabled="repSaving" @click="reimburse">{{ repSaving ? "处理中..." : "确认已转账报销" }}</Button><Button size="sm" variant="ghost" @click="rep.purchaseId = ''">取消</Button></div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { toast } from "vue-sonner";
import { Button } from "@/components/ui/button";
import { runTelefunc, userErrorMessage } from "@/lib/telefunc-client";
import { onListAcctAccounts, onListPersonalPurchases, onCreatePersonalPurchase, onReimbursePersonalPurchase } from "@/server/accounting/settlement.admin.telefunc";

type FundingSource = "OWNER" | "OWNER_CLEARING" | "OWNER_CAPITAL" | "BUSINESS";
type Purchase = { purchaseId:string; orderNo:string; supplierName:string; purchaseDate:string; currency:string; originalAmount:number; amountMyr:number; paymentFeeMyr:number; reimbursementMyr:number; paidBy:FundingSource };
type AccountRow = { accountId:string; accountName:string; accountType:string; isActive:boolean; balanceMyr:number };
const purchases = ref<Purchase[]>([]);
const banks = ref<Array<{accountId:string;accountName:string}>>([]);
const clearingBalance = ref<number | null>(null);
const loading = ref(false), saving = ref(false), repSaving = ref(false);
const form = reactive({orderReference:"",supplierName:"Taobao",supplierOrderRef:"",purchaseDate:new Date().toISOString().slice(0,10),currency:"CNY",originalAmount:0,amountMyr:0,paymentFeeMyr:0,paymentChannel:"TNG",invoiceRef:"",receiptUrl:"",notes:"",isTaxDeductible:true,paidBy:"OWNER" as FundingSource,bankAccountId:""});
const safeFeeMyr = computed(() => Math.max(0, Number(form.paymentFeeMyr) || 0));
const totalPaidMyr = computed(() => Math.max(0, Number(form.amountMyr) || 0));
const productAmountMyr = computed(() => Math.round((totalPaidMyr.value - safeFeeMyr.value) * 100) / 100);
const effectiveRate = computed(() => form.currency === "MYR"
  ? 1
  : Number(form.originalAmount) > 0 ? productAmountMyr.value / Number(form.originalAmount) : 0);
const rep = reactive({purchaseId:"",orderNo:"",outstanding:0,bankAccountId:"",amountMyr:0,reimbursementDate:new Date().toISOString().slice(0,10),reference:""});
async function load() {
  loading.value=true;
  try {
    const [p,a]=await Promise.all([runTelefunc(()=>onListPersonalPurchases()),runTelefunc(()=>onListAcctAccounts())]);
    purchases.value=p.items as Purchase[];
    const accountItems = a.items as AccountRow[];
    banks.value=accountItems.filter(x=>x.accountType==="BANK"&&x.isActive).map(x=>({accountId:x.accountId,accountName:x.accountName}));
    const clearing = accountItems.find(x=>x.accountId==="SYS-OWNER-CLEARING");
    clearingBalance.value = clearing ? Number(clearing.balanceMyr || 0) : 0;
  } catch(e) { toast.error(userErrorMessage(e,"读取个人垫付记录失败")); }
  finally { loading.value=false; }
}
async function create() {
  if(!form.orderReference.trim()||!form.supplierName.trim()){toast.error("请填写顾客订单号及供应商");return;}
  if(!Number.isFinite(Number(form.originalAmount))||Number(form.originalAmount)<=0){toast.error("请填写有效的原币商品金额");return;}
  if(!Number.isFinite(totalPaidMyr.value)||totalPaidMyr.value<=0||safeFeeMyr.value<0||productAmountMyr.value<=0){toast.error("MYR 实际扣款必须大于手续费，且商品成本必须大于 0");return;}
  if(form.currency==="MYR"&&Math.abs(productAmountMyr.value-Number(form.originalAmount))>0.01){toast.error("MYR 商品金额必须等于扣除手续费后的商品成本");return;}
  if(form.paidBy==="BUSINESS"&&!form.bankAccountId){toast.error("公司银行直接付款必须选择实际扣款账户");return;}
  saving.value=true;
  try {
    const fundingSource = form.paidBy;
    await runTelefunc(()=>onCreatePersonalPurchase({
      ...form,
      orderReference:form.orderReference.trim(),
      amountMyr:totalPaidMyr.value,
      paymentFeeMyr:safeFeeMyr.value,
      supplierOrderRef:form.supplierOrderRef||undefined,
      paymentChannel:form.paymentChannel||undefined,
      invoiceRef:form.invoiceRef||undefined,
      receiptUrl:form.receiptUrl||undefined,
      notes:form.notes||undefined,
      paidBy:form.paidBy,
      bankAccountId:form.paidBy==="BUSINESS"?form.bankAccountId:undefined,
    }));
    toast.success(fundingSource==="OWNER"
      ? "个人垫付采购已入账：已计入 Owner Current，可按实际付款申请报销"
      : fundingSource==="OWNER_CLEARING"
        ? "采购已从 Owner Clearing 扣账：已计入 COGS，不会形成新的老板垫款"
        : fundingSource==="OWNER_CAPITAL"
          ? "采购已作为老板资本投入记账：已计入 COGS，不形成 Owner Advance 欠款"
          : "采购已从所选公司银行账户扣账：已计入 COGS");
    form.orderReference="";form.originalAmount=0;form.amountMyr=0;form.paymentFeeMyr=0;form.invoiceRef="";form.supplierOrderRef="";
    await load();
  } catch(e) { toast.error(userErrorMessage(e,"记录个人采购失败")); }
  finally { saving.value=false; }
}
function fundingLabel(value: FundingSource) {
  if (value === "OWNER_CLEARING") return "Owner Clearing（公司资金）";
  if (value === "OWNER_CAPITAL") return "老板永久投入资本";
  if (value === "BUSINESS") return "公司银行";
  return "老板个人垫付";
}
function selectReimbursement(p:Purchase) {
  rep.purchaseId=p.purchaseId;rep.orderNo=p.orderNo;rep.outstanding=Math.max(0,Number(p.amountMyr)-Number(p.reimbursementMyr));rep.amountMyr=rep.outstanding;rep.bankAccountId=banks.value[0]?.accountId??"";
}
async function reimburse() {
  if(!rep.purchaseId||!rep.bankAccountId){toast.error("请选择公司付款银行账户");return;}
  repSaving.value=true;
  try {
    await runTelefunc(()=>onReimbursePersonalPurchase({purchaseId:rep.purchaseId,bankAccountId:rep.bankAccountId,amountMyr:Number(rep.amountMyr),reimbursementDate:rep.reimbursementDate,reference:rep.reference||undefined}));
    toast.success("报销已记录；不会再次计入经营费用");rep.purchaseId="";await load();
  } catch(e) { toast.error(userErrorMessage(e,"报销失败")); }
  finally { repSaving.value=false; }
}
onMounted(load);
</script>
