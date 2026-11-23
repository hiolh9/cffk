<template>
  <!-- Full row: a deep, icon-coloured card. Compact row: a calm list item for use inside panels. -->
  <a
    :href="href"
    class="row group outline-none"
    :class="[
      compact
        ? 'row-compact flex items-center gap-3 rounded-xl p-2 focus-visible:ring-2 focus-visible:ring-brand'
        : 'row-full relative flex items-center gap-3 rounded-2xl p-2.5 text-white sm:gap-3.5 sm:p-3 focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-background',
      hue ? 'has-hue' : '',
      soldOut ? 'is-sold' : '',
    ]"
    :style="hue ? { '--hue': hue } : undefined"
  >
    <template v-if="!compact">
      <span class="art" aria-hidden="true"><img :src="image" alt="" /></span>
      <span class="sheen" aria-hidden="true"><i /></span>
    </template>
    <div
      class="icon relative shrink-0 overflow-hidden bg-black/20"
      :class="compact ? 'size-12 rounded-xl' : 'size-16 rounded-xl sm:size-20 sm:rounded-2xl'"
    >
      <img
        :src="image"
        :alt="name"
        class="size-full object-cover"
        :class="soldOut ? 'opacity-60 grayscale' : ''"
        loading="lazy"
        :width="compact ? 48 : 80"
        :height="compact ? 48 : 80"
      />
    </div>

    <!-- Compact -->
    <div v-if="compact" class="min-w-0 flex-1">
      <h3 class="line-clamp-2 text-sm font-semibold leading-snug">{{ name }}</h3>
      <p class="m-0 mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
        <span class="text-[11px] font-semibold opacity-70">{{ currencySymbol }}</span>{{ price }}
        <span v-if="badge" class="rounded bg-red-600 px-1 py-0.5 text-[10px] font-bold leading-none text-white">{{ badge }}</span>
        <span v-if="soldOut" class="font-medium text-muted-foreground">{{ stockLabel }}</span>
        <span v-else-if="lowStock" class="font-medium text-red-500">{{ lowStockLabel }}</span>
      </p>
    </div>

    <!-- Full -->
    <div v-else class="flex min-w-0 flex-1 flex-col justify-between self-stretch py-0.5">
      <div>
        <h3 class="line-clamp-2 text-sm font-semibold leading-snug">{{ name }}</h3>
        <p v-if="subtitle" class="m-0 mt-0.5 line-clamp-1 text-xs text-white/70">{{ subtitle }}</p>
      </div>
      <div class="mt-2 flex items-end justify-between gap-2">
        <span class="text-[17px] font-bold leading-none tabular-nums">
          <span class="mr-0.5 text-[11px] font-semibold text-white/70">RM</span>{{ price }}
        </span>
        <span v-if="soldOut" class="text-[11px] font-semibold text-white/70">{{ stockLabel }}</span>
        <span v-else-if="badge" class="rounded-md bg-white px-1.5 py-1 text-[11px] font-extrabold leading-none text-red-600 shadow-sm">{{ badge }}</span>
        <span v-else-if="lowStock" class="text-[11px] font-bold text-amber-200">{{ lowStockLabel }}</span>
        <span v-else-if="stockLabel" class="truncate text-[11px] text-white/60">{{ stockLabel }}</span>
      </div>
    </div>
  </a>
</template>

<script lang="ts" setup>
import { CURRENCY_META, type StoreCurrency } from "@/lib/currency";
import { computed } from "vue";

const DEFAULT_CURRENCY: StoreCurrency = "MYR";

const props = defineProps<{
  href: string;
  name: string;
  subtitle?: string | null;
  image: string;
  price: string | number;
  currency?: StoreCurrency | string;
  badge?: string | null;
  soldOut?: boolean;
  stock?: number;
  lowStock?: boolean;
  lowStockLabel?: string;
  stockLabel?: string;
  hue?: string;
  compact?: boolean;
}>();

const resolvedCurrency = computed<StoreCurrency>(() => {
  const normalized = props.currency?.trim().toUpperCase() as StoreCurrency | undefined;
  if (normalized && normalized in CURRENCY_META) {
    return normalized;
  }
  return DEFAULT_CURRENCY;
});

const currencySymbol = computed(
  () => CURRENCY_META[resolvedCurrency.value]?.symbol ?? "RM",
);
</script>

<style scoped>
/*
 * Colour recipe (works in light AND dark themes, so no theme selectors are needed):
 * the card is always a deep shade of the icon's colour with white text. A neutral slate card shows first and the
 * coloured layer fades in over it once the icon colour is known. Only transform/opacity animate.
 */
.row {
  --h: var(--hue, #64748b);
  --deep: color-mix(in oklab, var(--h) 30%, #070a12);
  --mid: color-mix(in oklab, var(--h) 52%, #070a12);
  -webkit-tap-highlight-color: transparent;
}
.row img {
  transition: transform 0.5s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.3s ease;
}

/* ---------- full ---------- */
.row-full {
  isolation: isolate;
  background: linear-gradient(115deg, #2c3446, #161b27);
  box-shadow: 0 10px 22px -16px rgb(8 12 24 / 0.7);
  transition: transform 0.35s cubic-bezier(0.22, 1, 0.36, 1);
}
.row-full::before,
.row-full::after {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: inherit;
  pointer-events: none;
}
.row-full::before {
  z-index: -1;
  background:
    radial-gradient(90% 150% at 0% 0%, rgb(255 255 255 / 0.1), transparent 62%),
    linear-gradient(115deg, var(--mid), var(--deep));
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.14);
  opacity: 0;
  transition: opacity 0.7s ease;
}
.row-full.has-hue::before {
  opacity: 1;
}
.row-full::after {
  z-index: -2;
  box-shadow: 0 20px 32px -14px color-mix(in oklab, var(--h) 75%, transparent);
  opacity: 0;
  transition: opacity 0.35s ease;
}
.row-full .icon {
  box-shadow: 0 0 0 1px rgb(255 255 255 / 0.22), 0 8px 16px -8px rgb(0 0 0 / 0.6);
}
.row-full.is-sold {
  filter: saturate(0.3) brightness(0.9);
}

/* ---------- compact ---------- */
.row-compact {
  transition: background-color 0.25s ease;
}
.row-compact .icon {
  box-shadow: 0 0 0 1px rgb(0 0 0 / 0.06), 0 6px 14px -6px color-mix(in oklab, var(--h) 75%, transparent);
}
.row-compact.is-sold {
  opacity: 0.6;
}

@media (hover: hover) {
  .row-full:hover {
    transform: translateY(-3px);
  }
  .row-full:hover::after {
    opacity: 1;
  }
  .row:hover .icon img {
    transform: scale(1.07);
  }
  .row-compact:hover {
    background-color: color-mix(in oklab, var(--h) 13%, transparent);
  }
}
/* Blurred copy of the game icon glows behind the card: gives every card its own texture and keeps working
   even when the icon colour cannot be read. Fades out toward the text. */
.art {
  position: absolute;
  inset: 0;
  z-index: -1;
  border-radius: inherit;
  overflow: hidden;
  pointer-events: none;
  opacity: 0.4;
  -webkit-mask-image: linear-gradient(90deg, #000 0%, transparent 80%);
  mask-image: linear-gradient(90deg, #000 0%, transparent 80%);
}
.art img {
  position: absolute;
  left: -8%;
  top: -35%;
  width: 62%;
  height: 170%;
  max-width: none;
  object-fit: cover;
  filter: blur(18px) saturate(1.7);
  transform: scale(1.15);
}
/* One light sweep on hover; transform only. */
.sheen {
  position: absolute;
  inset: 0;
  z-index: 1;
  border-radius: inherit;
  overflow: hidden;
  pointer-events: none;
}
.sheen i {
  position: absolute;
  top: -20%;
  bottom: -20%;
  left: 0;
  width: 36%;
  background: linear-gradient(100deg, transparent, rgb(255 255 255 / 0.2), transparent);
  transform: translateX(-150%) skewX(-18deg);
}
@media (hover: hover) {
    .row-full:hover .sheen i {
    transform: translateX(400%) skewX(-18deg);
    transition: transform 0.85s cubic-bezier(0.22, 1, 0.36, 1);
  }
}

.row-full:active {
  transform: scale(0.985);
  transition-duration: 0.12s;
}

@media (prefers-reduced-motion: reduce) {
  .row-full,
  .row-full::before,
  .row-full::after,
  .row-compact,
  .row img {
    transition: none;
  }
  .row-full:hover,
  .row-full:active {
    transform: none;
  }
  .sheen {
    display: none;
  }
}
</style>
