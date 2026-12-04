<template>
  <label class="sp-row">
    <span class="sp-row-text">
      <span class="sp-row-title"><slot>{{ title }}</slot></span>
      <span v-if="subtitle" class="sp-row-sub">{{ subtitle }}</span>
    </span>
    <span class="sp-switch">
      <input
        type="checkbox"
        :checked="modelValue"
        :disabled="disabled"
        @change="onChange"
      />
      <span class="sp-slider-bar"></span>
    </span>
  </label>
</template>

<script setup lang="ts">
/**
 * 开关行。
 *
 * 不用宿主的 aicode-switch：设置页与 magpie-gateway / newapi-gateway 统一观感，
 * 自绘一份尺寸固定、主题变量驱动的开关更可控。
 */
defineProps<{
  title: string;
  subtitle?: string;
  modelValue: boolean;
  disabled?: boolean;
}>();

const emit = defineEmits<{ (event: 'update:modelValue', value: boolean): void }>();

function onChange(event: Event): void {
  emit('update:modelValue', (event.target as HTMLInputElement).checked);
}
</script>
