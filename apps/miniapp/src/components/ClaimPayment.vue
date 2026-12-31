<script setup lang="ts">
import { ref, watch } from 'vue'
import { paymentView } from '../../../shared/claim-payment'
import { request } from '@/api'

const props = defineProps<{ claimId: number; revisionKey: number }>()
const payment = ref<ReturnType<typeof paymentView>>()
const failed = ref(false)
const retry = ref(0)

watch([() => props.claimId, () => props.revisionKey, retry], async ([id], _, cleanup) => {
  let active = true
  let abort: (() => void) | undefined
  cleanup(() => { active = false; abort?.() })
  payment.value = undefined
  failed.value = false
  try {
    const result = await request('/claims/' + id + '/payment', undefined, true, undefined, cancel => { abort = cancel })
    if (active) payment.value = paymentView(result)
  } catch {
    if (active) failed.value = true
  }
}, { immediate: true })
</script>

<template>
  <view id="claim-payment" class="payment">
    <view class="between">
      <text class="title">付款进度</text>
      <text v-if="payment" class="status" :class="payment.tone">{{ payment.label }}</text>
      <button v-else-if="failed" class="link" @tap="retry++">重新查询</button>
    </view>
    <template v-if="payment">
      <view v-if="payment.steps.length" class="milestones">
        <view v-for="step in payment.steps" :key="step.name" class="step" :class="{ done: step.done }">
          <view>{{ step.name }}</view>
          <view class="value">{{ step.text }}</view>
        </view>
      </view>
      <view class="description">{{ payment.description }}</view>
    </template>
    <view v-else class="description">{{ failed ? '暂时无法查询付款进度，请稍后重试。' : '正在查询付款进度…' }}</view>
  </view>
</template>

<style scoped>
.payment { border-top: 1px solid var(--line); margin-top: 20rpx; padding-top: 20rpx; }
.title { font-size: 28rpx; font-weight: 600; }
.status { font-size: 24rpx; padding: 6rpx 14rpx; border-radius: 10rpx; background: #e8f1ff; color: #265cb5; }
.status.complete { background: var(--mist); color: var(--brand); }
.status.warning { background: #fff0df; color: #98490d; }
.status.neutral { background: #f1f5f5; color: var(--muted); }
.milestones { display: flex; margin: 20rpx -5rpx 0; }
.step { flex: 1; text-align: center; margin: 0 5rpx; padding-top: 12rpx; font-size: 25rpx; color: var(--muted); border-top: 5rpx solid var(--line); }
.step.done { color: var(--brand); border-color: var(--brand); }
.value { margin-top: 6rpx; font-weight: 600; font-variant-numeric: tabular-nums; }
.description { font-size: 25rpx; color: var(--muted); margin-top: 15rpx; line-height: 1.6; }
</style>
