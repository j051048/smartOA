<script setup lang="ts">
import { ref, watch } from 'vue'
import { paymentView } from '../../shared/claim-payment'
import { request } from './api'

const props = defineProps<{ claimId: number; amountCents?: number }>()
const payment = ref<ReturnType<typeof paymentView>>()
const reload = ref(0)
const failed = ref(false)

watch([() => props.claimId, reload], async ([id], _, cleanup) => {
  const controller = new AbortController()
  cleanup(() => controller.abort())
  payment.value = undefined
  failed.value = false
  try {
    const result = await request('claims/' + id + '/payment', undefined, undefined, controller.signal)
    if (!controller.signal.aborted) payment.value = paymentView(result, props.amountCents)
  } catch {
    if (!controller.signal.aborted) failed.value = true
  }
}, { immediate: true })
</script>

<template>
  <section class="claim-payment" aria-label="付款进度" aria-live="polite">
    <div class="heading">
      <strong>付款进度</strong>
      <span v-if="payment" class="status" :class="payment.tone">{{ payment.label }}</span>
      <button v-if="payment || failed" class="action-link" @click="reload++">{{ failed ? '重新查询' : '刷新进度' }}</button>
    </div>
    <template v-if="payment">
      <div class="progress-summary">
        <span>审批已通过<template v-if="payment.amount"> · 报账 ¥{{ payment.amount }}</template></span>
        <strong>{{ payment.next }}</strong>
      </div>
      <div v-if="payment.steps.length" class="milestones">
        <div v-for="step in payment.steps" :key="step.name" :class="{ done: step.done }">
          {{ step.name }}<strong>{{ step.text }}</strong>
        </div>
      </div>
      <div class="description">{{ payment.description }}</div>
    </template>
    <div v-else class="description">{{ failed ? '暂时无法查询付款进度，请稍后重试。' : '正在查询付款进度…' }}</div>
  </section>
</template>

<style scoped>
.claim-payment { border: 1px solid var(--line); border-radius: 12px; margin-bottom: 15px; padding: 12px 16px 16px; }
.heading { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.action-link { margin-left: auto; }
.status { font-size: 13px; padding: 4px 9px; border-radius: 6px; background: #edf4ff; color: #27579c; }
.status.complete { background: #e4f5f0; color: #006755; }
.status.warning { background: #fff4e3; color: #934517; }
.status.neutral { background: #f1f5f5; color: var(--muted); }
.progress-summary { display:flex; flex-wrap:wrap; align-items:baseline; gap:4px 16px; margin-top:12px; line-height:1.6; font-size:14px; }
.progress-summary span { color:var(--teal); font-variant-numeric:tabular-nums; }
.milestones { display: flex; flex-wrap: wrap; gap: 6px; font-size: 13px; margin-top: 10px; }
.milestones > div { flex: 1 0 80px; text-align: center; color: var(--muted); border-top: 3px solid var(--line); padding-top: 8px; }
.milestones .done { border-color: var(--teal); color: #006755; }
.milestones strong { display: block; margin-top: 4px; font-variant-numeric: tabular-nums; }
.description { font-size: 13px; color: var(--muted); margin-top: 10px; line-height: 1.6; }
</style>
