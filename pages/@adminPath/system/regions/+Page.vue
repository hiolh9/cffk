<template>
  <section class="flex w-full flex-col gap-6">
    <AdminPageHeader />
    <div class="rounded-xl border bg-card p-4 text-sm text-muted-foreground">
      <p class="font-medium text-foreground">区域 / 币种 / 支付方式</p>
      <p class="mt-2">
        前台币种下拉由「启用展示币种」控制（JSON 字段 enabledCurrencies）。
        各区域 displayCurrency / allowedCurrencies 决定 IP 默认币种。
        未单独配置的国家走 REST（默认 USD）。
      </p>
      <p class="mt-2">
        区域价：在商品编辑每个 SKU 填写 USD/SGD/AUD 标价；只有切换币种没有区域价时仍显示 MYR。
      </p>
    </div>

    <div class="rounded-xl border bg-card p-4">
      <h2 class="text-sm font-semibold text-foreground">启用展示币种（前台下拉）</h2>
      <p class="mt-1 text-xs text-muted-foreground">取消勾选后前台不再出现该币种。MYR 建议保留。</p>
      <div class="mt-3 flex flex-wrap gap-3">
        <label v-for="code in allCurrencies" :key="code" class="flex items-center gap-2 text-sm">
          <input v-model="enabledSelected" type="checkbox" :value="code" class="size-4" />
          {{ code }}
        </label>
      </div>
      <p class="mt-3 text-xs text-muted-foreground">币种和支付手续费会在点击页面上方的「保存」时一并保存。</p>
    </div>

    <div class="rounded-xl border bg-card p-4">
      <div class="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 class="text-sm font-semibold text-foreground">支付方式手续费（顾客承担 / 商户承担）</h2>
          <p class="mt-1 max-w-3xl text-xs text-muted-foreground">
            可分别设置每种支付方式的百分比、固定金额，或两者同时收取。顾客承担的费用会在结账、发票、收据和订单邮件中单独显示。默认不加价。
          </p>
        </div>
        <Button size="sm" type="button" variant="secondary" :disabled="loading || saving" @click="syncPaymentMethodsFromJson">
          从下方 JSON 重新读取设置
        </Button>
      </div>

      <div v-if="!paymentMethods.length" class="mt-4 rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
        尚无支付方式配置。请从下方 JSON 读取或恢复默认配置。
      </div>

      <div v-for="method in paymentMethods" :key="method.key" class="mt-3 rounded-lg border p-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <label class="flex items-center gap-2 text-sm font-medium">
            <input v-model="method.enabled" type="checkbox" class="size-4" />
            {{ method.label }}
          </label>
          <span class="text-xs text-muted-foreground">{{ method.chargeCurrency }} · {{ method.key }}</span>
        </div>
        <div class="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label class="grid gap-1 text-xs text-muted-foreground">
            手续费由谁承担
            <select
              v-model="method.feeBearer"
              class="h-9 rounded-md border bg-background px-2 text-sm text-foreground"
              @change="onFeeBearerChange(method)"
            >
              <option value="CUSTOMER">顾客承担（账单单独列出）</option>
              <option value="MERCHANT">商户承担（不向顾客加价）</option>
            </select>
          </label>
          <label class="grid gap-1 text-xs text-muted-foreground">
            收费方式
            <select v-model="method.pricingMode" class="h-9 rounded-md border bg-background px-2 text-sm text-foreground">
              <option value="PASS_THROUGH">不额外收费</option>
              <option value="ADD_PERCENT">百分比</option>
              <option value="ADD_FIXED">固定金额</option>
              <option value="ADD_PERCENT_FIXED">百分比 + 固定金额</option>
            </select>
          </label>
          <label v-if="method.pricingMode === 'ADD_PERCENT' || method.pricingMode === 'ADD_PERCENT_FIXED'" class="grid gap-1 text-xs text-muted-foreground">
            百分比（%）
            <input
              type="number"
              min="0"
              max="500"
              step="0.01"
              :value="((method.percentBps || 0) / 100).toFixed(2)"
              class="h-9 rounded-md border bg-background px-2 text-sm text-foreground"
              @input="setPercent(method, $event)"
            />
          </label>
          <label v-if="method.pricingMode === 'ADD_FIXED' || method.pricingMode === 'ADD_PERCENT_FIXED'" class="grid gap-1 text-xs text-muted-foreground">
            固定金额（{{ method.chargeCurrency }}）
            <input
              type="number"
              min="0"
              step="0.01"
              :value="((method.fixedMinor || 0) / (10 ** CURRENCY_META[method.chargeCurrency].decimals)).toFixed(CURRENCY_META[method.chargeCurrency].decimals)"
              class="h-9 rounded-md border bg-background px-2 text-sm text-foreground"
              @input="setFixedAmount(method, $event)"
            />
          </label>
        </div>
        <p v-if="isMalaysiaCardMethod(method)" class="mt-2 text-xs text-amber-600">
          马来西亚银行卡支付不可向顾客转嫁卡手续费；此方式只能由商户承担。
        </p>
        <p v-else-if="method.feeBearer === 'CUSTOMER' && method.pricingMode !== 'PASS_THROUGH'" class="mt-2 text-xs text-muted-foreground">
          顾客付款前会看到这笔费用，订单发票、收据 PDF 和邮件也会分别列出。
        </p>
      </div>

      <p class="mt-3 text-xs text-muted-foreground">
        注意：请先确认 HitPay 商户协议及对应支付网络允许该支付方式收取附加费。不要同时在 HitPay Dashboard 和本系统对同一方式重复开启 Pass-the-Fees。
      </p>
    </div>

    <div class="flex flex-wrap gap-2">
      <Button type="button" variant="outline" :disabled="loading" @click="load">重新加载</Button>
      <Button type="button" variant="outline" :disabled="loading" @click="resetDefaults">恢复默认配置</Button>
      <Button type="button" :disabled="loading || saving" @click="save">{{ saving ? "保存中…" : "保存" }}</Button>
    </div>

    <p v-if="error" class="text-sm text-destructive">{{ error }}</p>
    <p v-if="ok" class="text-sm text-green-600">已保存</p>

    <label class="grid gap-2 text-sm font-medium">
      regionsConfigJson
      <textarea
        v-model="jsonText"
        rows="24"
        class="w-full rounded-lg border bg-background p-3 font-mono text-xs leading-5"
        spellcheck="false"
      />
    </label>
  </section>
</template>

<script setup lang="ts">
import { onMounted, ref } from "vue";
import AdminPageHeader from "@/components/admin/AdminPageHeader.vue";
import { Button } from "@/components/ui/button";
import { runTelefunc, userErrorMessage } from "@/lib/telefunc-client";
import { CURRENCY_META, STORE_CURRENCIES, type StoreCurrency } from "@/lib/currency";
import { DEFAULT_REGIONS_CHECKOUT_CONFIG, parseRegionsCheckoutConfig, type PaymentMethodQuoteConfig } from "@/lib/region/config";
import { onGetRegionsConfig, onResetRegionsConfig, onSaveRegionsConfig } from "@/server/region/admin.telefunc";

const loading = ref(false);
const saving = ref(false);
const error = ref<string | null>(null);
const ok = ref(false);
const jsonText = ref(JSON.stringify(DEFAULT_REGIONS_CHECKOUT_CONFIG, null, 2));
const allCurrencies = STORE_CURRENCIES as readonly StoreCurrency[];
const enabledSelected = ref<StoreCurrency[]>([...(DEFAULT_REGIONS_CHECKOUT_CONFIG.enabledCurrencies || ["MYR", "SGD", "AUD", "USD"])]);
const paymentMethods = ref<PaymentMethodQuoteConfig[]>(structuredClone(DEFAULT_REGIONS_CHECKOUT_CONFIG.paymentMethods));

function syncEnabledFromJson() {
  try {
    const parsed = parseRegionsCheckoutConfig(jsonText.value);
    enabledSelected.value = [...(parsed.enabledCurrencies || [])];
  } catch {
    /* ignore */
  }
}

function syncPaymentMethodsFromJson() {
  try {
    const parsed = parseRegionsCheckoutConfig(jsonText.value);
    paymentMethods.value = structuredClone(parsed.paymentMethods);
    syncEnabledFromJson();
    error.value = null;
    ok.value = false;
  } catch {
    error.value = "JSON 格式错误，无法读取支付方式";
  }
}

function applyFormToJson() {
  try {
    const parsed = JSON.parse(jsonText.value) as Record<string, unknown>;
    const list = enabledSelected.value.filter(Boolean);
    parsed.enabledCurrencies = list.length ? list : ["MYR"];
    parsed.paymentMethods = paymentMethods.value.map((method) => ({ ...method }));
    jsonText.value = JSON.stringify(parsed, null, 2);
    ok.value = false;
  } catch {
    error.value = "JSON 格式错误，无法写入设置";
    throw new Error("REGION_CONFIG_JSON_INVALID");
  }
}

function setPercent(method: PaymentMethodQuoteConfig, event: Event) {
  const value = Number((event.target as HTMLInputElement).value);
  method.percentBps = Number.isFinite(value) ? Math.max(0, Math.min(50_000, Math.round(value * 100))) : 0;
}

function setFixedAmount(method: PaymentMethodQuoteConfig, event: Event) {
  const value = Number((event.target as HTMLInputElement).value);
  const decimals = CURRENCY_META[method.chargeCurrency].decimals;
  method.fixedMinor = Number.isFinite(value) ? Math.max(0, Math.round(value * (10 ** decimals))) : 0;
}

function isMalaysiaCardMethod(method: PaymentMethodQuoteConfig) {
  if (!method.key.toLowerCase().includes("card")) return false;
  try {
    const malaysia = parseRegionsCheckoutConfig(jsonText.value).regions.find((region) => region.code === "MY");
    return Boolean(malaysia?.paymentMethodKeys.includes(method.key))
      && (!method.regionCodes?.length || method.regionCodes.includes("MY"));
  } catch {
    return false;
  }
}

function onFeeBearerChange(method: PaymentMethodQuoteConfig) {
  if (isMalaysiaCardMethod(method) && method.feeBearer === "CUSTOMER") {
    method.feeBearer = "MERCHANT";
    method.pricingMode = "PASS_THROUGH";
    method.percentBps = 0;
    method.fixedMinor = 0;
    error.value = "马来西亚银行卡手续费不能转嫁给顾客，已自动改为商户承担";
  }
  ok.value = false;
}

async function load() {
  loading.value = true;
  error.value = null;
  ok.value = false;
  try {
    const data = await runTelefunc(() => onGetRegionsConfig(), { notifyError: false });
    jsonText.value = JSON.stringify(data.config, null, 2);
    paymentMethods.value = structuredClone(data.config.paymentMethods);
    syncEnabledFromJson();
  } catch (e) {
    error.value = userErrorMessage(e);
  } finally {
    loading.value = false;
  }
}

async function save() {
  saving.value = true;
  error.value = null;
  ok.value = false;
  try {
    applyFormToJson();
    const parsed = JSON.parse(jsonText.value) as unknown;
    const config = parseRegionsCheckoutConfig(JSON.stringify(parsed));
    await runTelefunc(() => onSaveRegionsConfig({ config }), { successMessage: "区域配置已保存" });
    jsonText.value = JSON.stringify(config, null, 2);
    paymentMethods.value = structuredClone(config.paymentMethods);
    syncEnabledFromJson();
    ok.value = true;
  } catch (e) {
    error.value = e instanceof SyntaxError ? "JSON 格式错误" : userErrorMessage(e);
  } finally {
    saving.value = false;
  }
}

async function resetDefaults() {
  saving.value = true;
  error.value = null;
  try {
    const data = await runTelefunc(() => onResetRegionsConfig(), { successMessage: "已恢复默认" });
    jsonText.value = JSON.stringify(data.config, null, 2);
    paymentMethods.value = structuredClone(data.config.paymentMethods);
    syncEnabledFromJson();
    ok.value = true;
  } catch (e) {
    error.value = userErrorMessage(e);
  } finally {
    saving.value = false;
  }
}

onMounted(load);
</script>
