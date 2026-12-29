<script setup lang="ts">
import type { PurchaseReview } from '../../../shared/purchases'
defineProps<{ review:PurchaseReview }>()
const labels = { running:'正在识别…', ready:'已完成', failed:'需人工核实' }
</script>
<template>
  <view class="notice" :class="{warning:review.state==='failed' || review.issues.length>0}">
    <view class="between"><text>智能预审</text><text>{{ labels[review.state] }}</text></view>
    <view v-for="(line,i) in review.lines" :key="'l'+i" class="line wrap">{{ line }}</view>
    <view v-for="(issue,i) in review.issues" :key="'i'+i" class="line wrap">{{ issue }}</view>
  </view>
</template>
<style scoped>
.between { font-weight: 650; }
.line { margin-top: 10rpx; }
</style>
