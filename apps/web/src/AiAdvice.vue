<script setup lang="ts">
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue'
import { Sparkles } from '@lucide/vue'
import { adviceId, adviceNames, openAdvice, ratings, reasons, type AdviceRequest, type AdviceView } from '../../shared/ai-advice'
import { request, sessionGeneration } from './api'

const props = defineProps<{ input: AdviceRequest; stamp?: string | number; pages?: number }>()
const emit = defineEmits<{ page: [value: number] }>()
const id = computed(() => adviceId(props.input))
const view = shallowRef<AdviceView>({ busy: false })
let card: ReturnType<typeof openAdvice> | undefined
function reset() {
  card?.stop()
  card = undefined
  view.value = { busy: false }
}
watch(() => JSON.stringify([props.input, props.stamp]), reset, { flush: 'sync' })
onBeforeUnmount(reset)
function start() {
  if (view.value.busy || view.value.feedback?.saving) return
  reset()
  const generation = sessionGeneration()
  card = openAdvice(props.input, (path, input, cancel) => {
    const controller = new AbortController()
    cancel(() => controller.abort())
    return request(path, input, 'POST', controller.signal)
  }, () => sessionGeneration() === generation, state => { view.value = state })
}
</script>

<template>
  <div class="advice-card" aria-live="polite">
    <div class="advice-head">
      <button :id="id" type="button" class="advice-trigger" :disabled="view.busy || view.feedback?.saving" @click="start">
        <Sparkles :size="15" />{{ adviceNames[input.scene] }}
        <span v-if="view.busy">{{ view.result ? '分析中…' : '读取中…' }}</span>
        <span v-else-if="view.result || view.error">重新核对</span>
      </button>
      <span v-if="view.result" class="advice-source">{{ view.result.source === 'llm' ? '模型辅助' : '本地规则' }}</span>
      <button v-if="view.busy || view.result || view.error" class="advice-close" type="button" @click="reset">
        {{ view.busy ? '停止等待' : '收起' }}
      </button>
    </div>
    <div v-if="view.result" :id="id + '-result'" :data-source="view.result.source" :data-state="view.result.state">
      <div v-if="view.result.message" class="advice-note">{{ view.result.message }}</div>
      <div v-for="(item, index) in view.result.items" :key="index" class="advice-item">
        <b :class="{ risk: item.level === 'warning' }">{{ item.title }}</b>
        <button v-if="item.page && pages && item.page <= pages" class="advice-page" type="button" @click="emit('page', item.page)">查看第 {{ item.page }} 页</button>
        <span v-else-if="item.page"> · 第 {{ item.page }} 页</span>
        <div>{{ item.detail }}</div>
        <div v-if="item.action" class="advice-next">{{ item.action }}</div>
      </div>
      <div class="advice-note">仅供参考，请按学校制度核对原件并完成人工复核。</div>
      <div v-if="view.feedback" class="advice-item">
        <div class="choices" role="group" aria-label="模型建议准确度">
          <b>这份模型建议准确吗？</b>
          <button v-for="r in ratings" :key="r.code" type="button" :disabled="view.feedback.saving"
            :aria-pressed="view.feedback.rating === r.code" @click="card?.rate(r.code)">{{ r.label }}</button>
        </div>
        <div v-if="view.feedback.rating" class="choices" role="group" aria-label="评价原因">
          <span>原因（选填，再点取消）</span>
          <button v-for="r in reasons" :key="r.code" type="button" :disabled="view.feedback.saving"
            :aria-pressed="view.feedback.reason === r.code" @click="card?.reason(r.code)">{{ r.label }}</button>
          <button v-if="view.feedback.changed" type="button" class="submit-rating" :disabled="view.feedback.saving"
            @click="card?.save()">{{ view.feedback.saving ? '保存中…' : view.result.rating ? '保存修改' : '提交评价' }}</button>
          <span v-else class="advice-next">评价已保存，可修改。</span>
        </div>
        <span v-if="view.feedback.error" class="risk">{{ view.feedback.error }}</span>
      </div>
    </div>
    <div v-if="view.error" class="advice-note">{{ view.error }}</div>
  </div>
</template>

<style scoped>
.advice-card { margin: 12px 0; border: 1px solid #cee6e2; border-radius: 10px; padding: 8px 13px; background: #f5fbfa; font-size: 13px; line-height: 1.65; overflow-wrap: anywhere; color: #304c55 }
.advice-head, .advice-trigger { display: flex; flex-wrap: wrap; align-items: center; gap: 8px }
.advice-card button { padding: 4px 0; font: inherit; background: none; border: 0; color: var(--teal); cursor: pointer }
.advice-card .advice-trigger { font-weight: 600 }
.advice-card button:disabled { cursor: wait }
.advice-card .advice-close { margin-left: auto }
.advice-card .advice-page { margin-left: 12px; text-decoration: underline }
.advice-source { background: #dff2ed; color: #116060; padding: 1px 8px; font-size: 12px; border-radius: 12px }
.advice-item { border-top: 1px solid #deeeeb; padding-top: 8px; margin-top: 8px }
.advice-item .risk { color: #994b08 }
.advice-next { color: #106862 }
.advice-note { color: #506875; font-size: 12px; margin: 5px 0 1px }
.choices { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; margin: 4px 0 }
.choices button { border: 1px solid #bddbd4; padding: 4px 10px; border-radius: 6px; background: white; color: #165751 }
.choices button[aria-pressed="true"] { border-color: #14867b; color: #09554f; background: #d8f2eb; font-weight: 600 }
.choices .submit-rating { color: white; background: #086864; border-color: #086864 }
</style>
