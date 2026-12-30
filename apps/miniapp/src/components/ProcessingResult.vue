<script setup lang="ts">
import type { Receipt } from '../processing-result'
defineProps<{ result: Receipt; number: string; another?:boolean }>()
defineEmits<{ more: [] }>()
</script>
<template>
  <view class="receipt wrap" :class="{ warn:result.warn }" id="processing-result">
    <view class="between">
      <text class="caption">{{ result.title }}</text>
      <text class="serial">{{ number }}</text>
    </view>
    <view id="result-handler" class="next">{{ result.next }}</view>
    <view v-if="result.note" class="reason" id="result-note">{{ result.note }}</view>
    <button v-if="another" id="result-more" class="link" @tap="$emit('more')">继续处理待办 ›</button>
  </view>
</template>
<style scoped>
.receipt{background:#e6f5f1;border:1px solid #c4e7de;color:#11675b;border-radius:24rpx;padding:26rpx 28rpx;margin-bottom:22rpx;line-height:1.55}
.warn{background:#fff6e7;border-color:#f4dfbe;color:#894716}
.caption{font-size:31rpx;font-weight:700}
.serial{font-size:23rpx;max-width:48%}
.next{font-weight:600;margin-top:10rpx}
.reason{margin-top:8rpx;white-space:pre-wrap;font-size:26rpx}
.receipt button{padding:20rpx 0 0;text-align:left}
</style>
