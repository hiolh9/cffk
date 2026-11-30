<template>
  <section class="rounded-xl border bg-card p-4 space-y-3">
    <div>
      <h2 class="text-sm font-semibold">淘宝个人垫付采购与报销</h2>
      <p class="text-xs text-muted-foreground">录入后自动计入订单 COGS 和 Owner Current Account；报销只冲减 Owner Current Account，不会重复计入费用。</p>
    </div>
    <div class="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
      <input v-model="form.orderReference" class="h-9 rounded-md border bg-background px-2 text-sm" placeholder="顾客订单号 / Invoice No." />
      <input v-model="form.supplierName" class="h-9 rounded-md border bg-background px-2 text-sm" placeholder="供应商" />
      <input v-model="form.supplierOrderRef" class="h-9 rounded-md border bg-background px-2 text-sm" placeholder="淘宝订单编号" />
      <input v-model="form.purchaseDate" type="date" class="h-9 rounded-md border bg-background px-2 text-sm" />
      <select v-model="form.currency" class="h-9 rounded-md border bg-background px-2 text-sm"><option>CNY</option><option>MYR</option><option>USD</option></select>
      <input v-model.number="form.originalAmount" type="number" min="0.01" step="0.01" class="h-9 rounded-md border bg-background px-2 text-sm" placeholder="原币金额" />
      <input v-model.number="form.exchangeRateToMyr" type="number" min="0.000001" step="0.000001" class="h-9 rounded-md border bg-background px-2 text-sm" placeholder="汇率：1 原币 = MYR" />
      <input v-model.number="form.amountMyr" type="number" min="0.01" step="0.01" class="h-9 rounded-md border bg-background px-2 text-sm" placeholder="实际 MYR 扣款" />
      <input v-model="form.paymentChannel" class="h-9 rounded-md border bg-background px-2 text-sm" placeholder="个人付款渠道，例如 TNG" />
      <input v-model="form.invoiceRef" class="h-9 rounded-md border bg-background px-2 text-sm" placeholder="凭证编号" />
      <input v-model="form.receiptUrl" class="h-9 rounded-md border bg-background px-2 text-sm" placeholder="凭证链接（可选）" />
      <input v-model="form.notes" class="h-9 rounded-md border bg-background px-2 text-sm" placeholder="备注" />
    </div>
    <label class="flex items-center gap-2 text-xs"><input v-model="form.isTaxDeductible" type="checkbox" /> 标记为可抵税（需保留业务凭证）</label>
    <div class="flex gap-2"><Button size="sm" :disabled="saving" @click="create">{{ saving ? "保存中..." : "记录个人垫付采购" }}</Button><Button size="sm" variant="outline" :disabled="loading" @click="load">刷新</Button></div>
    <div class="overflow-x-auto border-t pt-2">
      <table class="w-full text-xs">
        <thead class="text-left text-muted-foreground"><tr><th class="py-2">订单</th><th>供应商</th><th>原币</th><th>MYR</th><th>已报销</th><th>待报销</th><th></th></tr></thead>
        <tbody>
          <tr v-for="p in purchases" :key="p.purchaseId" class="border-t"><td class="py-2">{{ p.orderNo }}<div>{{ p.purchaseDate.slice(0,10) }}</div></td><td>{{ p.supplierName }}</td><td>{{ p.currency }} {{ Number(p.originalAmount).toFixed(2) }}</td><td>RM {{ Number(p.amountMyr).toFixed(2) }}</td><td>RM {{ Number(p.reimbursementMyr).toFixed(2) }}</td><td>RM {{ Math.max(0,Number(p.amountMyr)-Number(p.reimbursementMyr)).toFixed(2) }}</td><td><Button v-if="Number(p.amountMyr)-Number(p.reimbursementMyr)>0.009" size="sm" variant="outline" @click="selectReimbursement(p)">报销</Button><span v-else>已结清</span></td></tr>
          <tr v-if="!purchases.length"><td colspan="7" class="py-4 text-center text-muted-foreground">暂无个人垫付记录</td></tr>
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
import { onMounted, reactive, ref } from "vue";
import { toast } from "vue-sonner";
import { Button } from "@/components/ui/button";
import { runTelefunc, userErrorMessage } from "@/lib/telefunc-client";
import { onListAcctAccounts, onListPersonalPurchases, onCreatePersonalPurchase, onReimbursePersonalPurchase } from "@/server/accounting/settlement.admin.telefunc";

type Purchase = { purchaseId:string; orderNo:string; supplierName:string; purchaseDate:string; currency:string; originalAmount:number; amountMyr:number; reimbursementMyr:number };
const purchases = ref<Purchase[]>([]);
const banks = ref<Array<{accountId:string;accountName:string}>>([]);
const loading = ref(false), saving = ref(false), repSaving = ref(false);
const form = reactive({orderReference:"",supplierName:"Taobao",supplierOrderRef:"",purchaseDate:new Date().toISOString().slice(0,10),currency:"CNY",originalAmount:0,exchangeRateToMyr:0,amountMyr:0,paymentChannel:"TNG",invoiceRef:"",receiptUrl:"",notes:"",isTaxDeductible:true});
const rep = reactive({purchaseId:"",orderNo:"",outstanding:0,bankAccountId:"",amountMyr:0,reimbursementDate:new Date().toISOString().slice(0,10),reference:""});
async function load() {
  loading.value=true;
  try {
    const [p,a]=await Promise.all([runTelefunc(()=>onListPersonalPurchases()),runTelefunc(()=>onListAcctAccounts())]);
    purchases.value=p.items as Purchase[];
    banks.value=a.items.filter((x:{accountType:string;isActive:boolean})=>x.accountType==="BANK"&&x.isActive).map((x:{accountId:string;accountName:string})=>({accountId:x.accountId,accountName:x.accountName}));
  } catch(e) { toast.error(userErrorMessage(e,"读取个人垫付记录失败")); }
  finally { loading.value=false; }
}
async function create() {
  if(!form.orderReference.trim()||!form.supplierName.trim()){toast.error("请填写顾客订单号及供应商");return;}
  saving.value=true;
  try {
    await runTelefunc(()=>onCreatePersonalPurchase({...form,orderReference:form.orderReference.trim(),supplierOrderRef:form.supplierOrderRef||undefined,paymentChannel:form.paymentChannel||undefined,invoiceRef:form.invoiceRef||undefined,receiptUrl:form.receiptUrl||undefined,notes:form.notes||undefined}));
    toast.success("个人垫付采购已入账，并更新订单 COGS");
    form.orderReference="";form.originalAmount=0;form.amountMyr=0;form.invoiceRef="";form.supplierOrderRef="";
    await load();
  } catch(e) { toast.error(userErrorMessage(e,"记录个人采购失败")); }
  finally { saving.value=false; }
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
