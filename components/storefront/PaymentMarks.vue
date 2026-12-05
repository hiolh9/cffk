<template>
  <span class="flex flex-wrap items-center gap-1" role="list">
    <span v-for="id in brands" :key="id" role="listitem" class="inline-flex">
      <!-- 有标识文件就用图片（统一高度） -->
      <img v-if="assets[id]" :src="assets[id]" :alt="PAYMENT_BRAND_LABELS[id]" :title="PAYMENT_BRAND_LABELS[id]" :width="size === 'lg' ? 44 : 38" :height="size === 'lg' ? 28 : 24" class="w-auto" :class="size === 'lg' ? 'h-7' : 'h-6'" />
      <!-- 没有文件时用本站字体写出名称 -->
      <span v-else :class="size === 'lg' ? 'h-7' : 'h-6'" class="inline-flex items-center whitespace-nowrap rounded-[5px] border border-black/10 bg-white px-1 text-[11px] font-medium leading-none text-neutral-700">{{ PAYMENT_BRAND_LABELS[id] }}</span>
    </span>
  </span>
</template>

<script lang="ts" setup>
import { PAYMENT_BRAND_LABELS, type PaymentBrandId } from "@/lib/payment-brands";

defineProps<{ brands: PaymentBrandId[]; size?: "md" | "lg" }>();

// 标识文件放在 src/assets/payments/，文件名用品牌 id，例如 apple-pay.svg、google-pay.svg
const files = import.meta.glob<string>("@/assets/payments/*.{svg,png,webp}", { eager: true, query: "?url", import: "default" });
const assets: Record<string, string> = Object.fromEntries(
  Object.entries(files).map(([path, url]) => [path.split("/").pop()!.replace(/\.\w+$/, ""), url]),
);
</script>
