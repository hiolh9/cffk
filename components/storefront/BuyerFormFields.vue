<template>
  <div v-if="fields.length" class="grid gap-3">
    <div v-for="field in fields" :key="field.key" class="grid gap-1.5">
      <label class="text-sm font-medium" :for="`buyer-${field.key}`">
        <span v-if="field.required" class="text-destructive">*</span>
        {{ field.label }}
      </label>
      <textarea
        v-if="field.type === 'textarea'"
        :id="`buyer-${field.key}`"
        class="min-h-[80px] w-full rounded-md border bg-background px-3 py-2 text-sm shadow-none"
        :placeholder="field.placeholder || ''"
        :value="model[field.key] ?? ''"
        @input="set(field.key, ($event.target as HTMLTextAreaElement).value)"
      />
      <select
        v-else-if="field.type === 'select' && field.options?.length"
        :id="`buyer-${field.key}`"
        class="h-11 w-full rounded-md border bg-background px-3 text-sm shadow-none"
        :value="model[field.key] ?? ''"
        @change="set(field.key, ($event.target as HTMLSelectElement).value)"
      >
        <option value="">请选择</option>
        <option v-for="opt in field.options" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
      </select>
      <input
        v-else
        :id="`buyer-${field.key}`"
        class="h-11 w-full rounded-md border bg-background px-3 text-sm shadow-none"
        :type="field.type === 'number' ? 'number' : field.type === 'email' ? 'email' : field.type === 'password' ? 'password' : field.type === 'url' ? 'url' : 'text'"
        :placeholder="field.placeholder || ''"
        :value="model[field.key] ?? ''"
        @input="set(field.key, ($event.target as HTMLInputElement).value)"
      />
    </div>
  </div>
</template>

<script lang="ts" setup>
import type { BuyerFormField } from "@/lib/buyer-form";

const props = defineProps<{
  fields: BuyerFormField[];
  modelValue?: Record<string, string>;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: Record<string, string>];
}>();

const model = computed(() => props.modelValue ?? {});

function set(key: string, value: string) {
  emit("update:modelValue", { ...model.value, [key]: value });
}

import { computed } from "vue";
</script>
