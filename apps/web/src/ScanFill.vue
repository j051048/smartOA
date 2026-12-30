<script setup lang="ts">
import { computed, nextTick, onScopeDispose, ref, watch } from 'vue'
import { ArrowRight, ScanLine } from '@lucide/vue'
import { ElButton, ElMessage } from 'element-plus'
import type { Report } from './material-previews'
import { scanConflict, scanPatch, scanPlan, type ScanForm, type ScanPatch, type ScanSource } from '../../shared/scan-fill'

const props = defineProps<{ form: ScanForm; report: Report; locked: boolean; refresh: () => Promise<Report | undefined> }>()
const emit = defineEmits<{ apply: [patch: ScanPatch]; locate: [source: ScanSource] }>()
const plan = computed(() => scanPlan(props.report, props.form))
const batch = computed(() => plan.value.batch)
const confirmed = ref(false)
const selected = ref<string[]>([])
const applying = ref(false)
const conflict = computed(() => scanConflict(plan.value, selected.value))
const preview = computed(() => scanPatch(plan.value, selected.value, true))
const choices = computed(() => plan.value.rows.filter(r => !r.disabled))
const cautions = computed(() => [...new Set(plan.value.rows.filter(r => r.disabled && !['与当前金额相同','与当前内容相同','事由已包含该主体'].includes(r.disabled))
  .map(r => r.label + ' · ' + r.disabled))])
function clear() {
  confirmed.value = false
  selected.value = []
}
watch(() => plan.value.key, clear, { flush: 'sync' })
watch(() => props.report, () => { if (!applying.value) clear() })
watch(selected, () => { confirmed.value = false }, { flush: 'sync' })
let disposed = false
onScopeDispose(() => { disposed = true })

async function apply(merge = false) {
  if (props.locked || applying.value || (merge ? !batch.value?.action : !confirmed.value || !Object.keys(preview.value).length)) return
  const key = plan.value.key
  applying.value = true
  try {
    // 另一端可能刚修正票面金额。复用预审缓存检查版本，不重新上传或调用 OCR。
    const fresh = await props.refresh()
    await nextTick()
    if (disposed || !fresh || props.locked) return
    if ((!merge && !confirmed.value) || key !== scanPlan(fresh, props.form).key) {
      clear()
      ElMessage.warning('表单或材料预审已更新，请重新核对扫描结果。')
      return
    }
    emit('apply', merge ? batch.value!.patch : scanPatch(plan.value, selected.value, confirmed.value))
    clear()
  } finally {
    applying.value = false
  }
}
</script>

<template>
  <section v-if="batch || choices.length || cautions.length || plan.notices.length" id="scan-fill" aria-labelledby="scan-heading">
    <h3 id="scan-heading"><ScanLine :size="18" />{{ batch ? '合并报账 · ' + batch.tickets.length + ' 张发票' : '扫描建议' }}
      <strong v-if="batch?.amount" id="scan-total">合计 ¥{{ batch.amount }}</strong>
    </h3>
    <div v-if="batch" class="batch">
      <button v-for="ticket in batch.tickets" :key="ticket.id" type="button" class="ticket"
        :data-batch-source="ticket.id" :disabled="locked || applying" @click="emit('locate', ticket.source)">
        <span>{{ ticket.caption }}　<small>{{ ticket.source.name }}</small></span><b>{{ ticket.money }}</b>
        <span class="action-link">核对原件</span><span v-if="ticket.problem" class="warning">{{ ticket.problem }}</span>
      </button>
      <p v-if="batch.comparison" :class="{warning: batch.patch.amount}">{{ batch.comparison }}</p>
      <p v-if="batch.warning" class="warning" role="alert">{{ batch.warning }}</p>
      <p v-if="batch.patch.title">补齐标题　{{ batch.patch.title }}</p>
      <p v-if="batch.patch.description">补齐事由　{{ batch.patch.description }}</p>
      <ElButton v-if="batch.action" id="scan-merge" type="primary" :disabled="locked || applying" @click="apply(true)">{{ batch.action }}</ElButton>
    </div>
    <p v-if="choices.length">仅勾选要替换的内容。{{ choices.some(r => ['partyA','partyB','buyer','seller'].includes(r.field)) ? '合同双方名称将追加到事由。' : '' }}</p>
    <p v-for="notice in plan.notices" :key="notice" class="warning">{{ notice }}</p>
    <p v-for="message in cautions" :key="message" class="warning">{{ message }}</p>
    <div v-for="row in choices" :key="row.id" class="field" :class="{ chosen: selected.includes(row.id) }">
      <label>
        <input v-model="selected" :value="row.id" type="checkbox" :data-scan-field="row.field"
          :disabled="locked || applying" />
        {{ row.label }}
      </label>
      <div class="compare">
        <span>当前　{{ row.current || '未填写' }}</span>
        <ArrowRight :size="15" />
        <strong>建议　{{ row.value }}</strong>
      </div>
      <div v-for="source in row.sources" :key="source.attachmentId" class="evidence">
        <button class="action-link" :data-scan-source="row.id" :disabled="locked || applying" @click="emit('locate', source)">
          查看原件 · {{ source.name }}{{ source.page ? ' · 第 ' + source.page + ' 页' : '' }}
        </button>
        <span>{{ source.text }}</span>
      </div>
    </div>
    <p v-if="conflict" class="warning" role="alert">{{ conflict }}</p>
    <p v-else-if="preview.description" class="merged" aria-live="polite">采纳后事由　{{ preview.description }}</p>
    <div v-if="choices.length" class="actions">
      <label class="confirm">
        <input id="scan-confirm" v-model="confirmed" type="checkbox" :disabled="locked || applying || !selected.length || !!conflict" />
        我已对照原件核实所选内容
      </label>
      <button class="action-link" :disabled="!selected.length || locked || applying" @click="clear">取消勾选</button>
      <ElButton id="scan-apply" type="primary" :loading="applying"
        :disabled="locked || !confirmed || !selected.length || !!conflict" @click="apply()">
        确认填入所选 {{ selected.length }} 项
      </ElButton>
    </div>
  </section>
  <p v-else-if="!plan.rows.length && report.items.some(i => i.contract || i.voucher?.kind === 'invoice')" class="fallback">
    暂无可填入的扫描结果。请核对材料类型及原件，或手工填写。
  </p>
</template>

<style scoped>
#scan-fill { border: 1px solid #c2e1d9; border-radius: 10px; padding: 14px 16px; margin-bottom: 18px; background: #f5fbf9; overflow-wrap: anywhere; }
h3, label, .actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
h3 { font-size: 16px; color: var(--teal); }
#scan-total { margin-left:auto; font-variant-numeric:tabular-nums; }
.batch { margin:10px 0; }
.ticket { display:grid; width:100%; grid-template-columns:minmax(0,1fr) auto auto; align-items:center; gap:6px 14px; background:white; padding:10px; border-bottom:1px solid var(--line); text-align:left; }
.ticket span:first-child { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.ticket .warning { grid-column:1/-1; }
.ticket:hover { background:#e7f7f1; }
#scan-merge { margin-top:6px; }
p { line-height: 1.6; margin: 6px 0; }
.confirm { padding: 8px 0; margin-right: auto; }
label { font-weight: 600; cursor: pointer; width: fit-content; }
label:has(:disabled) { cursor: default; }
input { width: 16px; height: 16px; accent-color: var(--teal); }
.field { background: white; border: 1px solid var(--line); padding: 10px 12px; border-radius: 8px; margin-top: 7px; }
.chosen { border-color: var(--teal); }
.compare { display: grid; grid-template-columns: minmax(0,1fr) 15px minmax(0,1fr); gap: 10px; margin: 8px 0 4px; }
.compare, .merged { white-space: pre-wrap; font-variant-numeric: tabular-nums; }
.compare strong { color: var(--teal); }
.evidence, small, .fallback { color: var(--muted); font-size: 12px; font-weight: 400; }
.evidence button { font-size: inherit; padding: 4px 0; margin-right: 10px; text-align: left; }
.warning { color: #924b04; }
.merged { padding: 6px 0; }
.actions { margin-top: 12px; justify-content: flex-end; }
.actions .action-link:disabled { color: var(--muted); }
.fallback { margin-bottom: 12px; }
@media (max-width: 600px) {
  #scan-fill { padding: 10px; }
  .compare { grid-template-columns: 1fr; gap: 4px; }
  .compare svg { display: none; }
}
</style>
