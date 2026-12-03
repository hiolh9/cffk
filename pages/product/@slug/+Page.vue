<template>
  <main class="flex h-dvh flex-col overflow-hidden bg-[#eef1f8] text-foreground dark:bg-background">
    <header class="fixed inset-x-0 top-0 z-50 border-b border-black/5 bg-white dark:border-border dark:bg-background">
      <div class="mx-auto flex h-12 max-w-6xl items-center justify-between gap-2 px-3 sm:h-14 sm:px-5">
        <StorefrontBrand />
        <PublicNav />
      </div>
      <!-- 顶栏底部的渐变细线 -->
      <div class="pointer-events-none absolute inset-x-0 -bottom-px h-0.5 bg-gradient-to-r from-primary via-amber-400 to-primary/20" aria-hidden="true" />
    </header>
    <!-- 手机端：底部留出固定结算栏的高度，避免挡住页脚 -->
    <div class="relative mt-12 flex min-h-0 flex-1 flex-col overflow-y-auto max-lg:pb-[calc(5rem_+_env(safe-area-inset-bottom))] sm:mt-14">
      <!-- 背景光斑：给页面一点色彩层次，不影响点击 -->
      <div class="pointer-events-none absolute inset-x-0 top-0 h-[30rem] overflow-hidden" aria-hidden="true">
        <div class="absolute -left-32 -top-32 size-[26rem] rounded-full bg-primary/15 blur-3xl" />
        <div class="absolute -right-24 top-16 size-80 rounded-full bg-amber-300/25 blur-3xl" />
      </div>
      <section class="relative mx-auto grid w-full max-w-6xl flex-1 grid-cols-1 gap-x-6 gap-y-5 px-3 pb-10 pt-3 sm:px-5 sm:pt-5 lg:grid-cols-[minmax(0,1fr)_22rem] lg:grid-rows-[auto_auto_1fr]">
        <!-- 商品横幅：封面模糊成背景 + 暗色渐变保证文字可读 -->
        <div class="min-w-0 lg:col-start-1 lg:row-start-1">
          <div class="relative isolate overflow-hidden rounded-2xl bg-slate-900 text-white shadow-[0_18px_40px_-18px_rgba(15,23,42,0.55)]">
            <img :src="data.coverImage || defaultProductImage" alt="" aria-hidden="true" decoding="async" class="absolute inset-0 -z-20 h-full w-full scale-125 object-cover opacity-70 blur-2xl" />
            <div class="absolute inset-0 -z-10 bg-gradient-to-br from-slate-950/85 via-slate-900/70 to-primary/60" aria-hidden="true" />
            <div class="absolute inset-0 -z-10 opacity-40 [background-image:radial-gradient(circle_at_1px_1px,rgba(255,255,255,0.35)_1px,transparent_0)] [background-size:16px_16px] [mask-image:linear-gradient(to_left,black,transparent_70%)]" aria-hidden="true" />
            <div class="flex items-center gap-4 p-4 sm:gap-5 sm:p-6">
              <button
                type="button"
                class="relative size-20 shrink-0 overflow-hidden rounded-2xl bg-white/10 shadow-2xl shadow-black/40 ring-2 ring-white/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:size-28"
                :aria-label="displayName"
                @click="previewImage = { src: data.coverImage || defaultProductImage, alt: displayName }"
              >
                <div v-if="!coverLoaded" class="absolute inset-0 animate-pulse bg-white/20" aria-hidden="true" />
                <img
                  :src="data.coverImage || defaultProductImage"
                  :alt="displayName"
                  width="128"
                  height="128"
                  loading="eager"
                  decoding="async"
                  fetchpriority="high"
                  class="h-full w-full object-cover transition-opacity duration-300"
                  :class="coverLoaded ? 'opacity-100' : 'opacity-0'"
                  @load="coverLoaded = true"
                  @error="coverLoaded = true"
                />
              </button>
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-1.5">
                  <span :class="chipClass">{{ data.categoryName || messages.productCheckout.defaultCategory }}</span>
                  <span v-if="selectedSku.deliveryType === 'EXPRESS'" :class="chipClass"><TruckIcon class="size-3" aria-hidden="true" />{{ ui.express }}</span>
                  <span v-if="isOutOfStock" class="inline-flex items-center rounded-full bg-red-500/30 px-2.5 py-0.5 text-xs font-medium text-red-50 ring-1 ring-red-300/50 backdrop-blur">{{ messages.storefront.outOfStock }}</span>
                  <span v-else-if="isLowStock" class="inline-flex items-center gap-1 rounded-full bg-amber-400/25 px-2.5 py-0.5 text-xs font-medium text-amber-100 ring-1 ring-amber-300/50 backdrop-blur"><FlameIcon class="size-3" aria-hidden="true" />{{ ui.onlyLeft }}</span>
                </div>
                <h1 class="mt-2 text-xl font-extrabold leading-tight tracking-tight sm:text-3xl">{{ displayName }}</h1>
                <p v-if="displaySubtitle" class="mt-1.5 line-clamp-2 max-w-2xl text-[13px] leading-5 text-white/75 sm:text-sm">{{ displaySubtitle }}</p>
                <p class="mt-3 text-2xl font-extrabold tabular-nums leading-none sm:text-3xl"><span class="mr-0.5 text-sm font-semibold text-amber-300">{{ priceSymbol }}</span>{{ selectedSku.price }}</p>
                <p v-if="priceCurrencyFallbackNotice" class="mt-1.5 text-xs leading-5 text-white/75">{{ priceCurrencyFallbackNotice }}</p>
                <p v-if="selectedSku.deliveryType === 'SUPPLIER'" class="mt-1.5 text-xs leading-5 text-white/75">
                  {{ preferEn ? "Supplier stock is checked live before payment is created." : "提交订单时会先实时向供应商确认库存，通过后才创建付款订单。" }}
                </p>
              </div>
            </div>
          </div>
        </div>
        <!-- 左侧：第 1 步 选择金额（SKU 两列卡片）。DOM 顺序保证手机端是 SKU → 订单 → 描述 -->
        <section v-if="hasSkuPanel" :class="[panelClass, 'min-w-0 p-3 sm:p-5 lg:col-start-1 lg:row-start-2']">
          <div class="flex items-center justify-between gap-3">
            <h2 class="flex items-center gap-2.5 text-base font-bold"><span :class="stepClass">1</span>{{ messages.productCheckout.selectSku || 'Select option' }}</h2>
            <span class="rounded-full bg-muted px-2.5 py-0.5 text-xs tabular-nums text-muted-foreground">{{ ui.optionCount }}</span>
          </div>
          <!-- 手机端超过 SKU_COLLAPSED_COUNT 个时默认折叠，桌面端全部显示 -->
          <div class="mt-3 grid grid-cols-2 gap-2 sm:mt-4 sm:gap-3" role="group" :aria-label="messages.productCheckout.selectSku || 'Select option'">
            <button
              v-for="(sku, index) in data.skus"
              :key="sku.id"
              type="button"
              class="relative flex min-w-0 items-center gap-2 rounded-xl border p-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:gap-3 sm:p-3"
              :class="[
                String(sku.id) === selectedSkuId ? 'border-primary bg-gradient-to-br from-primary/10 to-transparent ring-2 ring-primary/60' : 'border-border bg-background/70 hover:border-primary/50',
                sku.availableStock === 0 ? 'opacity-55' : '',
                isSkuCollapsed(sku, index) ? 'max-lg:hidden' : '',
              ]"
              :aria-pressed="String(sku.id) === selectedSkuId"
              @click="selectedSkuId = String(sku.id)"
            >
              <span class="size-8 shrink-0 overflow-hidden rounded-lg bg-muted ring-1 ring-black/5 sm:size-11">
                <img :src="data.coverImage || defaultProductImage" alt="" aria-hidden="true" loading="lazy" decoding="async" width="44" height="44" class="h-full w-full object-cover" />
              </span>
              <span class="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                <span class="min-w-0 break-words text-[13px] font-semibold leading-5 sm:text-sm">{{ sku.name }}</span>
                <span class="shrink-0 text-[13px] font-bold tabular-nums text-brand sm:text-sm" :class="sku.availableStock === 0 ? 'line-through' : ''">{{ skuPriceSymbol(sku) }}{{ sku.price }}</span>
              </span>
              <span v-if="String(sku.id) === selectedSkuId" class="absolute -right-1.5 -top-1.5 grid size-5 place-items-center rounded-full bg-primary text-primary-foreground shadow ring-2 ring-white dark:ring-card"><CheckIcon class="size-3" :stroke-width="3" aria-hidden="true" /></span>
            </button>
          </div>
          <Button v-if="data.skus.length > SKU_COLLAPSED_COUNT" type="button" variant="outline" class="mt-3 h-10 w-full gap-1.5 rounded-xl border-dashed text-sm font-medium text-brand shadow-none lg:hidden" :aria-expanded="skuExpanded" @click="skuExpanded = !skuExpanded">{{ skuToggleLabel }}<ChevronDownIcon class="size-4 transition-transform" :class="skuExpanded ? 'rotate-180' : ''" aria-hidden="true" /></Button>
        </section>
        <!-- 右侧：sticky 窄栏 = 第 2 步 订单信息 + 第 3 步 支付；一个 form 包住两张卡，底部固定栏通过 form 属性提交 -->
        <aside class="min-w-0 self-start lg:col-start-2 lg:row-span-3 lg:row-start-1" :class="heavyForm ? '' : 'lg:sticky lg:top-6'">
          <form id="product-checkout-form" class="grid min-w-0 gap-3" :class="heavyForm ? '' : 'lg:flex lg:max-h-[calc(100dvh-6.5rem)] lg:flex-col'" novalidate @submit.prevent="submit">
            <Card :class="[panelClass, 'gap-3 py-4', heavyForm ? '' : 'lg:min-h-0 lg:flex-1']">
              <CardHeader class="px-5">
                <CardTitle class="flex items-center gap-2.5 text-base font-bold"><span :class="stepClass">{{ infoStep }}</span>{{ orderInfoTitle }}</CardTitle>
              </CardHeader>
              <CardContent class="grid min-w-0 gap-3 px-5" :class="heavyForm ? '' : 'lg:min-h-0 lg:flex-1 lg:overflow-y-auto'">
                <div v-if="!user" class="flex items-start gap-2.5 rounded-xl border border-brand/20 bg-brand-soft p-3 text-sm leading-6">
                  <UserRoundIcon class="mt-1 size-4 shrink-0 text-brand" aria-hidden="true" />
                  <p>
                    <a :href="loginHref" class="font-semibold text-brand underline underline-offset-2">{{ messages.productCheckout.signInLink || 'Sign in' }}</a>
                    — {{ messages.productCheckout.loginToCheckoutHint || 'Sign in to place an order.' }}
                  </p>
                </div>
                <label class="grid min-w-0 gap-2 text-sm font-medium"><span class="flex items-center gap-1"><span class="text-destructive">*</span> {{ messages.productCheckout.contactEmail }}</span><Input id="checkout-contactEmail" v-model="contactValue" type="email" inputmode="email" autocomplete="email" required class="h-10 shadow-none" /></label>
                <FieldSet v-if="selectedSku.deliveryType === 'EXPRESS'" class="min-w-0 gap-4 rounded-lg border bg-muted/40 p-4">
                  <FieldLegend>{{ messages.productCheckout.shippingAddress }}</FieldLegend>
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
                  <div v-if="selectedAddress === 'new' || !addresses.length" class="grid gap-4 sm:grid-cols-2 lg:grid-cols-1">
                    <VeeField v-for="field in addressFieldsWithoutPostalCode" :key="field.name" v-slot="{ componentField, errors }" :name="field.name" :validate-on-input="true">
                      <Field :data-invalid="errors.length > 0">
                        <FieldLabel :for="`checkout-${field.name}`"><span v-if="field.required" class="text-destructive">*</span> {{ field.label }}</FieldLabel>
                        <Input :id="`checkout-${field.name}`" v-bind="componentField" :autocomplete="field.autocomplete" :aria-invalid="errors.length > 0" class="h-11 bg-background shadow-none" />
                        <FieldError v-if="errors.length" :errors="errors" />
                      </Field>
                    </VeeField>
                    <div class="grid gap-4 sm:col-span-2 lg:col-span-1">
                      <VeeField v-slot="{ componentField, errors }" name="postalCode" :validate-on-input="true">
                        <Field :data-invalid="errors.length > 0">
                          <FieldLabel for="checkout-postalCode">{{ messages.productCheckout.address.postalCode }}</FieldLabel>
                          <Input id="checkout-postalCode" v-bind="componentField" autocomplete="postal-code" :aria-invalid="errors.length > 0" class="h-11 bg-background shadow-none" />
                          <FieldError v-if="errors.length" :errors="errors" />
                        </Field>
                      </VeeField>
                      <Button type="button" variant="outline" class="h-11 w-full shadow-none" :disabled="savingAddress" @click="saveCurrentAddress">{{ savingAddress ? messages.productCheckout.savingAddress : messages.productCheckout.saveAddress }}</Button>
                    </div>
                  </div>
                </FieldSet>
                <div v-if="buyerFormFields.length" ref="buyerFormRef">
                  <BuyerFormFields v-model="formValues" :fields="buyerFormFields" />
                </div>
              </CardContent>
            </Card>
            <Card :class="[panelClass, 'gap-3 py-4 lg:shrink-0']">
              <CardHeader class="px-5">
                <CardTitle class="flex items-center gap-2.5 text-base font-bold"><span :class="stepClass">{{ payStep }}</span>{{ requiresPayment ? ui.pay : ui.confirm }}</CardTitle>
              </CardHeader>
              <CardContent class="grid min-w-0 gap-3 px-5">
                <p v-if="requiresPayment && !methods.length" class="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">{{ messages.productCheckout.noPaymentMethod }}</p>
                <div v-if="methods.length">
                  <div class="grid grid-cols-2 gap-2" role="group" :aria-label="messages.productCheckout.paymentMethod">
                    <Button v-for="item in methods" :key="item.key" type="button" :variant="selectedMethod === item.key ? 'default' : 'outline'" class="h-auto min-h-10 justify-start whitespace-normal rounded-lg px-3 py-1.5 text-left text-sm leading-5 shadow-none" :aria-pressed="selectedMethod === item.key" @click="selectedMethod = item.key">
                      <span class="flex w-full items-center justify-between gap-2">
                        <span>{{ item.name }}{{ item.channel ? ` (${channelLabel(item.channel)})` : '' }}</span>
                        <span class="shrink-0 font-bold tabular-nums">{{ priceSymbol }}{{ methodPayableAmount(item) }}</span>
                      </span>
                    </Button>
                  </div>
                </div>
                <div class="grid gap-2 text-sm font-medium">
                  <span class="flex items-center gap-1.5"><TicketPercentIcon class="size-4 text-brand" aria-hidden="true" />{{ messages.productCheckout.discountCode }}</span>
                  <div class="flex gap-2">
                    <Input v-model="discountCode" autocomplete="off" class="h-10 min-w-0 shadow-none" @keydown.enter.prevent="onApplyDiscount" />
                    <Button type="button" variant="outline" class="h-10 shrink-0 shadow-none" :disabled="discountApplying || !discountCode.trim()" @click="onApplyDiscount">{{ discountApplying ? messages.productCheckout.applyingDiscount : messages.productCheckout.applyDiscount }}</Button>
                  </div>
                </div>
                <!-- 应付金额：暗色面板 + 两团柔光，和顶部横幅呼应 -->
                <div class="relative isolate overflow-hidden rounded-xl bg-slate-900 px-3.5 py-3 text-white ring-1 ring-white/10">
                  <div class="pointer-events-none absolute -right-8 -top-10 -z-10 size-32 rounded-full bg-primary/50 blur-2xl" aria-hidden="true" />
                  <div class="pointer-events-none absolute -bottom-12 left-6 -z-10 size-24 rounded-full bg-amber-400/25 blur-2xl" aria-hidden="true" />
                  <div class="grid gap-1.5">
                    <template v-if="discountPreview">
                      <div class="flex justify-between gap-4 text-sm"><span class="text-white/70">{{ messages.productCheckout.originalAmount }}</span><span class="tabular-nums text-white/90">{{ priceSymbol }}{{ discountPreview.originalAmount }}</span></div>
                      <div class="flex justify-between gap-4 text-sm"><span class="text-white/70">{{ t(messages.productCheckout.appliedDiscount, { code: discountPreview.code }) }}</span><span class="tabular-nums text-amber-300">-{{ priceSymbol }}{{ discountPreview.discountAmount }}</span></div>
                    </template>
                    <div v-if="selectedPaymentFeeMinor > 0" class="flex justify-between gap-4 text-sm">
                      <span class="text-white/70">{{ preferEn ? "Payment method fee" : "支付方式手续费" }}</span>
                      <span class="tabular-nums text-white/90">{{ priceSymbol }}{{ selectedPaymentFeeAmount }}</span>
                    </div>
                    <div class="flex items-end justify-between gap-4" :class="discountPreview || selectedPaymentFeeMinor > 0 ? 'mt-1 border-t border-white/15 pt-2.5' : ''">
                      <span class="text-sm font-medium text-white/80">{{ messages.productCheckout.amountDue }}</span>
                      <span class="text-3xl font-extrabold tabular-nums leading-none"><span class="mr-0.5 text-base font-semibold text-amber-300">{{ priceSymbol }}</span>{{ payableAmount }}</span>
                    </div>
                  </div>
                </div>
                <p v-if="eligibilityMessage" class="text-sm text-destructive">{{ eligibilityMessage }}</p>
              </CardContent>
              <CardFooter class="flex-col items-stretch gap-2 px-5">
                <!-- 桌面端：提交按钮；手机端由底部固定栏代替 -->
                <Button type="submit" class="h-11 w-full rounded-xl bg-primary text-[15px] font-bold text-primary-foreground shadow-lg shadow-primary/30 hover:bg-primary/90 motion-safe:active:scale-[0.99] max-lg:hidden" :disabled="submitDisabled">{{ submitLabel }}</Button>
                <ul class="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  <li class="flex items-center gap-1"><ShieldCheckIcon class="size-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />{{ ui.secure }}</li>
                  <li class="flex items-center gap-1"><ReceiptTextIcon class="size-3.5 text-brand" aria-hidden="true" />{{ ui.records }}</li>
                </ul>
                
              </CardFooter>
            </Card>
          </form>
        </aside>
        <div class="min-w-0 space-y-5 lg:col-start-1" :class="hasSkuPanel ? 'lg:row-start-3' : 'lg:row-start-2'">
          <section v-if="displayDescription" :class="[panelClass, 'p-5 sm:p-6']">
            <h2 class="flex items-center gap-2.5 text-base font-bold"><span class="h-5 w-1 rounded-full bg-primary" aria-hidden="true" />{{ messages.productCheckout.productDetails }}</h2>
            <!-- eslint-disable vue/no-v-html -->
            <div ref="descriptionRef" class="product-rich-content mt-4 break-words text-sm leading-7 text-foreground [&_a]:text-primary [&_a]:underline [&_blockquote]:my-2 [&_blockquote]:border-l-[3px] [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground [&_h1]:mb-2 [&_h1]:mt-4 [&_h1]:text-2xl [&_h1]:font-bold [&_h2]:mb-2 [&_h2]:mt-4 [&_h2]:text-xl [&_h2]:font-bold [&_h3]:mb-2 [&_h3]:mt-3 [&_h3]:text-[1.1rem] [&_h3]:font-semibold [&_img]:my-4 [&_img]:block [&_img]:h-auto [&_img]:max-w-full [&_img]:cursor-zoom-in [&_img]:rounded-md [&_img]:border [&_li]:my-1 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-6 [&_p]:my-2 [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-6" @click="previewDescriptionImage" v-html="displayDescription" />
            <!-- eslint-enable vue/no-v-html -->
          </section>
          <!-- 购买说明：琥珀色提示块，和主色区分开 -->
          <section class="rounded-2xl border border-amber-200/80 bg-amber-50/90 p-5 text-sm leading-6 dark:border-amber-400/20 dark:bg-amber-500/10 sm:p-6">
            <h2 class="flex items-center gap-2 font-bold text-amber-900 dark:text-amber-100"><InfoIcon class="size-[18px] text-amber-600 dark:text-amber-300" aria-hidden="true" />{{ messages.productCheckout.purchaseInstructions }}</h2>
            <div class="mt-3 grid gap-3 text-amber-950/80 dark:text-amber-50/80">
              <p class="whitespace-pre-wrap">{{ purchaseNote }}</p>
              
            </div>
          </section>
        </div>
      </section>
      <StorefrontFooter />
    </div>
    <!-- 手机端底部固定结算栏：按钮内含价格，通过 form 属性提交上面的表单 -->
    <div class="fixed inset-x-0 bottom-0 z-40 border-t border-black/5 bg-white/90 px-3 pt-2.5 pb-[calc(0.625rem_+_env(safe-area-inset-bottom))] shadow-[0_-8px_24px_-8px_rgba(15,23,42,0.18)] backdrop-blur-md lg:hidden dark:border-border dark:bg-background/90">
      <Button type="submit" form="product-checkout-form" class="h-12 w-full rounded-xl bg-primary text-[15px] font-bold tabular-nums text-primary-foreground shadow-lg shadow-primary/30 hover:bg-primary/90 motion-safe:active:scale-[0.99]" :disabled="submitDisabled">{{ mobileSubmitLabel }}</Button>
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
import { ref, computed, watch, onMounted, nextTick } from "vue";
import { toTypedSchema } from "@vee-validate/zod";
import { Field as VeeField, useForm } from "vee-validate";
import { z } from "zod";
import { CheckIcon, ChevronDownIcon, FlameIcon, InfoIcon, ReceiptTextIcon, ShieldCheckIcon, TicketPercentIcon, TruckIcon, UserRoundIcon, XIcon } from "@lucide/vue";
import { toast } from "vue-sonner";
import { useData } from "vike-vue/useData";
import { usePageContext } from "vike-vue/usePageContext";
import { stripLocalePrefix } from "@/lib/i18n/locale-path";
import PublicNav from "@/components/storefront/PublicNav.vue";
import StorefrontBrand from "@/components/storefront/StorefrontBrand.vue";
import StorefrontFooter from "@/components/storefront/StorefrontFooter.vue";
import BuyerFormFields from "@/components/storefront/BuyerFormFields.vue";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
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

// 统一的面板 / 步骤编号 / 横幅标签样式，集中在这里改
const panelClass = "rounded-2xl border border-white/80 bg-white/85 shadow-[0_10px_30px_-14px_rgba(30,41,90,0.22)] backdrop-blur-sm dark:border-border dark:bg-card/80";
const stepClass = "grid size-7 shrink-0 place-items-center rounded-full bg-primary text-xs font-bold text-primary-foreground shadow-sm shadow-primary/30";
const chipClass = "inline-flex items-center gap-1 rounded-full bg-white/15 px-2.5 py-0.5 text-xs font-medium text-white ring-1 ring-white/25 backdrop-blur";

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
const isStockLimited = computed(() => availableStock.value !== null);
const isOutOfStock = computed(() => availableStock.value === 0);
const purchaseLimit = computed(() => (availableStock.value === null ? 999 : Math.max(1, availableStock.value)));
const discountCode = ref("");
const discountApplying = ref(false);
const discountPreview = ref<{ code: string; originalAmount: number; discountAmount: number; finalAmount: number } | null>(null);
const eligibilityMessage = ref("");

// 切换 SKU 后旧的优惠预览已不适用，清掉，避免底部按钮显示过期金额
watch(selectedSkuId, () => { discountPreview.value = null; });

const submitDisabled = computed(
  () => !user || loading.value || isOutOfStock.value || (requiresPayment.value && !methods.value.length),
);
const submitLabel = computed(() => {
  const m = messages.value.productCheckout;
  if (!user) return m.loginRequired || "Sign in first";
  if (loading.value) return m.processingOrder;
  if (isOutOfStock.value) return messages.value.storefront.outOfStock;
  return requiresPayment.value ? m.submitAndPay : m.createFreeOrder;
});
// 应付金额：有优惠预览时用优惠后金额，否则用当前 SKU 价格（总计卡片和手机端按钮共用）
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
function methodPayableAmount(item: (typeof methods.value)[number]) {
  const baseMinor = minorAmountFromDisplay(discountPreview.value?.finalAmount ?? selectedSku.value?.price);
  return formatMinorAmount(baseMinor + feeForPaymentMethod(item, baseMinor));
}
const selectedPaymentFeeMinor = computed(() => {
  const method = selectedPaymentMethod.value;
  if (!method) return 0;
  const baseMinor = minorAmountFromDisplay(discountPreview.value?.finalAmount ?? selectedSku.value?.price);
  return feeForPaymentMethod(method, baseMinor);
});
const selectedPaymentFeeAmount = computed(() => formatMinorAmount(selectedPaymentFeeMinor.value));
const payableAmount = computed(() => {
  const baseMinor = minorAmountFromDisplay(discountPreview.value?.finalAmount ?? selectedSku.value?.price);
  return formatMinorAmount(baseMinor + selectedPaymentFeeMinor.value);
});
const orderInfoTitle = computed(() => (preferEn.value ? "Order details" : "订单信息"));
// 订单信息较长（要填收货地址，或有买家表单字段）时，右栏不吸顶、不限高，避免卡片里再套一层很小的滚动窗口
const heavyForm = computed(() => selectedSku.value?.deliveryType === "EXPRESS" || buyerFormFields.value.length > 0);
const LOW_STOCK_THRESHOLD = 10;
const isLowStock = computed(() => availableStock.value !== null && availableStock.value > 0 && availableStock.value <= LOW_STOCK_THRESHOLD);
// 页面新增的几处文案（其余沿用 messages）
const ui = computed(() => {
  const en = preferEn.value;
  return {
    optionCount: en ? `${data.skus.length} options` : `共 ${data.skus.length} 项`,
    onlyLeft: en ? `Only ${availableStock.value ?? 0} left` : `仅剩 ${availableStock.value ?? 0} 件`,
    express: en ? "Ships to you" : "快递发货",
    pay: en ? "Payment" : "支付",
    confirm: en ? "Confirm order" : "确认订单",
    secure: en ? "Secure checkout" : "安全支付",
    records: en ? "Track in My orders" : "订单记录可查",
  };
});
// 手机端按钮：正常可下单时在文字后面附上应付金额
const mobileSubmitLabel = computed(() => {
  if (!user || loading.value || isOutOfStock.value || !requiresPayment.value) return submitLabel.value;
  return `${submitLabel.value} · ${priceSymbol.value}${payableAmount.value}`;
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
type AddressForm = z.infer<typeof addressSchema>;
const { handleSubmit, defineField, validate: validateAddress } = useForm({ validationSchema: toTypedSchema(addressSchema), initialValues: { recipientName: "", phone: "", country: "", province: "", city: "", district: "", addressLine: "", postalCode: "" } });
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
const deliveryHint = computed(() => {
  if (selectedSku.value?.deliveryType === "EXPRESS") return data.manualDeliveryHint || messages.value.productCheckout.defaultExpressDeliveryHint;
  return data.manualDeliveryHint || messages.value.productCheckout.defaultManualDeliveryHint;
});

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
