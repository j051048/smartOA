<script setup lang="ts">
import { formatCents } from '@/domain'
import type { RepairSource } from '@/repairs'
import Attachments from './Attachments.vue'
defineProps<{ source: RepairSource; editing?: boolean }>()
</script>
<template>
  <view id="claim-repair" class="card">
    <view class="between">
      <text class="heading">来源工单</text>
      <text class="state archived">已验收</text>
    </view>
    <view class="link summary">{{ source.no }} · 费用批复 V{{ source.quoteVersion }}</view>
    <view class="hint wrap">{{ source.place }} · ¥{{ formatCents(source.amountCents) }}</view>
    <view v-if="editing" class="notice">维修类别和金额已按批复锁定。请核对发票金额，另行上传报账所需材料。</view>
    <view class="caption wrap">{{ source.description }}</view>
    <Attachments v-if="source.files.length" heading="报价与完工凭据" :files="source.files" />
  </view>
</template>
<style scoped>
.summary { margin-top: 18rpx; }
.caption { margin: 18rpx 0 24rpx; font-size: 26rpx; }
</style>
