<script setup lang="ts">
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue'
import { Sparkles } from '@lucide/vue'
import { adviceId, adviceNames, readAdvice, type AdviceRequest, type AdviceView } from '../../shared/ai-advice'
import { request, sessionGeneration } from './api'

const props = defineProps<{ input: AdviceRequest; stamp?: string | number; pages?: number }>()
const emit = defineEmits<{ page: [value: number] }>()
const id = computed(() => adviceId(props.input))
const view = shallowRef<AdviceView>({ busy: false })
let stop: (() => void) | undefined
function reset() {
  stop?.()
  view.value = { busy: false }
}
watch(() => JSON.stringify([props.input, props.stamp]), reset, { flush: 'sync' })
onBeforeUnmount(reset)
function start() {
  if (view.value.busy) return
  const generation = sessionGeneration()
  stop = readAdvice(props.input, (input, cancel) => {
    const controller = new AbortController()
    cancel(() => controller.abort())
    return request('ai/advice', input, 'POST', controller.signal)
  }, () => sessionGeneration() === generation, state => { view.value = state })
}
</script>

<template>
  <div class="advice-card" aria-live="polite">
    <div class="advice-head">
      <button :id="id" type="button" class="advice-trigger" :disabled="view.busy" @click="start">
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
</style>
