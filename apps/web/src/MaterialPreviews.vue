<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { FileSearch, RefreshCw } from '@lucide/vue'
import type { Material } from './claim-drafts'
import { levels } from './contract-review'
import { previewInput, usePreviews, type Preview, type Report } from './material-previews'
import { basisLabel, formatAmount } from './reimbursement'
import PreviewDetail from './PreviewDetail.vue'
import ScanFill from './ScanFill.vue'
import type { ScanForm, ScanPatch, ScanSource } from '../../shared/scan-fill'
import { previewAdvice } from '../../shared/preview-advice'
import type { CorrectionItem } from '../../shared/correction-items'

const props = defineProps<{ files: Material[]; amount: number | null; acceptsContracts: boolean; locked: boolean; scanForm: ScanForm }>()
const emit = defineEmits<{ apply: [patch: ScanPatch] }>()
const input = computed(() => previewInput(props.files, props.amount))
const { report, refresh, busy, running, error } = usePreviews(() => input.value)
const opened = shallowRef<{ item: Preview; report: Report; risk?: string; source?: ScanSource; priority?: boolean; requirement?: CorrectionItem }>()
const advice = computed(() => !error.value && !busy.value ? previewAdvice(report.value) : undefined)
const detail = ref<InstanceType<typeof PreviewDetail>>()
const labels = { invoice: '发票', receipt: '签收单', unknown: '类型待核对' }
const amountText = (n: number) => '¥ ' + formatAmount(n)
const totals = computed(() => [
  { label: '报账', value: props.amount },
  { label: '发票合计', value: report.value?.invoiceTotalCents },
  { label: '签收合计', value: report.value?.receiptTotalCents },
].filter(t => t.value != null))
const compare = computed(() => totals.value.length > 1 && totals.value.some(t => t.value !== totals.value[0].value))
const manual = (id: number) => report.value?.issues.filter(i => i.attachmentId === id && i.level === 'manual_review' && i.code !== 'contract_type') ?? []
const alertCount = computed(() => (report.value?.issues.filter(i => i.level === 'warning').length ?? 0)
  + (report.value?.items.reduce((n, i) => n + (i.contract?.findings.filter(f => f.level === 'high' || f.level === 'medium').length ?? 0), 0) ?? 0))
function title(item: Preview) {
  if (item.state === 'skipped') return '此类材料在提交后联合审核'
  if (item.state === 'running') return '识别中…'
  if (item.state === 'failed') return '识别失败'
  return item.contract ? '合同' : item.voucher ? labels[item.voucher.kind] : '待核对'
}
function show(item: Preview, risk?: string) {
  if (item.state === 'ready' && report.value) opened.value = { item, report: report.value, risk }
}
function locate(source: ScanSource, priority = false) {
  const item = report.value?.items.find(i => i.id === source.attachmentId && i.taskId === source.taskId)
  if (item?.state === 'ready' && report.value) opened.value = { item, report: report.value, source, priority }
}
function openAdvice(id: number) {
  const target = advice.value?.targets.find(t => t.id === id)
  if (!target || opened.value || props.locked) return
  if (advice.value?.retry) void refresh(target.source.taskId)
  else locate(target.source, true)
}
function locateCorrection(requirement: CorrectionItem) {
  const file = props.files.find(f => f.id === requirement.attachmentId)
  const item = file && report.value?.items.find(i => i.id === file.id && i.code === file.code)
  if (opened.value || props.locked || !report.value || item?.state !== 'ready' || !item.taskId ||
      (requirement.page && requirement.page > item.pages)) return false
  opened.value = { item, report: report.value, requirement }
  return true
}
function dismiss(reload: boolean) {
  opened.value = undefined
  if (reload) {
    report.value = undefined
    void refresh()
  }
}
watch(() => JSON.stringify(input.value), () => { opened.value = undefined }, { flush: 'sync' })
defineExpose({ canLeave: () => detail.value?.canLeave() ?? true, alertCount, running, report, opened, locateCorrection })
</script>

<template>
  <section id="material-previews" aria-labelledby="preview-heading" :data-state="error ? 'error' : !report || running ? 'running' : 'ready'">
    <aside v-if="advice" class="priority" :data-preview-advice="advice.code" aria-label="优先核对">
      <div><strong>优先核对</strong> <small>· 本地规则</small><p>{{ advice.action }}</p></div>
      <div class="links">
        <button v-for="target in advice.targets" :key="target.id" class="action-link" type="button"
          :data-advice-target="target.id" :title="target.source.name" :disabled="locked || !!opened"
          @click="openAdvice(target.id)">{{ target.label }}</button>
      </div>
    </aside>
    <ScanFill v-if="report && !running" :form="scanForm" :report="report" :refresh="refresh"
      :locked="locked || busy || !!opened" @apply="emit('apply', $event)" @locate="locate" />
    <div class="bar">
      <h3 id="preview-heading"><FileSearch :size="18" />AI 材料预审</h3>
      <strong v-if="alertCount" class="warning">风险提示 {{ alertCount }} 项</strong>
      <button id="preview-refresh" class="action-link" :disabled="busy || locked" @click="refresh()">
        <RefreshCw :size="14" />刷新预审</button>
    </div>
    <p v-if="error" role="alert" class="error">{{ error }} 可刷新预审或继续填写，提交后仍由财务核对。</p>
    <p v-else-if="!report || running" role="status">正在核对材料，完成后自动更新。可继续填写。</p>
    <template v-if="report">
      <p v-if="alertCount" class="muted">{{ basisLabel(report.thresholdBasis) }}达到 {{ amountText(report.thresholdCents) }} 提醒</p>
      <div v-if="compare" class="totals">
        <div v-for="{label, value} in totals" :key="label">
          <small>{{ label }}</small>
          <b :class="{ warning: amount && value != null && amount !== value }">{{ value == null ? '—' : amountText(value) }}</b>
        </div>
      </div>
      <p v-else-if="amount && totals.length > 1" class="match">{{ totals.slice(1).map(t => t.label).join('、') }}与报账金额一致 · {{ amountText(amount) }}</p>
      <p v-for="(issue, i) in report.issues.filter(i => i.attachmentId == null)" :key="i" :class="issue.level"
        :data-preview-issue="issue.code">{{ issue.message }}</p>
      <article v-for="item in report.items" :key="item.id" :data-preview-id="item.id" :data-state="item.state">
        <div class="bar">
          <b>{{ title(item) }}</b>
          <span class="name" :title="item.name">{{ item.name }}</span>
          <small v-if="item.history.length">已核对 {{ item.history.length }} 次</small>
          <button v-if="item.state === 'ready'" class="action-link" :data-preview-open="item.id" :disabled="locked"
            @click="show(item)">查看原文与核对</button>
          <button v-else-if="item.state === 'failed'" class="action-link" :data-preview-retry="item.id"
            :disabled="locked || busy" @click="refresh(item.taskId)">重新识别</button>
        </div>
        <p v-if="item.state === 'failed'" class="warning">{{ item.error || '请核对原件，可重试或更换清晰材料。' }}</p>
        <template v-if="item.state === 'ready'">
          <p v-for="(issue, i) in report.issues.filter(i => i.attachmentId === item.id && (i.level === 'warning' || i.code === 'contract_type'))" :key="i" :class="issue.level"
            :data-preview-issue="issue.code">{{ issue.page ? '第 ' + issue.page + ' 页 · ' : '' }}{{ issue.code === 'contract_type' && acceptsContracts ? '识别到合同，请核对原件并在材料清单改选合同类别。' : issue.message }}</p>
          <details v-if="manual(item.id).length" class="manual_review">
            <summary>{{ manual(item.id).some(i => i.code === 'low_confidence') ? '部分内容不清晰，可替换为原始 PDF 或清晰照片' : '请对照原件核实 ' + manual(item.id).length + ' 项' }} · 不影响下一步</summary>
            <p v-for="(issue,i) in manual(item.id)" :key="i" :data-preview-issue="issue.code">
              {{ issue.page ? '第 ' + issue.page + ' 页 · ' : '' }}{{ issue.message }}
            </p>
          </details>
          <template v-if="item.contract">
            <p v-for="(notice, i) in item.contract.notices" :key="i" class="manual_review">{{ notice }}</p>
            <div class="risks">
              <button v-for="risk in item.contract.findings" :key="risk.code" :class="risk.level" :data-preview-risk="risk.code"
                :disabled="locked" @click="show(item, risk.code)">{{ levels[risk.level] }} · {{ risk.title }}</button>
            </div>
          </template>
        </template>
      </article>
      <p class="muted">提交后由财务独立复核。</p>
    </template>
    <PreviewDetail v-if="opened" ref="detail" :item="opened.item" :report="opened.report" :amount="amount ?? 0"
      :risk="opened.risk" :source="opened.source" :priority="opened.priority" :requirement="opened.requirement" @dismiss="dismiss" />
  </section>
</template>

<style scoped>
#material-previews { font-size: 13px; border-top: 1px solid var(--line); margin-top: 18px; padding-top: 18px; }
.priority, .links { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 12px; }
.priority { margin-bottom: 14px; padding: 10px 12px; background: #f2f8f7; border-radius: 8px; }
.priority p { margin: 3px 0 0; }
.links { margin-left: auto; }
.links button { min-height: 32px; }
.bar, h3, button, .risks { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
h3 { font-size: 16px; }
.bar button { margin-left: auto; }
.name { flex: 1 1 140px; min-width: 0; white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
.totals { display: grid; grid-template-columns: repeat(auto-fit, minmax(125px,1fr)); gap: 8px; margin: 10px 0; }
.match { color:var(--teal); }
summary { cursor:pointer; padding-top:8px; }
.totals div { padding: 10px; background: #f2f8f7; border-radius: 8px; }
.totals b { display: block; font-size: 16px; font-variant-numeric: tabular-nums; margin-top: 5px; overflow-wrap: anywhere; }
article { padding: 12px 0; margin-top: 5px; border-bottom: 1px solid var(--line); }
.warning { color: #a63225; }
.manual_review { color: #8c560d; }
p { margin: 6px 0; overflow-wrap: anywhere; }
p.warning { border-radius: 5px; padding: 6px 10px; background: #fff1ea; }
.muted, small { color: var(--muted); font-size: 12px; }
.risks { margin-top: 8px; }
.risks button { border-radius: 6px; background: #f2f6f6; padding: 5px 8px; font-size: 12px; }
.risks button:hover { text-decoration: underline; }
.risks .high { background: #ffe9e1; color: #a63225; }
.risks .medium { background: #fff0d2; color: #8c560d; }
@media(max-width: 600px) {
  .totals { grid-template-columns: 1fr; gap: 2px; }
  .totals div { display: flex; justify-content: space-between; align-items: center; }
  .totals b { font-size: 14px; margin: 0; }
}
</style>
