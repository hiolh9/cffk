<template>
  <span class="payment-logo" aria-hidden="true">
    <svg v-if="methodKey === 'hitpay_fpx'" viewBox="0 0 104 40" focusable="false">
      <path d="M7 10h15l11 10-11 10H7" fill="none" stroke="#dc2626" stroke-width="5" stroke-linejoin="round" />
      <path d="M18 10h15l11 10-11 10H18" fill="none" stroke="#2563eb" stroke-width="5" stroke-linejoin="round" />
      <text x="48" y="27" fill="#1e3a8a" font-size="20" font-weight="800" letter-spacing="-1">FPX</text>
    </svg>
    <svg v-else-if="methodKey === 'hitpay_duitnow'" viewBox="0 0 112 40" focusable="false">
      <path d="M9 11h13l7 9-7 9H9l7-9z" fill="#ec4899" />
      <path d="M24 11h13l7 9-7 9H24l7-9z" fill="#0ea5e9" />
      <path d="M39 11h13l7 9-7 9H39l7-9z" fill="#84cc16" />
      <text x="63" y="25" fill="#243047" font-size="12" font-weight="700">DuitNow</text>
    </svg>
    <svg v-else-if="methodKey === 'hitpay_touch_n_go'" viewBox="0 0 104 40" focusable="false">
      <rect x="5" y="4" width="34" height="32" rx="8" fill="#0756a5" />
      <text x="22" y="24" fill="#fff" font-size="12" font-weight="800" text-anchor="middle">TNG</text>
      <text x="46" y="18" fill="#0756a5" font-size="10" font-weight="800">Touch ’n Go</text>
      <text x="46" y="29" fill="#64748b" font-size="8" font-weight="600">eWallet</text>
    </svg>
    <svg v-else-if="methodKey === 'hitpay_grabpay'" viewBox="0 0 104 40" focusable="false">
      <path d="M12 8h17v6H12zM12 8v17c0 4 3 7 7 7h3c4 0 7-3 7-7v-6h-9" fill="none" stroke="#16a34a" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" />
      <text x="40" y="25" fill="#15803d" font-size="15" font-weight="800">GrabPay</text>
    </svg>
    <svg v-else-if="methodKey === 'hitpay_shopee_pay'" viewBox="0 0 104 40" focusable="false">
      <path d="M12 13h24l-2 22H14z" fill="#f97316" />
      <path d="M18 14c0-7 12-7 12 0" fill="none" stroke="#f97316" stroke-width="3" />
      <text x="24" y="29" fill="#fff" font-size="16" font-weight="800" text-anchor="middle">S</text>
      <text x="43" y="25" fill="#ea580c" font-size="13" font-weight="800">ShopeePay</text>
    </svg>
    <svg v-else-if="methodKey === 'hitpay_card'" viewBox="0 0 88 40" focusable="false">
      <text x="4" y="26" fill="#1a1f71" font-size="18" font-style="italic" font-weight="900">VISA</text>
      <circle cx="58" cy="20" r="12" fill="#eb001b" />
      <circle cx="72" cy="20" r="12" fill="#f79e1b" fill-opacity="0.95" />
      <path d="M65 10.5a12 12 0 0 1 0 19a12 12 0 0 1 0-19" fill="#ff5f00" />
    </svg>
    <svg v-else-if="methodKey.startsWith('paymegate_')" viewBox="0 0 116 40" focusable="false">
      <text x="4" y="26" fill="#1a1f71" font-size="18" font-style="italic" font-weight="900">VISA</text>
      <circle cx="65" cy="20" r="12" fill="#eb001b" />
      <circle cx="80" cy="20" r="12" fill="#f79e1b" fill-opacity="0.95" />
      <path d="M72.5 10.5a12 12 0 0 1 0 19a12 12 0 0 1 0-19" fill="#ff5f00" />
      <path d="M101 8a12 12 0 1 0 0 24a12 12 0 0 0 0-24" fill="none" stroke="#4285f4" stroke-width="3" />
      <path d="M101 8v12h11" fill="none" stroke="#34a853" stroke-width="3" />
      <path d="M94 11l-4 4" fill="none" stroke="#fbbc05" stroke-width="3" />
      <path d="M91 25l4 4" fill="none" stroke="#ea4335" stroke-width="3" />
    </svg>
    <svg v-else viewBox="0 0 104 40" focusable="false">
      <rect x="7" y="5" width="34" height="30" rx="7" fill="#e2e8f0" />
      <path d="M14 15h20M14 21h15M14 27h11" stroke="#475569" stroke-width="2.5" stroke-linecap="round" />
      <text x="49" y="24" fill="#475569" font-size="11" font-weight="700">Payment</text>
    </svg>
  </span>
</template>

<script lang="ts" setup>
defineProps<{
  methodKey: string;
}>();
</script>

<style scoped>
.payment-logo {
  display: inline-flex;
  width: 5.5rem;
  height: 2.5rem;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border: 1px solid rgb(226 232 240 / 0.9);
  border-radius: 0.5rem;
  background: #fff;
}
.payment-logo svg {
  display: block;
  width: 100%;
  height: 100%;
  padding: 0.2rem;
}
</style>
