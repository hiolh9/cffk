<template>
  <section class="flex w-full flex-col gap-6">
    <Alert v-if="loadError" variant="destructive">
      <AlertTitle>商品资料加载失败，暂时不能保存</AlertTitle>
      <AlertDescription>{{ loadError }}</AlertDescription>
      <Button type="button" variant="outline" size="sm" :disabled="loading" @click="load">
        {{ loading ? "重新加载中..." : "重新加载" }}
      </Button>
    </Alert>
    <Alert v-if="taxLoadError" variant="destructive">
      <AlertTitle>税务关联未能加载</AlertTitle>
      <AlertDescription>本次保存会保留数据库中现有的税务关联，不会将其清空。{{ taxLoadError }}</AlertDescription>
    </Alert>
    <AdminPageHeader>
      <template #actions>
        <div class="flex items-center gap-2">
          <Button variant="outline" :disabled="saving" @click="goBack">返回商品列表</Button>
          <Button type="submit" form="product-editor-form" :disabled="saving || loading || Boolean(loadError) || skuSaving">
            {{ saving ? "保存中..." : loading ? "加载中..." : loadError ? "加载失败" : editing ? "保存商品" : "创建商品" }}
          </Button>
        </div>
      </template>
    </AdminPageHeader>

    <form id="product-editor-form" class="border-t" novalidate @submit.prevent="submit">
      <div class="grid gap-8 px-6 py-6 lg:grid-cols-[minmax(0,3fr)_minmax(20rem,1fr)]">
        <FieldGroup class="gap-6">
          <FieldSet class="gap-4">
            <FieldLegend><span class="text-destructive">*</span> 商品名称</FieldLegend>
            <VeeField v-slot="{ componentField, errors }" name="name">
              <Field :data-invalid="errors.length > 0">
                <Input id="product-name" v-bind="componentField" placeholder="例如：Pro 会员月卡" aria-label="商品名称" :aria-invalid="errors.length > 0" />
                <FieldError v-if="errors.length" :errors="errors" />
              </Field>
            </VeeField>
          </FieldSet>
          <FieldSeparator />
          <FieldSet class="gap-4">
            <FieldLegend><span class="text-destructive">*</span> 商品详情</FieldLegend>
            <VeeField v-slot="{ errors }" name="description">
              <Field :data-invalid="errors.length > 0">
                <ProductRichTextEditor :model-value="values.description" @update:model-value="setFieldValue('description', $event)" />
                <FieldError v-if="errors.length" :errors="errors" />
              </Field>
            </VeeField>
          </FieldSet>
          <FieldSeparator />
          <FieldSet class="gap-4">
            <FieldLegend>English content（/en 路由）</FieldLegend>
            <FieldDescription>可选。填写后在英文路径 /en/product/... 优先展示；留空则回退到上方默认内容。</FieldDescription>
            <VeeField v-slot="{ componentField }" name="nameEn">
              <Field>
                <FieldLabel for="product-name-en">英文名称</FieldLabel>
                <Input id="product-name-en" v-bind="componentField" placeholder="e.g. Pro Membership Monthly" />
              </Field>
            </VeeField>
            <VeeField v-slot="{ componentField }" name="subtitleEn">
              <Field>
                <FieldLabel for="product-subtitle-en">英文副标题</FieldLabel>
                <Input id="product-subtitle-en" v-bind="componentField" placeholder="Short English summary" />
              </Field>
            </VeeField>
            <VeeField v-slot="{ errors }" name="descriptionEn">
              <Field :data-invalid="errors.length > 0">
                <FieldLabel>英文正文</FieldLabel>
                <ProductRichTextEditor :model-value="values.descriptionEn || ''" @update:model-value="setFieldValue('descriptionEn', $event)" />
                <FieldError v-if="errors.length" :errors="errors" />
              </Field>
            </VeeField>
          </FieldSet>
          <FieldSeparator />
          <FieldSet class="gap-4">
            <FieldLegend>购买须知</FieldLegend>
            <VeeField v-slot="{ componentField }" name="purchaseNote">
              <Field>
                <Textarea v-bind="componentField" rows="3" placeholder="例如：虚拟商品售出后不支持退款" aria-label="购买须知" />
              </Field>
            </VeeField>
          </FieldSet>
          <VeeField v-slot="{ value, handleChange }" name="buyerFormJson">
            <BuyerFormEditor :model-value="value || ''" @update:model-value="handleChange" />
          </VeeField>
          <FieldSeparator />
                  <FieldSet class="gap-3">
            <FieldLegend>涉及税种</FieldLegend>
            <FieldDescription>勾选后，订单支付成功会生成未报税务义务；不选则不产生。</FieldDescription>
            <div v-if="taxTypeOptions.length" class="flex flex-col gap-2">
              <label
                v-for="t in taxTypeOptions"
                :key="t.id"
                class="flex items-center gap-2 text-sm"
              >
                <input
                  type="checkbox"
                  class="size-4"
                  :checked="selectedTaxTypeIds.includes(t.id)"
                  @change="toggleTaxType(t.id, ($event.target as HTMLInputElement).checked)"
                />
                <span>{{ t.code }} · {{ t.name }}（默认 {{ t.defaultRatePercent }}%）</span>
              </label>
            </div>
            <p v-else class="text-sm text-muted-foreground">暂无启用税种，请先到「税务中心」创建。</p>
          </FieldSet>
          <FieldSet v-if="isSupplierProduct" class="gap-2">
            <FieldLegend>履约方式</FieldLegend>
            <FieldDescription>供应商履约。供应商绑定由供应商管理模块维护。</FieldDescription>
          </FieldSet>
          <FieldSet v-else class="gap-4">
            <FieldLegend><span class="text-destructive">*</span> 发货方式</FieldLegend>
            <FieldDescription>
              {{ editing ? "商品创建后不能修改发货方式。" : "一个商品统一使用一种发货方式。" }}
            </FieldDescription>
            <RadioGroup
              :model-value="deliveryType"
              class="grid gap-3 md:grid-cols-2 xl:grid-cols-4"
              :disabled="editing || saving || skuSaving || deliveryChanging"
              @update:model-value="changeDeliveryType"
            >
              <label
                v-for="option in deliveryOptions"
                :key="option.value"
                class="flex cursor-pointer gap-3 rounded-md border p-3 transition-colors hover:bg-muted/50 has-data-[state=checked]:border-primary has-data-[state=checked]:bg-primary/5"
              >
                <RadioGroupItem :value="option.value" class="mt-1" />
                <span class="grid gap-1">
                  <span class="text-sm font-medium">{{ option.label }}</span>
                  <span class="text-xs text-muted-foreground">{{ option.description }}</span>
                </span>
              </label>
            </RadioGroup>
          </FieldSet>
          <FieldSeparator />
          <FieldSet class="gap-4">
            <div class="flex items-center justify-between gap-3">
              <FieldLegend>SKU 与价格</FieldLegend>
              <Button v-if="!isSupplierProduct" type="button" variant="outline" size="sm" :disabled="saving || skuSaving" @click="addSku">添加 SKU</Button>
            </div>
            <div class="overflow-x-auto rounded-lg border">
              <table v-if="skuDrafts.length" class="w-full text-sm">
                <thead class="border-b bg-muted/40 text-left">
                  <tr>
                    <th class="p-3">SKU 名称</th>
                    <th class="p-3 min-w-56">价格（MYR 主价 + 区域价）</th>
                    <th class="p-3">购买范围</th>
                    <th class="p-3">库存/内容</th>
                    <th class="p-3">状态</th>
                    <th class="p-3">操作</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="sku in skuDrafts" :key="sku.id ?? sku.clientKey" class="border-b last:border-0">
                    <td class="p-3"><Input v-model="sku.name" /></td>
                    <td class="p-3">
                      <div class="flex min-w-52 flex-col gap-1.5">
                        <div class="flex items-center gap-2">
                          <span class="w-10 shrink-0 text-xs text-muted-foreground">MYR</span>
                          <Input v-model="sku.price" inputmode="decimal" placeholder="主价" />
                        </div>
                        <div class="flex items-center gap-2">
                          <span class="w-10 shrink-0 text-xs text-muted-foreground">USD</span>
                          <Input v-model="sku.regionalPrices.USD" inputmode="decimal" placeholder="可选" />
                        </div>
                        <div class="flex items-center gap-2">
                          <span class="w-10 shrink-0 text-xs text-muted-foreground">SGD</span>
                          <Input v-model="sku.regionalPrices.SGD" inputmode="decimal" placeholder="可选" />
                        </div>
                        <div class="flex items-center gap-2">
                          <span class="w-10 shrink-0 text-xs text-muted-foreground">AUD</span>
                          <Input v-model="sku.regionalPrices.AUD" inputmode="decimal" placeholder="可选" />
                        </div>
                        <div class="flex items-center gap-2">
                          <span class="w-10 shrink-0 text-xs text-muted-foreground">JPY</span>
                          <Input v-model="sku.regionalPrices.JPY" inputmode="numeric" placeholder="整日元" />
                        </div>
                      </div>
                    </td>
                    <td class="p-3">
                      <div v-if="!isSupplierProduct" class="flex min-w-36 items-center gap-2">
                        <Input v-model.number="sku.minBuy" type="number" min="1" :disabled="deliveryType === 'FIXED_CARD'" />
                        <span>-</span>
                        <Input v-model.number="sku.maxBuy" type="number" min="1" :disabled="deliveryType === 'FIXED_CARD'" />
                      </div>
                      <span v-else class="text-muted-foreground">供应商配置</span>
                    </td>
                    <td class="min-w-52 p-3">
                      <span v-if="isSupplierProduct" class="text-muted-foreground">供应商履约</span>
                      <Input
                        v-else-if="deliveryType === 'MANUAL' || deliveryType === 'EXPRESS'"
                        :model-value="sku.physicalStock ?? 0"
                        type="number"
                        min="0"
                        @update:model-value="sku.physicalStock = Number($event)"
                      />
                      <Textarea v-else-if="deliveryType === 'FIXED_CARD'" v-model="sku.fixedDeliveryContent" rows="1" />
                      <span v-else class="text-muted-foreground">卡密库存</span>
                    </td>
                    <td class="p-3">
                      <Select v-model="sku.status">
                        <SelectTrigger class="min-w-24"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="ACTIVE">启用</SelectItem>
                          <SelectItem value="INACTIVE">停用</SelectItem>
                        </SelectContent>
                      </Select>
                    </td>
                    <td class="whitespace-nowrap p-3">
                      <div class="flex gap-2">
                        <Button
  v-if="editing && sku.id"
  type="button"
  size="sm"
  variant="outline"
  :disabled="skuSaving || skuBuyerFormSaving"
  @click="openSkuBuyerForm(sku)"
>
  资料字段
</Button>
                        <Button v-if="editing && !isSupplierProduct" type="button" size="sm" :disabled="skuSaving" @click="saveSku(sku)">{{ sku.id ? '保存' : '创建' }}</Button>
                        <Button v-if="editing && sku.id && !isSupplierProduct" type="button" size="sm" variant="destructive" :disabled="skuSaving" @click="removeSku(sku)">删除</Button>
                        <Button v-if="!sku.id && !isSupplierProduct" type="button" size="sm" variant="ghost" :disabled="skuSaving" @click="discardSku(sku)">移除</Button>
                      </div>
                    </td>
                  </tr>
                </tbody>
              </table>
              <p v-else class="p-4 text-sm text-muted-foreground">暂无 SKU，请点击「添加 SKU」。</p>
            </div>
          </FieldSet>
        </FieldGroup>

        <aside class="lg:border-l lg:pl-8">
          <FieldGroup class="gap-6">
            <FieldSet class="gap-4">
              <FieldLegend>商品分类</FieldLegend>
              <VeeField v-slot="{ errors }" name="categoryId">
                <Field :data-invalid="errors.length > 0">
                  <FieldLabel for="product-category"><span class="text-destructive">*</span> 分类</FieldLabel>
                  <Select :model-value="String(values.categoryId || '')" @update:model-value="setFieldValue('categoryId', Number($event))">
                    <SelectTrigger id="product-category" :aria-invalid="errors.length > 0"><SelectValue placeholder="选择分类" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem v-for="item in activeCategories" :key="item.id" :value="String(item.id)">{{ item.name }}</SelectItem>
                    </SelectContent>
                  </Select>
                  <FieldError v-if="errors.length" :errors="errors" />
                </Field>
              </VeeField>
              <VeeField v-slot="{ componentField, errors }" name="sort">
                <Field :data-invalid="errors.length > 0">
                  <FieldLabel>商品排序</FieldLabel>
                  <Input v-bind="componentField" type="number" min="0" :aria-invalid="errors.length > 0" />
                  <FieldError v-if="errors.length" :errors="errors" />
                </Field>
              </VeeField>
            </FieldSet>
            <FieldSeparator />
            <FieldSet class="gap-4">
              <FieldLegend>SEO</FieldLegend>
              <VeeField v-slot="{ componentField, errors }" name="slug">
                <Field :data-invalid="errors.length > 0">
                  <FieldLabel for="product-slug">Slug</FieldLabel>
                  <Input id="product-slug" v-bind="componentField" placeholder="留空则自动生成" :aria-invalid="errors.length > 0" @update:model-value="onSlug" />
                  <FieldDescription>前台路径：/product/{{ values.slug || "slug" }}</FieldDescription>
                  <FieldError v-if="errors.length" :errors="errors" />
                </Field>
              </VeeField>
              <VeeField v-slot="{ componentField }" name="subtitle">
                <Field>
                  <FieldLabel for="product-subtitle">副标题</FieldLabel>
                  <Input id="product-subtitle" v-bind="componentField" placeholder="用于 SEO 摘要" />
                </Field>
              </VeeField>
            </FieldSet>
            <ProductSeoFields />
            <FieldSeparator />
            <FieldSet class="gap-4">
              <FieldLegend>商品封面</FieldLegend>
              <VeeField v-slot="{ componentField }" name="coverImage">
                <Field>
                  <FieldLabel for="product-cover">封面 URL</FieldLabel>
                  <div class="grid gap-2">
                    <Input id="product-cover" v-bind="componentField" placeholder="/media/proxy/... 或外部图片 URL" />
                    <Button type="button" variant="outline" @click="mediaPickerOpen = true">从媒体库选择</Button>
                  </div>
                  <img v-if="values.coverImage" :src="values.coverImage" alt="商品封面预览" class="aspect-video w-full rounded-md border object-cover" />
                </Field>
              </VeeField>
            </FieldSet>
            <FieldSeparator />
            <FieldSet class="gap-4">
              <FieldLegend>发布设置</FieldLegend>
              <VeeField name="status">
                <Field>
                  <FieldLabel>状态</FieldLabel>
                  <Select v-model="status">
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="DRAFT">草稿</SelectItem>
                      <SelectItem value="ACTIVE">上架</SelectItem>
                      <SelectItem value="INACTIVE">下架</SelectItem>
                    </SelectContent>
                  </Select>
                </Field>
              </VeeField>
              <VeeField name="taxCategory">
                <Field>
                  <FieldLabel>税务分类（SST）</FieldLabel>
                  <Select v-model="taxCategory">
                    <SelectTrigger class="w-full">
                      <SelectValue placeholder="选择税务分类" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="Digital_Goods">Digital_Goods（数字商品）</SelectItem>
                      <SelectItem value="Digital_Service">Digital_Service（数字服务）</SelectItem>
                    </SelectContent>
                  </Select>
                  <FieldDescription>钻石等选 Goods；软件会员选 Service。仅影响马来西亚 SST 口径。</FieldDescription>
                </Field>
              </VeeField>
            </FieldSet>
          </FieldGroup>
        </aside>
      </div>

      <div class="flex items-center justify-end gap-2 border-t px-6 py-4">
        <Button type="button" variant="outline" :disabled="saving || loading" @click="goBack">取消</Button>
        <Button type="submit" :disabled="saving || loading">
          {{ saving ? "保存中..." : loading ? "加载中..." : editing ? "保存商品" : "创建商品" }}
        </Button>
      </div>
    </form>

    <MediaPickerDialog v-model:open="mediaPickerOpen" @select="setFieldValue('coverImage', $event)" />

    <Dialog v-model:open="deliveryChangeDialogOpen">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>切换发货方式？</DialogTitle>
          <DialogDescription>当前 SKU 配置会被清空并重置。此操作不可恢复。</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" :disabled="deliveryChanging" @click="deliveryChangeDialogOpen = false">取消</Button>
          <Button type="button" variant="destructive" :disabled="deliveryChanging" @click="confirmDeliveryTypeChange">
            {{ deliveryChanging ? "处理中..." : "清空并切换" }}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog v-model:open="skuBuyerFormDialogOpen">
  <DialogContent class="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
    <DialogHeader>
      <DialogTitle>
        SKU 资料字段配置
        {{ activeSkuBuyerForm?.name ? `· ${activeSkuBuyerForm.name}` : "" }}
      </DialogTitle>

      <DialogDescription>
        这里的资料字段只影响当前 SKU，不会修改其他 SKU。
        留空并使用商品默认配置时，会继承商品级字段。
      </DialogDescription>
    </DialogHeader>

    <div
      v-if="activeSkuBuyerForm?.fulfillmentSource === 'SUPPLIER'"
      class="flex items-center justify-between gap-4 rounded-lg border p-3"
    >
      <div class="min-w-0">
        <p class="text-sm font-medium">下单前自动验证供应商账号</p>
        <p class="mt-1 text-xs leading-5 text-muted-foreground">
          开启时，每次客户下单前会调用供应商 Validate API。关闭后跳过这次请求，但实际充值/履约请求仍会正常发送。
          适用于供应商不支持验证或不需要预先验证的商品。
        </p>
        <p
          v-if="!activeSkuBuyerForm.supplierValidationEnabled"
          class="mt-1 text-xs font-medium text-amber-600"
        >
          已关闭自动验证；请确认供应商会在履约时检查账号资料。
        </p>
      </div>
      <Switch
        :model-value="activeSkuBuyerForm.supplierValidationEnabled"
        aria-label="下单前自动验证供应商账号"
        @update:model-value="setSupplierValidationEnabled"
      />
    </div>

    <div class="flex items-center justify-between gap-3 rounded-lg border p-3">
      <div>
        <p class="text-sm font-medium">
          {{ skuBuyerFormInherit ? "继承商品级字段" : "使用 SKU 独立字段" }}
        </p>

        <p class="text-xs text-muted-foreground">
          {{
            skuBuyerFormInherit
              ? "当前 SKU 使用商品默认资料配置。"
              : "当前 SKU 使用自己的资料配置。"
          }}
        </p>
      </div>

      <Button
        v-if="skuBuyerFormInherit"
        type="button"
        size="sm"
        variant="outline"
        @click="enableSkuBuyerFormOverride"
      >
        单独编辑
      </Button>

      <Button
        v-else
        type="button"
        size="sm"
        variant="outline"
        @click="restoreSkuBuyerFormInheritance"
      >
        恢复商品默认
      </Button>
    </div>

    <BuyerFormEditor
      v-if="!skuBuyerFormInherit"
      :model-value="skuBuyerFormJson"
      @update:model-value="skuBuyerFormJson = $event"
    />

    <div v-else class="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
      当前使用商品级字段配置。

      点击「单独编辑」即可复制默认字段并针对这个 SKU 修改。
    </div>

    <FieldSeparator />

    <div class="grid gap-3">
      <div>
        <h3 class="text-sm font-semibold">测试填写与验证</h3>
        <p class="text-xs text-muted-foreground">
          填入测试账号资料，点击验证按钮后会调用供应商 Validate Product API。
          测试值不会保存成客户资料。
        </p>
      </div>

      <BuyerFormFields
        v-if="skuBuyerFormFields.length"
        v-model="skuTestValues"
        :fields="skuBuyerFormFields"
      />

      <p v-else class="text-sm text-muted-foreground">
        尚未设置资料字段，请先创建字段。
      </p>

      <p
        v-if="activeSkuBuyerForm?.fulfillmentSource !== 'SUPPLIER'"
        class="text-xs text-muted-foreground"
      >
        当前 SKU 不是供应商履约，无法调用供应商账号验证。
      </p>
    </div>

    <DialogFooter class="flex-wrap">
      <Button
        type="button"
        variant="outline"
        :disabled="skuBuyerFormSaving || skuValidationLoading"
        @click="skuBuyerFormDialogOpen = false"
      >
        关闭
      </Button>

      <Button
        type="button"
        variant="outline"
        :disabled="skuBuyerFormSaving || skuValidationLoading"
        @click="saveSkuBuyerForm"
      >
        {{ skuBuyerFormSaving ? "保存中..." : "保存字段" }}
      </Button>

      <Button
        v-if="activeSkuBuyerForm?.fulfillmentSource === 'SUPPLIER'"
        type="button"
        :disabled="skuBuyerFormSaving || skuValidationLoading || !skuBuyerFormFields.length || !activeSkuBuyerForm.supplierValidationEnabled"
        @click="testSkuBuyerForm"
      >
        {{ skuValidationLoading ? "验证中..." : "测试验证" }}
      </Button>
    </DialogFooter>
  </DialogContent>
</Dialog>
  </section>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, ref, watch } from "vue";
import { usePageContext } from "vike-vue/usePageContext";
import { navigate } from "vike/client/router";
import { toast } from "vue-sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { toTypedSchema } from "@vee-validate/zod";
import { Field as VeeField, useForm } from "vee-validate";
import AdminPageHeader from "@/components/admin/AdminPageHeader.vue";
import MediaPickerDialog from "@/components/admin/MediaPickerDialog.vue";
import BuyerFormEditor from "@/components/admin/BuyerFormEditor.vue";
import ProductSeoFields from "@/components/admin/ProductSeoFields.vue";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSeparator, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { formatCentsAsYuan } from "@/lib/payment-utils";
import { runTelefunc, userErrorMessage } from "@/lib/telefunc-client";
import {
  onDeleteProductSku,
  onGetCatalogAdminData,
  onGetProductAdminDetail,
  onSaveProduct,
  onSaveProductSku,
  onSaveSupplierProductPresentation,
  onSaveProductSkuBuyerForm,
} from "@/server/catalog/admin.telefunc";
import {
  defaultProductForm,
  formToSaveInput,
  productDetailToForm,
  productFormSchema,
  slugifyProductName,
  type ProductDeliveryType,
  type ProductForm,
} from "./product-form";
import { onGetProductTaxLinks } from "@/server/accounting/tax.admin.telefunc";
import BuyerFormFields from "@/components/storefront/BuyerFormFields.vue";
import { onValidateSupplierAccount } from "@/server/supplier/validate.telefunc";
import { parseBuyerFormJson } from "@/lib/buyer-form";
const ProductRichTextEditor = defineAsyncComponent(() => import("./ProductRichTextEditor.vue"));

const props = defineProps<{ productId?: number }>();
const pageContext = usePageContext();
const adminPath = (pageContext.routeParams as { adminPath?: string }).adminPath || "admin";

const editing = computed(() => Boolean(props.productId));
const loading = ref(false);
const saving = ref(false);
const loadError = ref<string | null>(null);
const taxLoadError = ref<string | null>(null);
const taxLinksLoaded = ref(false);
const skuSaving = ref(false);
const mediaPickerOpen = ref(false);
const deliveryChanging = ref(false);
const deliveryChangeDialogOpen = ref(false);
const pendingDeliveryType = ref<ProductDeliveryType | null>(null);

type RegionalPriceForm = {
  USD: string;
  SGD: string;
  AUD: string;
  JPY: string;
};

function emptyRegionalPrices(): RegionalPriceForm {
  return { USD: "", SGD: "", AUD: "", JPY: "" };
}

function normalizeRegionalForm(raw: unknown): RegionalPriceForm {
  const base = emptyRegionalPrices();
  if (!raw || typeof raw !== "object") return base;
  const o = raw as Record<string, unknown>;
  for (const code of ["USD", "SGD", "AUD", "JPY"] as const) {
    const v = o[code];
    if (v != null && String(v).trim()) base[code] = String(v).trim();
  }
  return base;
}

type ProductSkuSaveInput = {
  id?: number;
  productId: number;
  name: string;
  price: string;
  status: "ACTIVE" | "INACTIVE";
  deliveryType: ProductDeliveryType;
  fixedDeliveryContent?: string;
  physicalStock: number | null;
  minBuy: number;
  maxBuy: number;
  sort: number;
  regionalPrices?: RegionalPriceForm;
};

type SkuDraft = Omit<ProductSkuSaveInput, "deliveryType"> & {
  fulfillmentSource?: "LOCAL" | "SUPPLIER";
  deliveryType: ProductDeliveryType | "SUPPLIER";
  clientKey: string;
  fixedDeliveryContent: string;
  buyerFormJson?: string | null;
  supplierValidationEnabled: boolean;
  regionalPrices: RegionalPriceForm;
};

const skuDrafts = ref<SkuDraft[]>([]);
const deliveryType = ref<ProductDeliveryType>("CARD_AUTO");
const categories = ref<Array<{ id: number; name: string; status: string }>>([]);
const taxTypeOptions = ref<Array<{ id: number; code: string; name: string; defaultRatePercent: number }>>([]);
const selectedTaxTypeIds = ref<number[]>([]);

const activeCategories = computed(() => categories.value.filter((c) => c.status === "ACTIVE"));
const isSupplierProduct = computed(
  () => skuDrafts.value.length > 0 && skuDrafts.value.every((sku) => sku.fulfillmentSource === "SUPPLIER"),
);

const deliveryOptions = [
  { value: "CARD_AUTO" as const, label: "卡密自动", description: "自动发码" },
  { value: "FIXED_CARD" as const, label: "固定内容", description: "固定文案发货" },
  { value: "MANUAL" as const, label: "人工发货", description: "后台手动处理" },
  { value: "EXPRESS" as const, label: "快递/实物", description: "需库存数量" },
];

const { handleSubmit, resetForm, setFieldValue, values, defineField } = useForm({
  validationSchema: toTypedSchema(productFormSchema),
  initialValues: defaultProductForm(),
});
const [status] = defineField("status");
const [taxCategory] = defineField("taxCategory");
const skuBuyerFormDialogOpen = ref(false);
const activeSkuBuyerForm = ref<SkuDraft | null>(null);

const skuBuyerFormInherit = ref(true);
const skuBuyerFormJson = ref("");

const skuTestValues = ref<Record<string, string>>({});
const skuBuyerFormSaving = ref(false);
const skuValidationLoading = ref(false);

const skuBuyerFormFields = computed(() => {
  const raw = skuBuyerFormInherit.value
    ? String(values.buyerFormJson ?? "")
    : skuBuyerFormJson.value;

  return parseBuyerFormJson(raw).fields;
});

function openSkuBuyerForm(sku: SkuDraft) {
  if (!sku.id) {
    toast.info("请先保存 SKU，再配置独立资料字段。");
    return;
  }

  sku.supplierValidationEnabled = sku.supplierValidationEnabled !== false;
  activeSkuBuyerForm.value = sku;

  skuBuyerFormInherit.value = !sku.buyerFormJson?.trim();
  skuBuyerFormJson.value = sku.buyerFormJson ?? "";

  skuTestValues.value = {};
  skuBuyerFormDialogOpen.value = true;
}

function setSupplierValidationEnabled(enabled: boolean) {
  if (activeSkuBuyerForm.value) {
    activeSkuBuyerForm.value.supplierValidationEnabled = enabled;
  }
}

function enableSkuBuyerFormOverride() {
  skuBuyerFormInherit.value = false;

  // Start with the product-level fields so merchants can modify
  // the inherited configuration instead of rebuilding it.
  skuBuyerFormJson.value = String(values.buyerFormJson ?? "");
}

function restoreSkuBuyerFormInheritance() {
  skuBuyerFormInherit.value = true;
  skuBuyerFormJson.value = "";
  skuTestValues.value = {};
}

async function saveSkuBuyerForm() {
  const sku = activeSkuBuyerForm.value;

  if (!sku?.id) {
    toast.error("找不到 SKU。");
    return false;
  }

  skuBuyerFormSaving.value = true;

  try {
    const buyerFormJson = skuBuyerFormInherit.value
      ? null
      : skuBuyerFormJson.value.trim() || null;

    const saved = await runTelefunc(
      () => onSaveProductSkuBuyerForm({
        skuId: sku.id!,
        buyerFormJson,
        supplierValidationEnabled: sku.supplierValidationEnabled,
      }),
      {
        successMessage: "SKU 资料字段已保存。",
      },
    );

    sku.buyerFormJson = saved.buyerFormJson;
    sku.supplierValidationEnabled = saved.supplierValidationEnabled;

    return true;
  } catch {
    return false;
  } finally {
    skuBuyerFormSaving.value = false;
  }
}

async function testSkuBuyerForm() {
  const sku = activeSkuBuyerForm.value;

  if (!sku?.id) return;

  if (!skuBuyerFormFields.value.length) {
    toast.error("请先配置资料字段。");
    return;
  }

  if (sku.fulfillmentSource !== "SUPPLIER") {
    toast.info("只有供应商履约的 SKU 才能调用供应商验证。");
    return;
  }

  // Save current configuration before validating because the
  // existing validation endpoint loads the schema from the database.
  const saved = await saveSkuBuyerForm();

  if (!saved) return;

  skuValidationLoading.value = true;

  try {
    const result = await runTelefunc(
      () => onValidateSupplierAccount({
        productSkuId: sku.id!,
        fields: { ...skuTestValues.value },
      }),
    );

    if (!result.ok) {
      toast.error(result.message || "账号验证失败。");
      return;
    }

    if (result.skip) {
      toast.info("该 SKU 没有执行供应商验证：" + result.message);
      return;
    }

    toast.success(
      result.username
        ? `验证成功：${result.username}`
        : result.message || "供应商验证成功。",
    );
  } catch {
    toast.error("无法完成供应商验证，请检查 API 设置。");
  } finally {
    skuValidationLoading.value = false;
  }
}
function goBack() {
  navigate(`/${adminPath}/catalog/products`);
}

function onSlug(v: string | number) {
  const s = String(v ?? "");
  setFieldValue("slug", s.trim() ? slugifyProductName(s) : "");
}

function toggleTaxType(id: number, checked: boolean) {
  if (checked) selectedTaxTypeIds.value = [...new Set([...selectedTaxTypeIds.value, id])];
  else selectedTaxTypeIds.value = selectedTaxTypeIds.value.filter((x) => x !== id);
}

function addSku() {
  skuDrafts.value.push({
    clientKey: crypto.randomUUID(),
    productId: props.productId ?? 0,
    name: `新规格${skuDrafts.value.length + 1}`,
    price: "0.01",
    status: "ACTIVE",
    deliveryType: deliveryType.value,
    fixedDeliveryContent: "",
    physicalStock: null,
    minBuy: 1,
    maxBuy: 1,
    sort: skuDrafts.value.length,
    supplierValidationEnabled: true,
    regionalPrices: emptyRegionalPrices(),
  });
}

function discardSku(sku: SkuDraft) {
  skuDrafts.value = skuDrafts.value.filter((item) => item !== sku);
}

async function saveSku(sku: SkuDraft) {
  if (!props.productId) return;
  skuSaving.value = true;
  try {
    const input: ProductSkuSaveInput = {
      id: sku.id,
      productId: props.productId,
      name: sku.name,
      price: sku.price,
      status: sku.status,
      deliveryType: deliveryType.value,
      fixedDeliveryContent: sku.fixedDeliveryContent,
      physicalStock: sku.physicalStock,
      minBuy: sku.minBuy,
      maxBuy: sku.maxBuy,
      sort: sku.sort,
      regionalPrices: sku.regionalPrices,
    };
    const saved = await runTelefunc(() => onSaveProductSku(input), {
      successMessage: sku.id ? "SKU 已保存。" : "SKU 已创建。",
    });
    Object.assign(sku, {
      ...saved,
      clientKey: sku.clientKey,
      price: formatCentsAsYuan(saved.price),
      fixedDeliveryContent: saved.fixedDeliveryContent ?? "",
      regionalPrices: normalizeRegionalForm((saved as { regionalPrices?: unknown }).regionalPrices ?? sku.regionalPrices),
    });
  } catch {
    /* toast via runTelefunc */
  } finally {
    skuSaving.value = false;
  }
}

async function removeSku(sku: SkuDraft) {
  if (!sku.id) return;
  skuSaving.value = true;
  try {
    await runTelefunc(() => onDeleteProductSku({ id: sku.id! }), { successMessage: "SKU 已删除。" });
    skuDrafts.value = skuDrafts.value.filter((item) => item !== sku);
  } catch {
    /* */
  } finally {
    skuSaving.value = false;
  }
}

function changeDeliveryType(next: string) {
  const value = next as ProductDeliveryType;
  if (value === deliveryType.value) return;
  if (editing.value) return;
  if (skuDrafts.value.some((s) => s.name && s.price !== "0.01")) {
    pendingDeliveryType.value = value;
    deliveryChangeDialogOpen.value = true;
    return;
  }
  deliveryType.value = value;
  skuDrafts.value.forEach((sku) => {
    sku.deliveryType = value;
  });
}

function confirmDeliveryTypeChange() {
  const next = pendingDeliveryType.value;
  if (!next) return;
  deliveryChanging.value = true;
  deliveryType.value = next;
  skuDrafts.value.forEach((sku, index) => {
    sku.name = `新规格${index + 1}`;
    sku.price = "0.01";
    sku.status = "ACTIVE";
    sku.deliveryType = next;
    sku.fixedDeliveryContent = "";
    sku.regionalPrices = emptyRegionalPrices();
    sku.physicalStock = next === "MANUAL" || next === "EXPRESS" ? 1 : null;
    sku.minBuy = 1;
    sku.maxBuy = 1;
  });
  deliveryChangeDialogOpen.value = false;
  pendingDeliveryType.value = null;
  deliveryChanging.value = false;
  toast.success("SKU 配置已清空，请重新填写。");
}

async function load() {
  loading.value = true;
  loadError.value = null;
  taxLoadError.value = null;
  taxLinksLoaded.value = false;

  try {
    const catalog = await runTelefunc(
      () => onGetCatalogAdminData({ page: 1, pageSize: 20 }),
      { notifyError: false },
    );
    categories.value = (catalog?.categories || []).map((c: any) => ({
      id: c.id,
      name: c.name,
      status: c.status,
    }));

    try {
      const tax = await runTelefunc(
        () => onGetProductTaxLinks({ productId: props.productId || 0 }),
        { notifyError: false },
      );
      taxTypeOptions.value = (tax as any)?.types || (tax as any)?.taxTypes || [];
      selectedTaxTypeIds.value = (
        (tax as any)?.linkedIds || (tax as any)?.productTaxTypeIds || []
      ) as number[];
      taxLinksLoaded.value = true;
    } catch (cause) {
      taxTypeOptions.value = [];
      if (!props.productId) selectedTaxTypeIds.value = [];
      taxLoadError.value = userErrorMessage(cause);
    }

    if (props.productId) {
      const detail = await runTelefunc(
        () => onGetProductAdminDetail({ id: props.productId! }),
        { notifyError: false },
      );
      resetForm({ values: productDetailToForm(detail.product) });
      const first = detail.skus?.[0];
      if (first?.deliveryType && first.deliveryType !== "SUPPLIER") {
        deliveryType.value = first.deliveryType as ProductDeliveryType;
      }
      skuDrafts.value = detail.skus.map((sku: any) => ({
        ...sku,
        supplierValidationEnabled: sku.supplierValidationEnabled !== false,
        productId: props.productId!,
        clientKey: `sku-${sku.id}`,
        fixedDeliveryContent: sku.fixedDeliveryContent ?? "",
        regionalPrices: normalizeRegionalForm(sku.regionalPrices),
      }));
    } else {
      resetForm({ values: defaultProductForm(activeCategories.value[0]?.id ?? null) });
      deliveryType.value = "CARD_AUTO";
      skuDrafts.value = [];
      addSku();
    }
  } catch (cause) {
    loadError.value = userErrorMessage(cause);
    toast.error(`商品资料加载失败：${loadError.value}`);
  } finally {
    loading.value = false;
  }
}

const submit = handleSubmit(async (form) => {
  saving.value = true;
  try {
    if (isSupplierProduct.value && props.productId) {
      await runTelefunc(
        () =>
          onSaveSupplierProductPresentation({
            id: props.productId!,
            categoryId: form.categoryId || null,
            name: form.name,
            slug: form.slug,
            subtitle: form.subtitle,
            coverImage: form.coverImage,
            description: form.description,
            nameEn: form.nameEn || null,
            subtitleEn: form.subtitleEn || null,
            descriptionEn: form.descriptionEn || null,
            seoTitleEn: form.seoTitleEn || null,
            seoDescriptionEn: form.seoDescriptionEn || null,
            purchaseNote: form.purchaseNote,
            buyerFormJson: form.buyerFormJson || null,
            status: form.status,
            sort: form.sort,
            skus: skuDrafts.value.map((sku) => ({
              id: sku.id!,
              name: sku.name,
              price: sku.price,
              status: sku.status,
              sort: sku.sort,
              regionalPrices: {
                USD: String(sku.regionalPrices?.USD ?? "").trim(),
                SGD: String(sku.regionalPrices?.SGD ?? "").trim(),
                AUD: String(sku.regionalPrices?.AUD ?? "").trim(),
                JPY: String(sku.regionalPrices?.JPY ?? "").trim(),
              },
            })),
          }),
        { successMessage: "供应商商品已保存。", notifyError: false },
      );
    } else {
      const base = formToSaveInput(
        form,
        skuDrafts.value.map(({ id, productId: _pid, clientKey: _ck, fulfillmentSource: _fs, ...sku }) => ({
          ...sku,
          deliveryType: deliveryType.value,
          ...(editing.value && id ? { id } : {}),
        })),
        deliveryType.value,
      );
      const skusPayload = skuDrafts.value.map((sku) => {
  const row: {
    id?: number;
    name: string;
    price: string;
    status: "ACTIVE" | "INACTIVE";
    deliveryType: typeof deliveryType.value;
    fixedDeliveryContent?: string;
    physicalStock: number | null;
    minBuy: number;
    maxBuy: number;
    sort: number;
    regionalPrices?: { USD?: string; SGD?: string; AUD?: string; JPY?: string };
  } = {
    name: String(sku.name ?? "").trim(),
    price: String(sku.price ?? "").trim(),
    status: sku.status === "INACTIVE" ? "INACTIVE" : "ACTIVE",
    deliveryType: deliveryType.value,
    physicalStock:
      sku.physicalStock === null || sku.physicalStock === undefined || sku.physicalStock === ""
        ? null
        : Number(sku.physicalStock),
    minBuy: Number(sku.minBuy) || 1,
    maxBuy: Number(sku.maxBuy) || 1,
    sort: Number(sku.sort) || 0,
  };

  if (editing.value && sku.id != null && Number(sku.id) > 0) {
    row.id = Number(sku.id);
  }

  const fixed = String(sku.fixedDeliveryContent ?? "").trim();
  if (fixed) row.fixedDeliveryContent = fixed;

  const rp = sku.regionalPrices || emptyRegionalPrices();
  row.regionalPrices = {
    USD: String(rp.USD ?? "").trim(),
    SGD: String(rp.SGD ?? "").trim(),
    AUD: String(rp.AUD ?? "").trim(),
    JPY: String(rp.JPY ?? "").trim(),
  };

  return row;
});

const payload = {
  id: props.productId ?? (base.id != null && base.id > 0 ? base.id : undefined),
  categoryId:
    base.categoryId != null && Number(base.categoryId) > 0 ? Number(base.categoryId) : null,
  name: String(base.name ?? ""),
  slug: base.slug ? String(base.slug) : undefined,
  subtitle: String(base.subtitle ?? ""),
  coverImage: String(base.coverImage ?? ""),
  description: String(base.description ?? ""),
  nameEn: base.nameEn != null && String(base.nameEn).trim() ? String(base.nameEn) : null,
  subtitleEn:
    base.subtitleEn != null && String(base.subtitleEn).trim() ? String(base.subtitleEn) : null,
  descriptionEn:
    base.descriptionEn != null && String(base.descriptionEn).trim()
      ? String(base.descriptionEn)
      : null,
  manualDeliveryHint: String(base.manualDeliveryHint ?? ""),
  purchaseNote: String(base.purchaseNote ?? ""),
  buyerFormJson:
    base.buyerFormJson != null && String(base.buyerFormJson).trim()
      ? String(base.buyerFormJson)
      : null,
  seoTitle: base.seoTitle != null && String(base.seoTitle).trim() ? String(base.seoTitle) : null,
  seoTitleEn:
    base.seoTitleEn != null && String(base.seoTitleEn).trim() ? String(base.seoTitleEn) : null,
  seoDescription:
    base.seoDescription != null && String(base.seoDescription).trim()
      ? String(base.seoDescription)
      : null,
  seoDescriptionEn:
    base.seoDescriptionEn != null && String(base.seoDescriptionEn).trim()
      ? String(base.seoDescriptionEn)
      : null,
  seoKeywords:
    base.seoKeywords != null && String(base.seoKeywords).trim() ? String(base.seoKeywords) : null,
  customSchemaJson:
    base.customSchemaJson != null && String(base.customSchemaJson).trim()
      ? String(base.customSchemaJson)
      : null,
  ratingValue:
    base.ratingValue != null && String(base.ratingValue).trim()
      ? String(base.ratingValue)
      : null,
  reviewCount:
    base.reviewCount != null && Number.isFinite(Number(base.reviewCount))
      ? Math.max(0, Math.floor(Number(base.reviewCount)))
      : null,
  taxCategory: base.taxCategory === "Digital_Service" ? "Digital_Service" : "Digital_Goods",
  status: base.status,
  sort: Number(base.sort) || 0,
  deliveryType: deliveryType.value,
  skus: skusPayload,
  ...(taxLinksLoaded.value
    ? {
        taxLinks: selectedTaxTypeIds.value.map((taxTypeId) => ({
          taxTypeId: Number(taxTypeId),
        })),
      }
    : {}),
};

// 去掉 undefined，避免个别 Telefunc 版本对「键存在但值为 undefined」过敏
const clean = JSON.parse(JSON.stringify(payload));

await runTelefunc(() => onSaveProduct(clean), {
  successMessage: props.productId ? "商品已保存。" : "商品已创建。",
  notifyError: false,
});
    }
    goBack();
  } catch (cause) {
    toast.error(userErrorMessage(cause));
  } finally {
    saving.value = false;
  }
}, ({ errors }) => {
  const firstError = Object.values(errors)
    .flat()
    .find((message) => typeof message === "string" && message.trim());

  toast.error(
    firstError
      ? `商品资料未通过验证：${firstError}`
      : "商品资料未通过验证，请检查必填字段。",
  );

  void nextTick().then(() => {
    const firstInvalid = document.querySelector<HTMLElement>(
      '#product-editor-form [aria-invalid="true"]',
    );
    firstInvalid?.scrollIntoView({ behavior: "smooth", block: "center" });
    firstInvalid?.focus({ preventScroll: true });
  });
});

onMounted(load);
</script>
