<template>
  <main class="flex h-dvh flex-col overflow-hidden bg-muted text-foreground dark:bg-background">
    <header class="fixed inset-x-0 top-0 z-50 border-b border-border bg-background">
      <div class="mx-auto flex h-12 max-w-6xl items-center justify-between gap-2 px-3 sm:h-14 sm:px-5">
        <StorefrontBrand />
        <PublicNav />
      </div>
    </header>
    <!-- 手机端：底部留出固定结算栏的高度，避免挡住页脚 -->
    <div class="relative mt-12 flex min-h-0 flex-1 flex-col overflow-y-auto max-lg:pb-[calc(5rem_+_env(safe-area-inset-bottom))] sm:mt-14">
      <!-- 左栏：商品、金额、描述；右栏：订单信息、支付和总计。整个网格就是一个表单 -->
      <form id="product-checkout-form" class="relative mx-auto grid w-full max-w-6xl flex-1 grid-cols-1 content-start gap-x-6 gap-y-4 px-3 pb-10 pt-4 sm:px-5 sm:pt-6 lg:grid-cols-[minmax(0,1fr)_23rem] lg:grid-rows-[auto_auto_1fr] lg:pt-4 xl:grid-cols-[minmax(0,1fr)_26rem] xl:gap-x-8" novalidate @submit.prevent="submit">
        <!-- 商品展台：背景是从封面取色生成的渐变；取不到颜色时退回模糊封面 -->
        <div class="relative isolate -mx-3 -mt-4 min-w-0 overflow-hidden bg-neutral-800 p-5 text-white sm:mx-0 sm:mt-0 sm:rounded-3xl lg:col-start-1">
          <img :src="data.coverImage || defaultProductImage" alt="" aria-hidden="true" class="pointer-events-none absolute inset-0 -z-30 h-full w-full scale-150 object-cover blur-3xl saturate-150" />
          <div class="absolute inset-0 -z-20 bg-black/45" aria-hidden="true" />
          <div class="absolute inset-0 -z-10 transition-opacity duration-500 motion-reduce:transition-none" :class="bannerGradient ? 'opacity-100' : 'opacity-0'" :style="bannerGradient ? { backgroundImage: bannerGradient } : undefined" aria-hidden="true" />
          <div class="flex items-center gap-4 sm:gap-6">
            <button type="button" class="relative size-24 shrink-0 overflow-hidden rounded-2xl bg-white/10 shadow-xl shadow-black/40 ring-1 ring-white/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:size-28" :aria-label="displayName" @click="previewImage = { src: data.coverImage || defaultProductImage, alt: displayName }">
              <div v-if="!coverLoaded" class="absolute inset-0 animate-pulse bg-white/10" aria-hidden="true" />
              <img :src="data.coverImage || defaultProductImage" :alt="displayName" width="112" height="112" loading="eager" decoding="async" fetchpriority="high" class="h-full w-full object-cover transition-opacity duration-300" :class="coverLoaded ? 'opacity-100' : 'opacity-0'" @load="coverLoaded = true" @error="coverLoaded = true" />
            </button>
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-white/80">
                <span>{{ data.categoryName || messages.productCheckout.defaultCategory }}</span>
                <span v-if="selectedSku.deliveryType === 'EXPRESS'" class="inline-flex items-center gap-1"><TruckIcon class="size-3.5" aria-hidden="true" />{{ ui.express }}</span>
                <span v-if="isOutOfStock" class="font-semibold text-red-300">{{ messages.storefront.outOfStock }}</span>
                <span v-else-if="isLowStock" class="font-semibold text-amber-300">{{ ui.onlyLeft }}</span>
              </div>
              <h1 class="mt-1.5 break-words text-xl font-bold leading-tight tracking-tight sm:text-[1.75rem]">{{ displayName }}</h1>
              <p v-if="displaySubtitle" class="mt-2 line-clamp-2 max-w-xl text-[13px] leading-5 text-white/80 sm:text-sm sm:leading-6">{{ displaySubtitle }}</p>
              <!-- 有多个规格时价格已经显示在规格卡和总计里，这里不再重复 -->
              <p v-if="!hasSkuPanel" class="mt-3 text-3xl font-bold tabular-nums leading-none"><span class="mr-1 text-base text-white/70">{{ priceSymbol }}</span>{{ selectedSku.price }}</p>
              <p v-if="priceCurrencyFallbackNotice" class="mt-1.5 text-xs leading-5 text-white/70">{{ priceCurrencyFallbackNotice }}</p>
              <p v-if="selectedSku.deliveryType === 'SUPPLIER'" class="mt-1.5 text-xs leading-5 text-white/70">{{ preferEn ? "Supplier stock is checked live before payment is created." : "提交订单时会先实时向供应商确认库存，通过后才创建付款订单。" }}</p>
            </div>
          </div>
          <!-- 手机端支付区在下方，这里提前告诉用户能怎么付 -->
          <PaymentMarks v-if="requiresPayment && allBrands.length" :brands="allBrands.slice(0, 4)" size="lg" class="mt-4 lg:hidden" :aria-label="messages.productCheckout.paymentMethod" />
        </div>

        <!-- 左侧：第 1 步 选择金额。DOM 顺序保证手机端是 SKU → 订单 → 描述 -->
        <section v-if="hasSkuPanel" class="min-w-0 self-start pt-1 lg:col-start-1">
          <div class="flex items-center justify-between gap-3">
            <h2 class="flex items-center gap-2.5 text-base font-bold"><span :class="stepClass">1</span>{{ messages.productCheckout.selectSku || 'Select option' }}</h2>
            <span class="text-xs tabular-nums text-muted-foreground">{{ ui.optionCount }}</span>
          </div>
          <!-- 手机端超过 SKU_COLLAPSED_COUNT 个时默认折叠，桌面端全部显示 -->
          <div class="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3" role="group" :aria-label="messages.productCheckout.selectSku || 'Select option'">
            <button
              v-for="(sku, index) in data.skus"
              :key="sku.id"
              type="button"
              class="relative flex min-h-[6rem] min-w-0 flex-col justify-between gap-2 rounded-2xl border p-3.5 lg:min-h-[5.5rem] lg:py-3 text-left transition-[background-color,border-color,box-shadow,transform] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand active:scale-[0.98] motion-reduce:transition-none"
              :class="[skuTileClass(sku), isSkuCollapsed(sku, index) ? 'max-lg:hidden' : '']"
              :aria-pressed="String(sku.id) === selectedSkuId"
              @click="selectedSkuId = String(sku.id)"
            >
              <span class="flex items-start justify-between gap-2">
                <span class="min-w-0 break-words text-[13px] font-medium leading-5">{{ sku.name }}</span>
                <span v-if="sku.availableStock === 0" class="shrink-0 text-xs leading-5">{{ preferEn ? "Sold out" : "售罄" }}</span>
                <span v-else-if="String(sku.id) === selectedSkuId" class="grid size-5 shrink-0 place-items-center rounded-full bg-white text-brand" aria-hidden="true"><CheckIcon class="size-3.5" :stroke-width="3.5" /></span>
              </span>
              <span class="text-[1.65rem] font-bold tabular-nums leading-none tracking-tight"><span class="mr-1 text-xs font-semibold tracking-normal opacity-70">{{ skuPriceSymbol(sku) }}</span><span :class="sku.availableStock === 0 ? 'line-through decoration-2' : ''">{{ sku.price }}</span></span>
            </button>
          </div>
          <Button v-if="data.skus.length > SKU_COLLAPSED_COUNT" type="button" variant="ghost" class="mt-2 h-10 w-full gap-1.5 text-sm font-medium text-brand lg:hidden" :aria-expanded="skuExpanded" @click="skuExpanded = !skuExpanded">{{ skuToggleLabel }}<ChevronDownIcon class="size-4 transition-transform" :class="skuExpanded ? 'rotate-180' : ''" aria-hidden="true" /></Button>
        </section>

        <!-- 右栏：订单信息放在最上面，电脑端打开页面就能直接填。整栏放得下时才吸顶，不做内部滚动 -->
        <aside ref="asideRef" class="min-w-0 self-start lg:col-start-2 lg:row-span-3 lg:row-start-1" :class="asideFits ? 'lg:sticky lg:top-4' : ''">
          <div :class="[panelClass, 'flex min-w-0 flex-col shadow-xl shadow-black/5']">
            <section class="grid min-w-0 content-start gap-3 p-4">
              <h2 class="flex items-center gap-2.5 text-base font-bold"><span :class="stepClass">{{ infoStep }}</span>{{ orderInfoTitle }}</h2>
              <div v-if="!user" class="flex items-center gap-2.5 rounded-xl bg-brand-soft py-2 pl-3 pr-2 text-[13px] leading-5">
                <UserRoundIcon class="size-5 shrink-0 text-brand" aria-hidden="true" />
                <p class="min-w-0 flex-1">{{ messages.productCheckout.loginToCheckoutHint || 'Sign in to place an order.' }}</p>
                <a :href="loginHref" class="shrink-0 rounded-lg bg-brand px-3 py-1.5 font-semibold text-white">{{ messages.productCheckout.signInLink || 'Sign in' }}</a>
              </div>
              <label class="grid min-w-0 gap-1.5 text-sm font-medium"><span class="flex items-center gap-1">{{ messages.productCheckout.contactEmail }}<span class="text-destructive">*</span></span><Input id="checkout-contactEmail" v-model="contactValue" type="email" inputmode="email" autocomplete="email" required class="h-10 bg-background shadow-none" /></label>
              <FieldSet v-if="selectedSku.deliveryType === 'EXPRESS'" class="min-w-0 gap-2.5 border-t border-border pt-3">
                <FieldLegend class="mb-1 text-sm font-semibold">{{ messages.productCheckout.shippingAddress }}</FieldLegend>
                <Field v-if="addresses.length" class="min-w-0">
                  <FieldLabel for="checkout-address">{{ messages.productCheckout.selectSavedAddress }}</FieldLabel>
                  <Select :model-value="selectedAddress" class="block w-full min-w-0" @update:model-value="onAddressSelectionChange">
                    <SelectTrigger id="checkout-address" class="h-11 w-full! min-w-0 max-w-full bg-background shadow-none"><SelectValue :placeholder="messages.productCheckout.selectShippingAddress" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem v-for="item in addresses" :key="String(item.id)" :value="String(item.id)">{{ item.recipientName }} · {{ item.phone }} · {{ addressSummary(item) }}</SelectItem>
                      <SelectItem value="new">{{ messages.productCheckout.enterNewAddress }}</SelectItem>
                      <SelectItem v-if="!user" value="clear-local-addresses" class="text-destructive focus:text-destructive">{{ messages.productCheckout.clearBrowserAddresses }}</SelectItem>
                    </SelectContent>
                  </Select>
                </Field>
                <p v-else-if="addressesLoading" class="text-sm text-muted-foreground">{{ messages.productCheckout.loadingSavedAddresses }}</p>
                <div v-if="selectedAddress === 'new' || !addresses.length" class="grid gap-2.5 sm:grid-cols-2">
                  <VeeField v-for="field in addressFieldsWithoutPostalCode" :key="field.name" v-slot="{ componentField, errors }" :name="field.name" :validate-on-input="true">
                    <Field :data-invalid="errors.length > 0" class="gap-1" :class="field.name === 'addressLine' ? 'sm:col-span-2' : ''">
                      <FieldLabel :for="`checkout-${field.name}`">{{ field.label }}<span v-if="field.required" class="text-destructive">*</span></FieldLabel>
                      <Input :id="`checkout-${field.name}`" v-bind="componentField" :autocomplete="field.autocomplete" :aria-invalid="errors.length > 0" class="h-9 bg-background shadow-none" />
                      <FieldError v-if="errors.length" :errors="errors" />
                    </Field>
                  </VeeField>
                  <div class="grid gap-2.5 sm:col-span-2 sm:grid-cols-2 sm:items-end">
                    <VeeField v-slot="{ componentField, errors }" name="postalCode" :validate-on-input="true">
                      <Field :data-invalid="errors.length > 0" class="gap-1">
                        <FieldLabel for="checkout-postalCode">{{ messages.productCheckout.address.postalCode }}</FieldLabel>
                        <Input id="checkout-postalCode" v-bind="componentField" autocomplete="postal-code" :aria-invalid="errors.length > 0" class="h-9 bg-background shadow-none" />
                        <FieldError v-if="errors.length" :errors="errors" />
                      </Field>
                    </VeeField>
                    <Button type="button" variant="outline" class="h-9 w-full shadow-none" :disabled="savingAddress" @click="saveCurrentAddress">{{ savingAddress ? messages.productCheckout.savingAddress : messages.productCheckout.saveAddress }}</Button>
                  </div>
                </div>
              </FieldSet>
              <div v-if="buyerFormFields.length" ref="buyerFormRef">
                <BuyerFormFields v-model="formValues" :fields="buyerFormFields" />
              </div>
            </section>

            <section class="grid min-w-0 content-start gap-2.5 border-t border-border p-4">
              <div class="flex min-h-6 items-center justify-between gap-3">
                <h2 class="flex items-center gap-2.5 text-base font-bold"><span :class="stepClass">{{ payStep }}</span>{{ requiresPayment ? ui.pay : ui.confirm }}</h2>
                <!-- 优惠码默认收起 -->
                <button v-if="!discountOpen && !discountCode" type="button" class="inline-flex items-center gap-1 py-1 text-[13px] font-medium text-brand underline-offset-4 hover:underline" @click="openDiscount">
                  <TicketPercentIcon class="size-4" aria-hidden="true" />{{ ui.haveCode }}
                </button>
              </div>
              <div v-if="discountOpen || discountCode" class="flex gap-2">
                <Input id="checkout-discount" v-model="discountCode" autocomplete="off" :placeholder="messages.productCheckout.discountCode" :aria-label="messages.productCheckout.discountCode" class="h-9 min-w-0 bg-background shadow-none" @keydown.enter.prevent="onApplyDiscount" />
                <Button type="button" variant="outline" class="h-9 shrink-0 shadow-none" :disabled="discountApplying || !discountCode.trim()" @click="onApplyDiscount">{{ discountApplying ? messages.productCheckout.applyingDiscount : messages.productCheckout.applyDiscount }}</Button>
              </div>
              <p v-if="requiresPayment && !methods.length" class="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">{{ messages.productCheckout.noPaymentMethod }}</p>
              <div v-if="requiresPayment && methods.length" class="grid gap-2" role="radiogroup" :aria-label="messages.productCheckout.paymentMethod">
                <label
                  v-for="item in methodOptions"
                  :key="item.key"
                  class="relative flex min-h-[3.25rem] cursor-pointer items-center gap-2.5 rounded-xl border-2 px-3 py-2 transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-brand"
                  :class="selectedMethod === item.key ? 'border-brand bg-brand-soft' : 'border-border bg-card hover:border-foreground/25'"
                >
                  <input v-model="selectedMethod" type="radio" name="paymentMethod" :value="item.key" class="sr-only" />
                  <span class="size-4 shrink-0 rounded-full bg-card" :class="selectedMethod === item.key ? 'border-[5px] border-brand' : 'border-2 border-foreground/25'" aria-hidden="true" />
                  <!-- 名称和支付标识同一行，放不下时标识换到下一行 -->
                  <span class="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
                    <span class="min-w-0">
                      <span class="block break-words text-sm font-semibold leading-5">{{ item.name }}</span>
                      <!-- 只有产生手续费时才显示金额 -->
                      <span v-if="item.feeMinor > 0" class="block text-xs leading-4 tabular-nums text-muted-foreground">{{ preferEn ? "Fee" : "手续费" }} +{{ priceSymbol }}{{ formatMinorAmount(item.feeMinor) }}</span>
                    </span>
                    <PaymentMarks v-if="item.brands.length" :brands="item.brands" />
                    <span v-else class="text-xs text-muted-foreground">{{ item.channel ? channelLabel(item.channel) : item.currency }}</span>
                  </span>
                </label>
              </div>
              <p v-if="requiresPayment && selectedHasWallet" class="flex items-start gap-1.5 text-xs leading-5 text-muted-foreground lg:[@media(max-height:760px)]:hidden"><SmartphoneIcon class="mt-0.5 size-3.5 shrink-0 text-brand" aria-hidden="true" />{{ ui.walletHint }}</p>
            </section>

            <div class="relative border-t-2 border-dashed border-border p-4">
              <!-- 撕线两端的半圆缺口，颜色与页面背景一致 -->
              <span class="absolute -left-[11px] -top-[11px] size-5 rounded-full border border-border bg-muted [clip-path:inset(0_0_0_50%)] dark:bg-background" aria-hidden="true" />
              <span class="absolute -right-[11px] -top-[11px] size-5 rounded-full border border-border bg-muted [clip-path:inset(0_50%_0_0)] dark:bg-background" aria-hidden="true" />
              <div v-if="discountPreview || selectedPaymentFeeMinor > 0" class="mb-2 grid gap-0.5 text-[13px] leading-5">
                <template v-if="discountPreview">
                  <div class="flex justify-between gap-4"><span class="text-muted-foreground">{{ messages.productCheckout.originalAmount }}</span><span class="tabular-nums">{{ priceSymbol }}{{ discountPreview.originalAmount }}</span></div>
                  <div class="flex justify-between gap-4"><span class="text-muted-foreground">{{ t(messages.productCheckout.appliedDiscount, { code: discountPreview.code }) }}</span><span class="tabular-nums text-emerald-700 dark:text-emerald-400">-{{ priceSymbol }}{{ discountPreview.discountAmount }}</span></div>
                </template>
                <div v-if="selectedPaymentFeeMinor > 0" class="flex justify-between gap-4"><span class="text-muted-foreground">{{ preferEn ? "Payment method fee" : "支付方式手续费" }}</span><span class="tabular-nums">{{ priceSymbol }}{{ selectedPaymentFeeAmount }}</span></div>
              </div>
              <div class="flex items-end justify-between gap-4">
                <span class="pb-0.5 font-semibold">{{ messages.productCheckout.amountDue }}</span>
                <span class="text-[1.75rem] font-bold tabular-nums leading-none tracking-tight"><span class="mr-1 text-sm font-semibold tracking-normal text-muted-foreground">{{ priceSymbol }}</span>{{ payableAmount }}</span>
              </div>
              <p v-if="eligibilityMessage" class="mt-2 text-sm text-destructive" role="alert">{{ eligibilityMessage }}</p>
              <!-- 桌面端：提交按钮；手机端由底部固定栏代替 -->
              <Button type="submit" :class="[payButtonClass, 'mt-3 w-full max-lg:hidden']" :disabled="submitDisabled">{{ submitLabel }}</Button>
              <ul class="mt-2.5 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs text-muted-foreground lg:[@media(max-height:760px)]:hidden">
                <li class="flex items-center gap-1"><ShieldCheckIcon class="size-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />{{ ui.secure }}</li>
                <li class="flex items-center gap-1"><ReceiptTextIcon class="size-3.5" aria-hidden="true" />{{ ui.records }}</li>
              </ul>
            </div>
          </div>
        </aside>

        <div class="grid min-w-0 content-start gap-4 self-start lg:col-start-1">
          <section v-if="displayDescription" :class="[panelClass, 'p-4 sm:p-6']">
            <h2 class="text-base font-bold">{{ messages.productCheckout.productDetails }}</h2>
            <!-- eslint-disable vue/no-v-html -->
            <div ref="descriptionRef" class="product-rich-content mt-3 break-words text-sm leading-7 text-foreground [&_a]:text-primary [&_a]:underline [&_blockquote]:my-2 [&_blockquote]:border-l-[3px] [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground [&_h1]:mb-2 [&_h1]:mt-4 [&_h1]:text-2xl [&_h1]:font-bold [&_h2]:mb-2 [&_h2]:mt-4 [&_h2]:text-xl [&_h2]:font-bold [&_h3]:mb-2 [&_h3]:mt-3 [&_h3]:text-[1.1rem] [&_h3]:font-semibold [&_img]:my-4 [&_img]:block [&_img]:h-auto [&_img]:max-w-full [&_img]:cursor-zoom-in [&_img]:rounded-md [&_img]:border [&_li]:my-1 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-6 [&_p]:my-2 [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-6" @click="previewDescriptionImage" v-html="displayDescription" />
            <!-- eslint-enable vue/no-v-html -->
          </section>
          <!-- 付款前需要看的内容，用提示色区分于普通详情 -->
          <section class="flex gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-950 sm:p-5 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-100">
            <InfoIcon class="mt-0.5 size-5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            <div class="min-w-0">
              <h2 class="font-bold">{{ messages.productCheckout.purchaseInstructions }}</h2>
              <p class="mt-1 whitespace-pre-wrap">{{ purchaseNote }}</p>
            </div>
          </section>
        </div>
      </form>
      <StorefrontFooter />
    </div>

    <!-- 手机端底部固定结算栏：左边金额，右边按钮，通过 form 属性提交上面的表单 -->
    <div class="fixed inset-x-0 bottom-0 z-40 flex items-center gap-4 border-t border-border bg-card px-4 pt-2.5 pb-[calc(0.625rem_+_env(safe-area-inset-bottom))] shadow-[0_-8px_24px_-12px_rgb(0_0_0/0.18)] lg:hidden">
      <div class="shrink-0">
        <p class="text-xs text-muted-foreground">{{ messages.productCheckout.amountDue }}</p>
        <p class="text-xl font-bold tabular-nums leading-6 tracking-tight">{{ priceSymbol }}{{ payableAmount }}</p>
      </div>
      <Button type="submit" form="product-checkout-form" :class="[payButtonClass, 'min-w-0 flex-1']" :disabled="submitDisabled">{{ submitLabel }}</Button>
    </div>

    <Dialog :open="Boolean(previewImage)" @update:open="(open) => { if (!open) previewImage = null; }">
      <DialogContent :show-close-button="false" class="w-fit! max-w-[calc(100vw-2rem)]! border-0 bg-transparent p-0 shadow-none sm:max-w-[calc(100vw-4rem)]!" @interact-outside="previewImage = null">
        <DialogTitle class="sr-only">{{ messages.productCheckout.imagePreview }}</DialogTitle>
        <div class="relative inline-flex">
          <img v-if="previewImage" :src="previewImage.src" :alt="previewImage.alt" class="max-h-[calc(100dvh-2rem)] max-w-[calc(100vw-2rem)] rounded-md object-contain sm:max-w-[calc(100vw-4rem)]" />
          <DialogClose as-child><Button type="button" variant="ghost" size="icon" class="absolute right-2 top-2 size-8 rounded-full bg-black/55 text-white hover:bg-black/75 hover:text-white" :aria-label="messages.productCheckout.closeImagePreview"><XIcon class="size-4" /></Button></DialogClose>
        </div>
      </DialogContent>
    </Dialog>
    <Dialog :open="clearAddressesDialogOpen" @update:open="(open) => { clearAddressesDialogOpen = open; if (!open) selectedAddress = previousAddressSelection; }">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{{ messages.productCheckout.confirmClearAddressesTitle }}</DialogTitle>
          <DialogDescription>{{ messages.productCheckout.confirmClearAddressesDescription }}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" @click="clearAddressesDialogOpen = false">{{ messages.productCheckout.cancel }}</Button>
          <Button type="button" variant="destructive" @click="confirmClearSavedAddresses">{{ messages.productCheckout.confirmClearAddresses }}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </main>
</template>

<script lang="ts" setup>
import { ref, computed, watch, onMounted, onBeforeUnmount, nextTick } from "vue";
import { toTypedSchema } from "@vee-validate/zod";
import { Field as VeeField, useForm } from "vee-validate";
import { z } from "zod";
import { CheckIcon, ChevronDownIcon, InfoIcon, ReceiptTextIcon, ShieldCheckIcon, SmartphoneIcon, TicketPercentIcon, TruckIcon, UserRoundIcon, XIcon } from "@lucide/vue";
import { toast } from "vue-sonner";
import { useData } from "vike-vue/useData";
import { usePageContext } from "vike-vue/usePageContext";
import { stripLocalePrefix } from "@/lib/i18n/locale-path";
import PublicNav from "@/components/storefront/PublicNav.vue";
import StorefrontBrand from "@/components/storefront/StorefrontBrand.vue";
import StorefrontFooter from "@/components/storefront/StorefrontFooter.vue";
import BuyerFormFields from "@/components/storefront/BuyerFormFields.vue";
import PaymentMarks from "@/components/storefront/PaymentMarks.vue";
import { brandsForMethod, hasDeviceWallet } from "@/lib/payment-brands";
import { coverGradient } from "@/lib/cover-palette";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import defaultProductImage from "@/assets/product_img.jpg?url";
import { clearLocalAddresses, getLocalAddresses, saveLocalAddress, type LocalAddress } from "@/lib/local-addresses";
import { useStorefrontPreferences } from "@/lib/storefront-preferences";
import { saveGuestOrder } from "@/lib/local-orders";
import { cacheQrPayment } from "@/lib/payment-utils";
import { getOrCreateDeviceId } from "@/lib/device-id";
import { runTelefunc, userErrorMessage } from "@/lib/telefunc-client";
import { parseBuyerFormJson } from "@/lib/buyer-form";

import { onValidateSupplierAccount } from "@/server/supplier/validate.telefunc";
import { onGetCheckoutEligibility } from "@/server/payment/checkout-eligibility.telefunc";
import { onCreateAddress, onListAddresses } from "@/server/address/index.telefunc";
import { onPreviewDiscount } from "@/server/discount/preview.telefunc";
import { onCreatePayment } from "@/server/payment/checkout.telefunc";
import type { PaymentChannel, PaymentProviderKind } from "@/server/payment/registry";
import type { Data } from "./+data.server";
import { CURRENCY_META, DEFAULT_STORE_CURRENCY, isStoreCurrency, type StoreCurrency } from "@/lib/currency";
const { messages, t, currency } = useStorefrontPreferences();
const data = useData<Data>();
const coverLoaded = ref(false);
watch(() => data.description, () => { void nextTick(() => enableDescriptionImageLazy()); });

const pageContext = usePageContext() as ReturnType<typeof usePageContext> & { user?: { id: string; email?: string | null } | null };
const preferEn = computed(() => stripLocalePrefix(pageContext.urlPathname || "/").locale === "en");

const displayName = computed(() => {
  const en = (data as { nameEn?: string | null }).nameEn;
  return preferEn.value && en ? en : data.name;
});
const displaySubtitle = computed(() => {
  const en = (data as { subtitleEn?: string | null }).subtitleEn;
  if (preferEn.value && en) return en;
  return data.subtitle;
});
const displayDescription = computed(() => {
  const en = (data as { descriptionEn?: string | null }).descriptionEn;
  if (preferEn.value && en) return en;
  return data.description;
});

const user = pageContext.user ?? null;
const loginHref = computed(() => `/login?redirect=${encodeURIComponent(pageContext.urlOriginal || `/product/${data.slug}`)}`);

const selectedSkuId = ref(String(data.skus[0]?.id ?? ""));
const selectedSku = computed(() => data.skus.find((s) => String(s.id) === selectedSkuId.value) ?? data.skus[0]);
const quantity = ref(1);

const priceCurrency = computed<StoreCurrency>(() => {
  const skuCur = selectedSku.value && (selectedSku.value as { currency?: string }).currency;
  if (skuCur && isStoreCurrency(skuCur)) return skuCur;
  if (isStoreCurrency(currency.value)) return currency.value;
  return DEFAULT_STORE_CURRENCY;
});

const priceSymbol = computed(() => CURRENCY_META[priceCurrency.value]?.symbol ?? "RM");
const priceCurrencyFallbackNotice = computed(() => {
  if (!selectedSku.value || priceCurrency.value === data.preferredCurrency) return "";
  return preferEn.value
    ? `No ${data.preferredCurrency} regional price is configured for this option; showing ${priceCurrency.value}.`
    : `此规格未设置 ${data.preferredCurrency} 区域价，当前按 ${priceCurrency.value} 标价。`;
});

function skuPriceSymbol(sku: Data["skus"][number]): string {
  const cur = (sku as { currency?: string }).currency;
  if (cur && isStoreCurrency(cur)) return CURRENCY_META[cur]?.symbol ?? "RM";
  return priceSymbol.value;
}

// 统一的面板 / 步骤编号样式，集中在这里改
const panelClass = "rounded-2xl border border-border bg-card";
const stepClass = "grid size-6 shrink-0 place-items-center rounded-lg bg-brand text-xs font-bold tabular-nums text-white";
const payButtonClass = "h-12 rounded-xl bg-brand text-base font-semibold text-white shadow-lg shadow-brand/30 hover:bg-brand/90 disabled:shadow-none";

function skuTileClass(sku: Data["skus"][number]) {
  if (String(sku.id) === selectedSkuId.value) return "border-brand bg-brand text-white shadow-lg shadow-brand/25";
  if (sku.availableStock === 0) return "border-dashed border-foreground/20 bg-transparent text-muted-foreground";
  return "border-border bg-card hover:border-brand/60 hover:shadow-md";
}

// 只有一个 SKU 时不显示「选择金额」面板，后面的步骤编号顺延
const hasSkuPanel = computed(() => data.skus.length > 1);
const infoStep = computed(() => (hasSkuPanel.value ? 2 : 1));
const payStep = computed(() => infoStep.value + 1);

// 手机端 SKU 折叠：超过这个数量时默认只显示前几个（已选中的始终显示），桌面端不受影响
const SKU_COLLAPSED_COUNT = 6;
const skuExpanded = ref(false);

function isSkuCollapsed(sku: Data["skus"][number], index: number): boolean {
  if (skuExpanded.value || data.skus.length <= SKU_COLLAPSED_COUNT) return false;
  return index >= SKU_COLLAPSED_COUNT && String(sku.id) !== selectedSkuId.value;
}

const skuToggleLabel = computed(() => {
  if (skuExpanded.value) return preferEn.value ? "Show less" : "收起";
  return preferEn.value ? `Show all ${data.skus.length} options` : `展开全部 ${data.skus.length} 个选项`;
});

function buyerFormStorageKey(productId: number | string, skuId: number | string) {
  return `cffk:buyer-form:${productId}:${skuId}`;
}

function loadSavedBuyerForm(productId: number | string, skuId: number | string) {
  try {
    const raw = localStorage.getItem(buyerFormStorageKey(productId, skuId));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, string>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveBuyerForm(productId: number | string, skuId: number | string, values: Record<string, string>) {
  try {
    const cleaned: Record<string, string> = {};
    for (const [k, v] of Object.entries(values || {})) {
      const val = String(v ?? "").trim();
      if (val) cleaned[k] = val;
    }
    if (Object.keys(cleaned).length) {
      localStorage.setItem(buyerFormStorageKey(productId, skuId), JSON.stringify(cleaned));
    }
  } catch {
    /* ignore */
  }
}

const contactValue = ref(user?.email ?? "");
const buyerNote = ref(""); // 备注栏已移除，提交时仍传空字符串以兼容后端
const formValues = ref<Record<string, string>>({});

watch(
  selectedSkuId,
  (skuId) => {
    const saved = loadSavedBuyerForm(data.id, skuId);
    formValues.value = { ...saved };
  },
  { immediate: true },
);

watch(
  formValues,
  (v) => {
    saveBuyerForm(data.id, selectedSkuId.value, v);
  },
  { deep: true },
);

const buyerFormFields = computed(() => {
  const raw =
    (data as { buyerFormJson?: string | null }).buyerFormJson
    || (selectedSku.value as { buyerFormJson?: string } | undefined)?.buyerFormJson
    || "";
  const parsed = parseBuyerFormJson(raw);
  return parsed.fields
    .map((f, i) => ({
      ...f,
      key: f.key && /^[a-z][a-z0-9_]{0,31}$/.test(f.key) ? f.key : `field_${i + 1}`,
      label: f.label || f.key || `Field ${i + 1}`,
    }))
    .filter((f) => Boolean(f.label));
});

const loading = ref(false);
function paymentMethodsForCurrency(selectedCurrency: StoreCurrency) {
  const map = data.paymentMethodsByCurrency as Partial<Record<StoreCurrency, typeof data.paymentMethods>> | undefined;
  if (map) return map[selectedCurrency] ?? [];
  return (data.paymentMethods ?? []).filter((method) => method.currency === selectedCurrency);
}
const methods = ref(paymentMethodsForCurrency(priceCurrency.value));
const selectedMethod = ref(methods.value[0]?.key ?? "");
watch(priceCurrency, (selectedCurrency) => {
  methods.value = paymentMethodsForCurrency(selectedCurrency);
  if (!methods.value.some((method) => method.key === selectedMethod.value)) {
    selectedMethod.value = methods.value[0]?.key ?? "";
  }
  discountPreview.value = null;
});
const requiresPayment = computed(() => Number(selectedSku.value?.price ?? 0) > 0);
const availableStock = computed(() => selectedSku.value?.availableStock ?? null);
const isOutOfStock = computed(() => availableStock.value === 0);
const discountCode = ref("");
const discountOpen = ref(false);
const discountApplying = ref(false);
const discountPreview = ref<{ code: string; originalAmount: number; discountAmount: number; finalAmount: number } | null>(null);
const eligibilityMessage = ref("");

function openDiscount() {
  discountOpen.value = true;
  void nextTick(() => document.getElementById("checkout-discount")?.focus());
}

// 切换 SKU 后旧的优惠预览已不适用，清掉，避免底部按钮显示过期金额
watch(selectedSkuId, () => { discountPreview.value = null; });

// 未登录时按钮保持可点，点击后由 submit() 跳转登录
const submitDisabled = computed(
  () => loading.value || (Boolean(user) && (isOutOfStock.value || (requiresPayment.value && !methods.value.length))),
);
const submitLabel = computed(() => {
  const m = messages.value.productCheckout;
  if (!user) return m.loginRequired || "Sign in first";
  if (loading.value) return m.processingOrder;
  if (isOutOfStock.value) return messages.value.storefront.outOfStock;
  return requiresPayment.value ? m.submitAndPay : m.createFreeOrder;
});
// 应付金额：有优惠预览时用优惠后金额，否则用当前 SKU 价格（总计和手机端底栏共用）
const selectedPaymentMethod = computed(() => methods.value.find((item) => item.key === selectedMethod.value) ?? null);
function minorAmountFromDisplay(value: unknown) {
  const decimals = CURRENCY_META[priceCurrency.value].decimals;
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) return 0;
  return Math.round(amount * (10 ** decimals));
}
function feeForPaymentMethod(item: (typeof methods.value)[number], baseMinor: number) {
  if (item.feeBearer !== "CUSTOMER") return 0;
  if (item.pricingMode === "ADD_PERCENT" || item.pricingMode === "ADD_PERCENT_FIXED") {
    return Math.ceil((baseMinor * Math.max(0, item.percentBps ?? 0)) / 10_000)
      + (item.pricingMode === "ADD_PERCENT_FIXED" ? Math.max(0, item.fixedMinor ?? 0) : 0);
  }
  if (item.pricingMode === "ADD_FIXED") return Math.max(0, item.fixedMinor ?? 0);
  return 0;
}
function formatMinorAmount(value: number) {
  const decimals = CURRENCY_META[priceCurrency.value].decimals;
  return (value / (10 ** decimals)).toFixed(decimals);
}
const baseAmountMinor = computed(() => minorAmountFromDisplay(discountPreview.value?.finalAmount ?? selectedSku.value?.price));
// 付款方式列表：附带包含的品牌和该方式的手续费
const methodOptions = computed(() =>
  methods.value.map((item) => ({
    ...item,
    brands: brandsForMethod(item),
    feeMinor: feeForPaymentMethod(item, baseAmountMinor.value),
  })),
);
const selectedHasWallet = computed(() => hasDeviceWallet(methodOptions.value.find((item) => item.key === selectedMethod.value)?.brands ?? []));
const allBrands = computed(() => [...new Set(methodOptions.value.flatMap((item) => item.brands))]);
const selectedPaymentFeeMinor = computed(() => {
  const method = selectedPaymentMethod.value;
  if (!method || !requiresPayment.value) return 0;
  return feeForPaymentMethod(method, baseAmountMinor.value);
});
const selectedPaymentFeeAmount = computed(() => formatMinorAmount(selectedPaymentFeeMinor.value));
const payableAmount = computed(() => formatMinorAmount(baseAmountMinor.value + selectedPaymentFeeMinor.value));
const orderInfoTitle = computed(() => (preferEn.value ? "Order details" : "订单信息"));
// 右栏整体放得下当前屏幕时才吸顶；放不下（例如很长的地址表单）就随页面滚动
const asideRef = ref<HTMLElement | null>(null);
const asideFits = ref(false);
let asideObserver: ResizeObserver | null = null;
function measureAside() {
  const el = asideRef.value;
  if (el) asideFits.value = el.offsetHeight <= window.innerHeight - 56 - 24;
}

// 商品头部渐变：客户端从封面取色
const bannerGradient = ref<string | null>(null);
async function loadBannerGradient() {
  const src = data.coverImage || defaultProductImage;
  bannerGradient.value = null;
  const result = await coverGradient(src);
  if (src === (data.coverImage || defaultProductImage)) bannerGradient.value = result;
}
watch(() => data.coverImage, () => { void loadBannerGradient(); });
onMounted(() => {
  void loadBannerGradient();
  if (asideRef.value) {
    asideObserver = new ResizeObserver(measureAside);
    asideObserver.observe(asideRef.value);
  }
  window.addEventListener("resize", measureAside);
});
onBeforeUnmount(() => {
  asideObserver?.disconnect();
  window.removeEventListener("resize", measureAside);
});
const LOW_STOCK_THRESHOLD = 10;
const isLowStock = computed(() => availableStock.value !== null && availableStock.value > 0 && availableStock.value <= LOW_STOCK_THRESHOLD);
// 页面新增的几处文案（其余沿用 messages）
const ui = computed(() => {
  const en = preferEn.value;
  return {
    optionCount: en ? `${data.skus.length} options` : `共 ${data.skus.length} 项`,
    onlyLeft: en ? `Only ${availableStock.value ?? 0} left` : `仅剩 ${availableStock.value ?? 0} 件`,
    express: en ? "Ships to you" : "快递发货",
    pay: en ? "Payment" : "支付方式",
    confirm: en ? "Confirm order" : "确认订单",
    secure: en ? "Secure checkout" : "安全支付",
    records: en ? "Track in My orders" : "订单记录可查",
    haveCode: en ? "Have a discount code?" : "有优惠码？",
    walletHint: en
      ? "Apple Pay / Google Pay appear on the payment page on supported devices and browsers."
      : "支持的设备上，下一步支付页可选 Apple Pay / Google Pay。",
  };
});

type SavedAddress = LocalAddress & { id: string | number; isDefault?: boolean };
const addresses = ref<SavedAddress[]>([]);
const addressesLoading = ref(false);
const selectedAddress = ref("new");
const previousAddressSelection = ref("new");
const clearAddressesDialogOpen = ref(false);
const savingAddress = ref(false);
const previewImage = ref<{ src: string; alt: string } | null>(null);
const descriptionRef = ref<HTMLElement | null>(null);
const buyerFormRef = ref<HTMLElement | null>(null);

const addressSchema = z.object({
  recipientName: z.string().min(1),
  phone: z.string().min(5),
  country: z.string().min(1),
  province: z.string().min(1),
  city: z.string().min(1),
  district: z.string().min(1),
  addressLine: z.string().min(1),
  postalCode: z.string().optional(),
});
const { validate: validateAddress } = useForm({ validationSchema: toTypedSchema(addressSchema), initialValues: { recipientName: "", phone: "", country: "", province: "", city: "", district: "", addressLine: "", postalCode: "" } });
const addressFieldsWithoutPostalCode = [
  { name: "recipientName" as const, label: messages.value.productCheckout.address.recipientName, required: true, autocomplete: "name" },
  { name: "phone" as const, label: messages.value.productCheckout.address.phone, required: true, autocomplete: "tel" },
  { name: "country" as const, label: messages.value.productCheckout.address.country, required: true, autocomplete: "country-name" },
  { name: "province" as const, label: messages.value.productCheckout.address.province, required: true, autocomplete: "address-level1" },
  { name: "city" as const, label: messages.value.productCheckout.address.city, required: true, autocomplete: "address-level2" },
  { name: "district" as const, label: messages.value.productCheckout.address.district, required: true, autocomplete: "address-level3" },
  { name: "addressLine" as const, label: messages.value.productCheckout.address.addressLine, required: true, autocomplete: "street-address" },
];

const purchaseNote = computed(() => data.purchaseNote || messages.value.productCheckout.defaultPurchaseNote);

function enableDescriptionImageLazy() {
  const root = descriptionRef.value;
  if (!root) return;
  root.querySelectorAll("img").forEach((img) => {
    if (!img.getAttribute("loading")) img.setAttribute("loading", "lazy");
    img.style.opacity = "0";
    img.style.transition = "opacity 0.4s ease";
    if (img.complete) img.style.opacity = "1";
    else img.addEventListener("load", () => { img.style.opacity = "1"; }, { once: true });
  });
}

function previewDescriptionImage(e: MouseEvent) {
  const target = e.target as HTMLElement;
  if (target.tagName === "IMG") previewImage.value = { src: (target as HTMLImageElement).src, alt: (target as HTMLImageElement).alt || data.name };
}

// 按页面从上到下的顺序，找出第一个没填的必填项（邮箱 → 收货地址 → 买家表单）
async function findFirstInvalidField(): Promise<HTMLElement | null> {
  if (!contactValue.value.trim()) return document.getElementById("checkout-contactEmail");

  if (selectedSku.value?.deliveryType === "EXPRESS" && (selectedAddress.value === "new" || !addresses.value.length)) {
    const { valid, errors } = await validateAddress();
    if (!valid) {
      const first = addressFieldsWithoutPostalCode.find((f) => errors[f.name]);
      return document.getElementById(`checkout-${first?.name ?? "postalCode"}`);
    }
  }

  const hasMissingBuyerField = buyerFormFields.value.some(
    (f) => (f as { required?: boolean }).required && !String(formValues.value[f.key] ?? "").trim(),
  );
  if (hasMissingBuyerField) {
    const root = buyerFormRef.value;
    const inputs = Array.from(root?.querySelectorAll<HTMLElement>("input:not([type=hidden]), textarea, select") ?? []);
    return inputs.find((el) => !(el as HTMLInputElement).value) ?? root;
  }
  return null;
}

function scrollToField(el: HTMLElement) {
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  // 等滚动动画走完再聚焦，避免手机键盘弹出时打断滚动
  window.setTimeout(() => el.focus({ preventScroll: true }), 300);
}

async function onApplyDiscount() {
  const code = discountCode.value.trim();
  if (!code) return;
  discountApplying.value = true;
  try {
    const result = await runTelefunc(() => onPreviewDiscount({ productId: Number(data.id), productSkuId: Number(selectedSku.value.id), quantity: quantity.value, discountCode: code, currency: priceCurrency.value }), { notifyError: false });
    discountPreview.value = result as typeof discountPreview.value;
  } catch (cause) {
    discountPreview.value = null;
    toast.error(userErrorMessage(cause, messages.value.productCheckout.discountPreviewFailed));
  } finally {
    discountApplying.value = false;
  }
}

async function submit() {
  if (!user) {
    toast.error(messages.value.productCheckout.loginToCheckout || "Sign in before placing an order.");
    window.location.assign(loginHref.value);
    return;
  }
  if (isOutOfStock.value) {
    toast.error(messages.value.productCheckout.insufficientStock);
    return;
  }
  const invalidField = await findFirstInvalidField();
  if (invalidField) {
    toast.error(preferEn.value ? "Please fill in the required fields" : "请先填写必填项");
    scrollToField(invalidField);
    return;
  }
  loading.value = true;
  eligibilityMessage.value = "";
  try {
    const deviceId = getOrCreateDeviceId();
    const chosenMethod = methods.value.find((item) => item.key === selectedMethod.value);
    const payload = {
      productId: Number(data.id),
      productSkuId: Number(selectedSku.value.id),
      quantity: 1,
      paymentProvider: (chosenMethod?.provider ?? data.paymentProviders?.[0]?.provider ?? "HITPAY") as PaymentProviderKind,
      paymentChannel: (chosenMethod?.channel ?? data.paymentProviders?.[0]?.channels?.[0]) as PaymentChannel | undefined,
      contactType: "EMAIL" as const,
      contactValue: contactValue.value,
      buyerNote: buyerNote.value,
      formValues: formValues.value,
      discountCode: discountCode.value.trim() || undefined,
      deviceId,
      currency: priceCurrency.value,
      idempotencyKey: crypto.randomUUID().replace(/-/g, "").slice(0, 32),
    };
    // This endpoint accepts the estimated payable amount only. The authoritative
    // order amount and risk limits are checked again on the server during creation.
    const eligibilityPayload = {
      amountCents: minorAmountFromDisplay(payableAmount.value),
    };
    const elig = await runTelefunc(() => onGetCheckoutEligibility(eligibilityPayload), { notifyError: false }).catch(() => null);
    if (elig && ((elig as { ok?: boolean }).ok === false || (elig as { blockers?: unknown[] }).blockers?.length)) {
      const msg = (elig as { blockers?: { message?: string }[] }).blockers?.[0]?.message || (elig as { message?: string }).message || messages.value.productCheckout.cannotCheckout || "Checkout unavailable";
      eligibilityMessage.value = String(msg);
      loading.value = false;
      return;
    }
    const fields: Record<string, string> = {};
    for (const [key, value] of Object.entries(formValues.value ?? {})) {
      const k = String(key).trim();
      const v = String(value ?? "").trim();
      if (k && v) fields[k] = v;
    }
    if (Object.keys(fields).length && selectedSku.value?.supplierValidationEnabled !== false) {
      const res = await runTelefunc(() =>
        onValidateSupplierAccount({
          productSkuId: payload.productSkuId,
          fields,
        }),
      );
      if (!res.ok) {
        toast.error(res.message || "账号验证失败");
        return;
      }
      if (!res.skip && res.username) {
        toast.success(`已验证：${res.username}`);
      }
    }
    const result = await runTelefunc(() => onCreatePayment(payload as never));
    if (result && typeof result === "object" && "orderNo" in result) {
      saveBuyerForm(data.id, selectedSkuId.value, formValues.value);
      if (!user) {
        saveGuestOrder({ orderNo: String((result as { orderNo: string }).orderNo), email: contactValue.value });
      }
      const payment = (result as { payment?: { mode?: string; url?: string; qrCode?: string } | null }).payment;
      if (payment?.url) window.location.assign(payment.url);
      else if (payment?.qrCode) {
        cacheQrPayment({ orderNo: String((result as { orderNo: string }).orderNo), qrContent: payment.qrCode } as never);
        window.location.assign(`/checkout/qr?order=${encodeURIComponent(String((result as { orderNo: string }).orderNo))}`);
      } else window.location.assign(`/account/order`);
    }
  } catch (cause) {
    toast.error(userErrorMessage(cause, messages.value.productCheckout.orderSubmissionFailed));
  } finally {
    loading.value = false;
  }
}

async function saveCurrentAddress() {
  savingAddress.value = true;
  try {
    toast.message("Use the address form fields then save.");
  } finally {
    savingAddress.value = false;
  }
}

function onAddressSelectionChange(value: unknown) {
  if (value === "clear-local-addresses") {
    previousAddressSelection.value = selectedAddress.value;
    clearAddressesDialogOpen.value = true;
    return;
  }
  if (typeof value === "string") selectedAddress.value = value;
}

function confirmClearSavedAddresses() {
  if (!clearLocalAddresses()) {
    toast.error(messages.value.productCheckout.clearAddressesFailed);
    return;
  }
  addresses.value = [];
  selectedAddress.value = "new";
  clearAddressesDialogOpen.value = false;
  toast.success(messages.value.productCheckout.addressesCleared);
}

async function loadAddresses() {
  if (selectedSku.value?.deliveryType !== "EXPRESS") return;
  addressesLoading.value = true;
  try {
    addresses.value = user ? await runTelefunc(() => onListAddresses(), { notifyError: false }) as SavedAddress[] : getLocalAddresses() as SavedAddress[];
    const preferred = addresses.value.find((item) => item.isDefault) ?? addresses.value[0];
    selectedAddress.value = preferred ? String(preferred.id) : "new";
  } catch (cause) {
    toast.error(userErrorMessage(cause, messages.value.productCheckout.addressLoadFailed));
    selectedAddress.value = "new";
  } finally {
    addressesLoading.value = false;
  }
}

function addressSummary(address: SavedAddress) {
  return `${address.province}${address.city}${address.district}${address.addressLine}`;
}

onMounted(() => {
  enableDescriptionImageLazy();
  void loadAddresses();
  const currentMethods = paymentMethodsForCurrency(priceCurrency.value);
  methods.value = currentMethods;
  if (!currentMethods.some((item) => item.key === selectedMethod.value)) {
    selectedMethod.value = currentMethods[0]?.key ?? "";
  }
});

function channelLabel(channel: string) {
  return ({ web: messages.value.productCheckout.paymentChannels.web, wap: messages.value.productCheckout.paymentChannels.wap, face_to_face: messages.value.productCheckout.paymentChannels.faceToFace, alipay: messages.value.productCheckout.paymentChannels.alipay, wxpay: messages.value.productCheckout.paymentChannels.wxpay } as Record<string, string>)[channel] ?? channel;
}
</script>
