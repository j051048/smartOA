<script setup lang="ts">
const props = defineProps<{ disabled?: boolean; loading?: boolean; size?: string; round?: boolean }>()
const emit = defineEmits<{ click: [] }>()
// #ifdef H5
function activate(event?: KeyboardEvent) {
  if (props.disabled || props.loading || event?.isComposing || event?.repeat) return
  emit('click')
}
// #endif
</script>

<template>
  <!-- #ifdef H5 -->
  <button class="primary" role="button" :tabindex="disabled || loading ? -1 : 0"
    :aria-disabled="disabled || loading" :aria-busy="loading" :disabled="disabled || loading"
    hover-class="pressed" :hover-start-time="0" :hover-stay-time="85"
    @tap="activate()" @keydown.enter.prevent="activate" @keydown.space.prevent="activate">
    <view v-if="loading" class="busy-ring" aria-hidden="true" /><slot />
  </button>
  <!-- #endif -->
  <!-- #ifdef MP-WEIXIN -->
  <wd-button block type="primary" :size="size === 'large' ? 'large' : 'medium'" :round="round"
    :hover-start-time="0" :hover-stay-time="85" :loading="loading" :disabled="disabled" @click="emit('click')"><slot /></wd-button>
  <!-- #endif -->
</template>

<style scoped>
.primary { background: var(--brand); text-align: center; color: white; padding: 23rpx 10rpx; width: 100%; border-radius: 18rpx; font-weight: 600; font-size: 31rpx; }
/* H5 applies the framework's blue primary style when disabled, even while submitting. */
.primary[disabled] { color: white; background: var(--brand); opacity: .65; }
.primary[disabled][aria-busy="true"] { opacity: 1; cursor: progress; }
</style>
