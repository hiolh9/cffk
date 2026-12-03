<template>
  <span class="flex flex-wrap items-center gap-1" role="list">
    <span v-for="id in brands" :key="id" role="listitem" class="inline-flex">
      <!-- 有官方标识文件就用图片（统一高度） -->
      <img v-if="assets[id]" :src="assets[id]" :alt="PAYMENT_BRAND_LABELS[id]" class="h-6 w-auto" />
      <!-- 没有文件时用本站字体写出名称 -->
      <span v-else class="inline-flex h-6 items-center whitespace-nowrap rounded-[5px] border border-black/10 bg-white px-1 text-[11px] font-medium leading-none text-neutral-700">{{ PAYMENT_BRAND_LABELS[id] }}</span>
    </span>
  </span>
</template>

<script lang="ts" setup>
import { PAYMENT_BRAND_LABELS, type PaymentBrandId } from "@/lib/payment-brands";

defineProps<{ brands: PaymentBrandId[] }>();

// 把官方下载的标识放进 src/assets/payments/，文件名用品牌 id，例如 apple-pay.svg、google-pay.svg
const files = import.meta.glob<string>("@/assets/payments/*.{svg,png,webp}", { eager: true, query: "?url", import: "default" });
const assets: Record<string, string> = Object.fromEntries(
  Object.entries(files).map(([path, url]) => [path.split("/").pop()!.replace(/\.\w+$/, ""), url]),
);
</script>
