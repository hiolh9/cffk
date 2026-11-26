<template>
  <main class="min-h-screen bg-background text-foreground">
    <header class="border-b">
      <div class="mx-auto flex h-14 max-w-3xl items-center justify-between gap-3 px-4 sm:h-16 sm:px-6">
        <a :href="homeHref" class="text-sm font-medium text-muted-foreground hover:text-foreground">
          ← {{ isEn ? "Home" : "返回首页" }}
        </a>
        <div class="flex gap-1 rounded-md border p-0.5">
          <button
            type="button"
            class="rounded px-2.5 py-1 text-xs font-medium transition-colors"
            :class="isEn ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground'"
            @click="setPageLang('en')"
          >
            EN
          </button>
          <button
            type="button"
            class="rounded px-2.5 py-1 text-xs font-medium transition-colors"
            :class="!isEn ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground'"
            @click="setPageLang('zh')"
          >
            中文
          </button>
        </div>
      </div>
    </header>

    <article class="mx-auto max-w-3xl px-4 py-8 sm:px-6 sm:py-12">
      <p class="text-xs font-medium uppercase tracking-wider text-muted-foreground">
        {{ isEn ? "About us" : "关于我们" }}
      </p>
      <h1 class="mt-2 text-3xl font-semibold tracking-tight">Sparkpay Digital Services</h1>
      <p class="mt-3 text-base leading-7 text-muted-foreground">
        {{ isEn ? copy.taglineEn : copy.taglineZh }}
      </p>

      <section class="mt-10 rounded-xl border bg-muted/30 p-5 sm:p-6">
        <h2 class="text-sm font-semibold uppercase tracking-wider text-foreground/80">
          {{ isEn ? "Business registration" : "商业注册资料" }}
        </h2>
        <dl class="mt-4 space-y-3 text-sm">
          <div class="flex flex-col gap-0.5 sm:flex-row sm:gap-4">
            <dt class="shrink-0 text-muted-foreground sm:w-40">{{ isEn ? "Legal name" : "法定名称" }}</dt>
            <dd class="font-medium">Sparkpay Digital Services</dd>
          </div>
          <div class="flex flex-col gap-0.5 sm:flex-row sm:gap-4">
            <dt class="shrink-0 text-muted-foreground sm:w-40">{{ isEn ? "SSM / registration no." : "SSM 注册号" }}</dt>
            <dd class="font-medium tabular-nums">202603310655</dd>
          </div>
          <div class="flex flex-col gap-0.5 sm:flex-row sm:gap-4">
            <dt class="shrink-0 text-muted-foreground sm:w-40">{{ isEn ? "Tax / entity ref." : "税务 / 实体编号" }}</dt>
            <dd class="font-medium tabular-nums">PG0596685-T</dd>
          </div>
          <div class="flex flex-col gap-0.5 sm:flex-row sm:gap-4">
            <dt class="shrink-0 text-muted-foreground sm:w-40">{{ isEn ? "Jurisdiction" : "注册地" }}</dt>
            <dd class="font-medium">{{ isEn ? "Malaysia" : "马来西亚" }}</dd>
          </div>
        </dl>
      </section>

      <section class="mt-10">
        <h2 class="text-lg font-semibold tracking-tight">{{ isEn ? "Who we are" : "我们是谁" }}</h2>
        <p v-for="(p, i) in (isEn ? copy.aboutEn : copy.aboutZh)" :key="i" class="mt-3 text-sm leading-7 text-muted-foreground">
          {{ p }}
        </p>
      </section>

      <section class="mt-10">
        <h2 class="text-lg font-semibold tracking-tight">{{ isEn ? "What we offer" : "我们提供什么" }}</h2>
        <ul class="mt-3 list-disc space-y-2 pl-5 text-sm leading-7 text-muted-foreground">
          <li v-for="(item, i) in (isEn ? copy.offerEn : copy.offerZh)" :key="i">{{ item }}</li>
        </ul>
      </section>

      <section class="mt-10">
        <h2 class="text-lg font-semibold tracking-tight">{{ isEn ? "Contact & support" : "联系与客服" }}</h2>
        <p class="mt-3 text-sm leading-7 text-muted-foreground">
          {{ isEn ? copy.contactIntroEn : copy.contactIntroZh }}
        </p>
        <div class="mt-5 grid gap-3 sm:grid-cols-2">
          <a
            href="https://wa.me/60109349681"
            target="_blank"
            rel="noopener noreferrer"
            class="flex items-start gap-3 rounded-xl border bg-background p-4 shadow-sm transition-colors hover:border-brand/40"
          >
            <span class="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-xs font-bold text-primary">WA</span>
            <span class="min-w-0">
              <span class="block text-sm font-medium">WhatsApp</span>
              <span class="mt-0.5 block text-sm text-muted-foreground tabular-nums">+60 10-934 9681</span>
            </span>
          </a>
          <a
            href="mailto:support@sparkpay.my"
            class="flex items-start gap-3 rounded-xl border bg-background p-4 shadow-sm transition-colors hover:border-brand/40"
          >
            <span class="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-xs font-bold text-primary">@</span>
            <span class="min-w-0">
              <span class="block text-sm font-medium">Email</span>
              <span class="mt-0.5 block break-all text-sm text-muted-foreground">support@sparkpay.my</span>
            </span>
          </a>
          <div class="flex items-start gap-3 rounded-xl border bg-background p-4 shadow-sm sm:col-span-2">
            <span class="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-xs font-bold text-primary">微</span>
            <span class="min-w-0">
              <span class="block text-sm font-medium">{{ isEn ? "WeChat" : "微信" }}</span>
              <span class="mt-0.5 block text-sm text-muted-foreground">jsh60198</span>
            </span>
          </div>
        </div>
      </section>

      <section class="mt-10 rounded-xl border border-dashed p-5 text-sm leading-7 text-muted-foreground">
        <p>{{ isEn ? copy.noticeEn : copy.noticeZh }}</p>
      </section>

      <nav class="mt-12 flex flex-wrap gap-4 border-t pt-6 text-sm">
        <a :href="withLocalePrefix('/privacy', localeHref)" class="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
          {{ isEn ? "Privacy Policy" : "隐私政策" }}
        </a>
        <a :href="withLocalePrefix('/terms', localeHref)" class="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
          {{ isEn ? "Terms of Use" : "使用条款" }}
        </a>
        <a :href="withLocalePrefix('/sales', localeHref)" class="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
          {{ isEn ? "Sales & Refund" : "销售与退款" }}
        </a>
      </nav>
    </article>
  </main>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useStorefrontPreferences } from "@/lib/storefront-preferences";
import { withLocalePrefix } from "@/lib/i18n/locale-path";

const { locale } = useStorefrontPreferences();

/** Page language: follow storefront locale, allow local EN/中文 toggle */
const pageLang = ref<"en" | "zh">("en");

watch(
  locale,
  (v) => {
    pageLang.value = v === "en-US" ? "en" : "zh";
  },
  { immediate: true },
);

function setPageLang(next: "en" | "zh") {
  pageLang.value = next;
}

const isEn = computed(() => pageLang.value === "en");
const localeHref = computed(() => (isEn.value ? "en-US" : "zh-CN") as "en-US" | "zh-CN");
const homeHref = computed(() => withLocalePrefix("/", localeHref.value));

const copy = {
  taglineEn: "A registered Malaysian digital services business providing legitimate game top-up and digital goods fulfilment.",
  taglineZh: "在马来西亚注册的正规数字服务商家，提供游戏代充与数字商品交付服务。",
  aboutEn: [
    "Sparkpay Digital Services is a Malaysia-registered sole proprietorship / business focused on digital top-up and related digital goods. We operate an online storefront so customers can order, pay securely, and receive fulfilment through our support team or automated delivery where available.",
    "We aim to keep pricing clear, checkout straightforward, and order support reachable on WhatsApp, email, and WeChat.",
  ],
  aboutZh: [
    "Sparkpay Digital Services 是在马来西亚注册的正规数字服务商，专注游戏代充及相关数字商品。客户可在本站下单、安全支付，并由客服或系统完成发货。",
    "我们注重价格透明、下单流程清晰，并可通过 WhatsApp、邮箱与微信联系客服。",
  ],
  offerEn: [
    "Legitimate game top-up and digital credits (正规代充)",
    "Online checkout with order records for your reference",
    "Customer support via WhatsApp, email, and WeChat",
    "Multi-currency display where configured on the storefront",
  ],
  offerZh: [
    "正规游戏代充与数字点数",
    "在线下单与订单记录，便于查询",
    "WhatsApp、邮箱、微信客服支持",
    "前台可配置多币种价格显示",
  ],
  contactIntroEn: "For order issues, payment questions, or fulfilment status, contact us using any channel below.",
  contactIntroZh: "订单、支付或发货问题，请通过以下任一方式联系我们。",
  noticeEn:
    "Please only use official contacts listed on this page. Sparkpay does not ask customers to transfer funds to personal accounts outside the checkout flow shown on this website.",
  noticeZh:
    "请仅使用本页公布的官方联系方式。Sparkpay 不会要求客户在本站结账流程之外向个人账户转账。",
} as const;
</script>
