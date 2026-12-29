<script setup lang="ts">
import { minDay, maxDay } from '@/workbench'
const props = defineProps<{ name: string; label: string; modelValue: string; disabled: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()
// #ifdef H5
import { h } from 'vue'
// Keep the browser's native date-and-time keyboard. WeChat uses the two platform pickers below.
const StampInput = () => h('input', {
  id: props.name, 'aria-label': props.label, type: 'datetime-local', value: props.modelValue,
  min: minDay + 'T00:00', max: maxDay + 'T23:59', disabled: props.disabled,
  style: 'display:block;box-sizing:border-box;min-width:0;width:100%;background:transparent;border:none;color:inherit;font:inherit;padding:0;',
  onInput: (event: Event) => emit('update:modelValue', (event.target as HTMLInputElement).value),
})
// #endif
</script>
<template>
  <view class="stamp">
    <view class="label">{{ label }}</view>
    <!-- #ifdef H5 -->
    <view class="pick"><StampInput /></view>
    <!-- #endif -->
    <!-- #ifdef MP-WEIXIN -->
    <view class="row picks">
      <picker class="date" mode="date" :id="name + '-date'" :disabled="disabled" :value="modelValue.slice(0,10)" :start="minDay" :end="maxDay"
        @change="emit('update:modelValue', $event.detail.value + modelValue.slice(10))">
        <view class="between pick">{{ modelValue.slice(0,10) }}<view class="chevron" /></view>
      </picker>
      <picker class="time" mode="time" :id="name + '-time'" :disabled="disabled" :value="modelValue.slice(11)"
        @change="emit('update:modelValue', modelValue.slice(0,11) + $event.detail.value)">
        <view class="between pick">{{ modelValue.slice(11) }}<view class="chevron" /></view>
      </picker>
    </view>
    <!-- #endif -->
  </view>
</template>
<style scoped>
.stamp { margin-top: 22rpx; }
.label { font-size: 27rpx; font-weight: 600; margin-bottom: 10rpx; }
.pick { min-height: 80rpx; font-size: 30rpx; padding: 16rpx 20rpx; border: 1px solid var(--line); border-radius: 15rpx; background: #f5f8f8; }
.picks { gap: 16rpx; }
.date { flex: 1.5; }
.time { flex: 1; }
.chevron { color: #758985; margin-right: 8rpx; }
</style>
