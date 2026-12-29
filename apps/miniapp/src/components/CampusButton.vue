<script setup lang="ts">
defineProps<{ disabled?: boolean; loading?: boolean; size?: string; round?: boolean }>()
const emit = defineEmits<{ click: [] }>()
</script>

<template>
  <!-- #ifdef H5 -->
  <button class="primary" :disabled="disabled || loading" hover-class="pressed" @tap="emit('click')"><slot /></button>
  <!-- #endif -->
  <!-- #ifdef MP-WEIXIN -->
  <wd-button block type="primary" :size="size === 'large' ? 'large' : 'medium'" :round="round" :loading="loading" :disabled="disabled" @click="emit('click')"><slot /></wd-button>
  <!-- #endif -->
</template>

<style scoped>
.primary { background: var(--brand); text-align: center; color: white; padding: 23rpx 10rpx; width: 100%; border-radius: 18rpx; font-weight: 600; font-size: 31rpx; }
.primary[disabled] { opacity: .65; }
</style>
