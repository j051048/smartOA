<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from 'vue'
import { ElButton, ElInput } from 'element-plus'
import { Calculator, CircleAlert, ReceiptText, RotateCcw, ShieldCheck } from '@lucide/vue'
import { ApiError, basisLabel, formatAmount, previewReceipt, toCents, type ReceiptPreview, type ThresholdBasis } from './reimbursement'
import { request } from './api'
import { createReadGuard } from './scoped-read'

const props = defineProps<{ offline: boolean }>()
const emit = defineEmits<{ online: []; offline: []; retry: [] }>()
const label = computed(() => active.value ? basisLabel(active.value.thresholdBasis) : '金额')
const statusNames = computed(() => ({ warning: label.value + '预警', manual_review: '人工确认', unavailable: '风控服务不可用' }))
const unitPrice = ref('')
const cents = computed(() => toCents(unitPrice.value))
const touched = ref(false)
const invalid = computed(() => touched.value && !cents.value)
const result = ref<ReceiptPreview | null>(null)
const failure = ref('')
const busy = ref(false)
const guard = createReadGuard()
const active = ref<{ version: number; thresholdCents: number; thresholdBasis: ThresholdBasis }>()
async function readThreshold() {
  const ticket = guard.begin()
  try {
    const data = await request<NonNullable<typeof active.value>>('risk/current', undefined, undefined, ticket.signal)
    if (guard.accepts(ticket) && Number.isSafeInteger(data.version) && data.version > 0 &&
      Number.isSafeInteger(data.thresholdCents) && data.thresholdCents > 0) {
      if (active.value && active.value.version !== data.version) {
        result.value = null
        failure.value = '风控版本已变更，请核对新口径后重新试算。'
      }
      active.value = data
    }
  } catch { if (guard.accepts(ticket)) active.value = undefined }
}

function clearResult() {
  result.value = null
  failure.value = ''
}
watch(unitPrice, clearResult)
watch(() => props.offline, value => {
  result.value = null
  if (!value) void readThreshold()
  else { guard.cancel(); active.value = undefined }
}, { immediate: true })
onScopeDispose(() => guard.cancel())

function reset() {
  unitPrice.value = ''
  touched.value = false
  clearResult()
}

async function calculate() {
  if (busy.value || props.offline) return
  clearResult()
  touched.value = true
  if (!cents.value) return
  busy.value = true
  try {
    if (!active.value) await readThreshold()
    if (!active.value) throw new ApiError('无法获取预警口径与阈值，请稍后重试。')
    result.value = await previewReceipt(cents.value, active.value.thresholdBasis)
    if (guard.released()) return
    void readThreshold()
    emit('online')
  } catch (err) {
    if (guard.released()) return
    failure.value = err instanceof ApiError ? err.message : '试算失败，请重试。'
    if (err instanceof ApiError && err.status === 400) void readThreshold()
    if (err instanceof ApiError && err.disconnected) emit('offline')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section>
    <div v-if="offline" class="offline-notice" role="alert">
      <CircleAlert :size="17" /><span>本地服务离线，试算暂不可用。</span>
      <button @click="emit('retry')">重新连接</button>
    </div>
    <form class="panel" @submit.prevent="calculate">
      <div class="panel-title">
        <h2><ReceiptText />签收单{{ label }}试算</h2>
        <button type="button" class="text-link" :disabled="busy" @click="reset">
          <RotateCcw :size="14" />重置
        </button>
      </div>
      <div class="form-body">
        <label for="unit-price" class="amount-label">示例{{ label }}</label>
        <ElInput id="unit-price" v-model="unitPrice" :class="{ invalid }" :disabled="busy"
          placeholder="例如 1000.00" inputmode="decimal" :aria-invalid="invalid" autocomplete="off">
          <template #prefix>¥</template>
          <template #suffix>元</template>
        </ElInput>
        <p v-if="invalid" role="alert" class="hint error">请输入 0.01 至 999,999,999.99 元的金额，最多两位小数。</p>
        <p v-if="active" id="active-threshold" class="hint">风控规则 V{{ active.version }} · {{ label }}达到 ¥ {{ formatAmount(active.thresholdCents) }} 即预警。</p>
        <p v-if="active" class="hint">例如 2 件各 600 元，按{{ label }}请输入 {{ active.thresholdBasis === 'line_amount' ? '1200' : '600' }} 元。试算不保存数据。</p>
        <div class="actions">
          <ElButton native-type="submit" type="primary" :loading="busy" :disabled="offline">
            <Calculator v-if="!busy" :size="17" />{{ busy ? '试算中' : '开始试算' }}
          </ElButton>
        </div>
      </div>
    </form>
    <section class="panel results" aria-live="polite">
      <div class="panel-title">
        <h2><ShieldCheck />试算结果</h2>
        <span class="tag" :class="result || failure ? 'amber' : 'neutral'">
          {{ busy ? '正在试算' : failure ? '试算失败' : result ? statusNames[result.status] : '待试算' }}
        </span>
      </div>
      <div v-if="result && cents" class="result-body">
        <h3>示例{{ label }}　¥ {{ formatAmount(cents) }}</h3>
        <p v-if="result.thresholdCents !== null">预警阈值　¥ {{ formatAmount(result.thresholdCents) }}</p>
        <p class="warn">{{ result.message }}</p>
      </div>
      <p v-else-if="failure" class="result-placeholder error" role="alert">{{ failure }}</p>
      <p v-else class="result-placeholder">{{ busy ? '正在核对金额…' : '达到阈值即预警，低于阈值也需人工确认。' }}</p>
    </section>
  </section>
</template>
