<script setup lang="ts">
import { formatCents } from '@/domain'
import type { TravelPolicy } from '../../../shared/travel'
defineProps<{policy:TravelPolicy}>()
</script>

<template>
  <view class="standard">
    <view class="between">
      <text class="link">出差标准 · 第 {{policy.version}} 版</text>
      <text>最多 {{policy.maxDays}} 天</text>
    </view>
    <view class="caps">
      <view>住宿 / 晚<view>¥{{formatCents(policy.lodgingCents)}}</view></view>
      <view>伙食 / 天<view>¥{{formatCents(policy.mealCents)}}</view></view>
      <view>市内交通 / 天<view>¥{{formatCents(policy.localCents)}}</view></view>
    </view>
    <view v-if="policy.note" class="note wrap">{{policy.note}}</view>
  </view>
</template>

<style scoped>
.standard{border-radius:22rpx;padding:24rpx;background:var(--mist);color:#456660;font-size:25rpx;margin-bottom:22rpx}
.caps{display:flex;gap:10rpx;margin-top:18rpx}
.caps>view{flex:1;min-width:0}
.caps>view>view{color:var(--ink);font-size:28rpx;font-weight:650;overflow-wrap:anywhere}
.note{margin-top:12rpx}
</style>
