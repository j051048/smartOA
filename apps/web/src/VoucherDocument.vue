<script setup lang="ts">
import { computed, nextTick, onScopeDispose, ref, watch } from 'vue'
import { ElButton, ElMessage, ElMessageBox } from 'element-plus'
import { PencilLine, ScanLine } from '@lucide/vue'
import { ApiError, errorText, request } from './api'
import { voucherBanner } from '../../shared/approval-brief'
import AnnotatedPage from './AnnotatedPage.vue'
import { lineWarning, validate, type DocumentReview, type Result, type Source } from './finance-review'
import type { Claim } from './office'
import { formatAmount } from './reimbursement'
import { currentReviewError, reviewFailureNotice } from './risk-center'
import { createReadGuard } from './scoped-read'
import { editBody, fields, formatValue, layout, visibleHeader, type Body } from './voucher'

const props = defineProps<{
  doc: DocumentReview; result: Result; claim: Claim; active: boolean; assigned: boolean; saving: boolean
}>()
const emit = defineEmits<{ saved: [value: Result]; reload: []; state: [editing: boolean, processing: boolean] }>()
const model = computed(() => layout(props.doc, props.result))
const attachmentName = (id: number) => props.claim.attachments.find(file => file.id === id)?.name ?? '附件 ' + id
const editing = ref(false)
const draft = ref<Record<string, string>>({})
const reason = ref('')
const selected = ref('')
const viewer = ref<InstanceType<typeof AnnotatedPage>>()
const panel = ref<HTMLElement>()
const feedback = ref<HTMLElement>()
const permission = computed(() => props.assigned && props.result.canEdit === true
  && ['invoice', 'receipt'].includes(props.doc.kind) && props.doc.state === 'ready')
const processing = ref<'preview' | 'corrections'>()
watch([editing, processing], () => emit('state', editing.value, !!processing.value), { flush: 'sync' })
const guard = createReadGuard()
const recalculation = ref<{ result: Result; body: Body }>()
const target = computed(() => ({ key: String(props.doc.id), revisionId: props.claim.id, baseId: props.result.editVersion }))
const notice = ref<ReturnType<typeof reviewFailureNotice>>()
const error = computed(() => currentReviewError(notice.value, target.value))
const stale = ref(false)
const marks = computed(() => model.value.marks)
const selectedMark = computed(() => marks.value.find(m => m.key === selected.value))
const amount = (value: number | null) => value === null ? '待核对' : formatAmount(value)
const source = (line: Source) => '第 ' + line.page + ' 页' + (line.line ? ' · 第 ' + line.line + ' 行' : '')
  + ' · 置信度 ' + (line.confidence * 100).toFixed(1) + '%'
const changed = computed(() => model.value.items.filter(item => draft.value[item.key]?.trim() !== item.value))
const ready = computed(() => !!recalculation.value && !!reason.value.trim() && !processing.value && !stale.value && !props.saving)
const activeCode = computed(() => selectedMark.value?.finding.code)
const hasMark = (code: string) => marks.value.some(m => m.finding.code === code)
function locate(key: string) {
  const exact = marks.value.find(m => m.key === key)
  const options = marks.value.filter(m => m.finding.code === key)
  const index = options.findIndex(m => m.key === selected.value)
  const mark = exact ?? options[(index + 1) % options.length]
  if (!mark) return
  selected.value = mark.key
  viewer.value?.locate(mark.e.page)
}
function select(key: string) {
  selected.value = key
  if (!key) return
  const buttons = panel.value?.querySelectorAll<HTMLElement>('[data-locate]')
  const button = Array.from(buttons ?? []).find(el => el.dataset.locate === activeCode.value)
    ?? panel.value?.querySelector<HTMLElement>('[data-locate="' + key + '"]')
  if (!button) return
  const details = button.closest('details')
  if (details) details.open = true
  button.focus({ preventScroll: true })
  button.scrollIntoView({ block: 'nearest' })
}
function reset(start = false) {
  editing.value = start
  draft.value = start ? Object.fromEntries(model.value.items.map(item => [item.key, item.value])) : {}
  reason.value = ''
  stale.value = false
  notice.value = recalculation.value = undefined
  if (panel.value) panel.value.scrollTop = 0
}
async function canLeave(deciding = false) {
  if (processing.value) return false
  if (!editing.value || (!changed.value.length && !reason.value.trim())) return true
  const hint = deciding ? '审批仅使用已保存的数据。继续审批会放弃本次字段修正和试算结果。' : '当前票据的字段和试算结果尚未保存。'
  return !!await ElMessageBox.confirm(hint, '放弃本次修正？',
    { confirmButtonText: '放弃修正', cancelButtonText: '继续核对', type: 'warning' }).catch(() => false)
}
async function cancel(reload = false) {
  if (!await canLeave()) return
  reset()
  if (reload) emit('reload')
}
watch(draft, () => {
  recalculation.value = undefined
  if (!stale.value) notice.value = undefined
}, { deep: true, flush: 'sync' })
watch(() => props.doc, () => { selected.value = ''; reset() })
watch(() => props.active, active => { if (!active) { selected.value = ''; reset() } })
const exposeFeedback = () => nextTick(() => feedback.value?.scrollIntoView({ block: 'nearest' }))
async function calculate(save: boolean) {
  if (processing.value || props.saving || !permission.value || !editing.value || guard.released() || stale.value) return
  const current = target.value
  try {
    const body = editBody(props.result, props.doc, model.value.items, draft.value, reason.value)
    if (save) {
      if (!ready.value || JSON.stringify(recalculation.value!.body.changes) !== JSON.stringify(body.changes)) return
      const ok = await ElMessageBox.confirm(
        '将保存 ' + body.changes.length + ' 处变更并重新核算本版报账。系统会保留原始识别、修正前后的值和您的依据。审批仍需单独办理。',
        '确认保存票据修正？', { confirmButtonText: '确认保存', cancelButtonText: '继续核对', type: 'warning' }
      ).catch(() => false)
      if (!ok || guard.released() || !ready.value || current !== target.value) return
    }
    const ticket = guard.begin()
    notice.value = undefined
    processing.value = save ? 'corrections' : 'preview'
    const data = await request<Result>('claims/' + props.claim.id + '/review/' + processing.value, body, 'POST', ticket.signal)
    if (!guard.accepts(ticket) || current !== target.value) return
    const next = validate(data, props.claim)
    if (next.editVersion !== body.baseVersion + Number(save)
      || !next.documents.find(x => x.id === body.attachmentId && x.state === 'ready')
      || (save && next.history[0]?.attachmentId !== props.doc.id))
      throw new ApiError('复核版本已变化，请重新读取。', false, 409)
    if (!save) {
      recalculation.value = { result: next, body }
      await exposeFeedback()
    } else {
      reset()
      emit('saved', next)
      ElMessage.success(attachmentName(props.doc.id) + ' 修正已保存，金额与风险提示已更新。')
    }
  } catch (err) {
    if (!guard.released() && current === target.value) {
      stale.value = err instanceof ApiError && ([403, 409].includes(err.status) || (save && err.disconnected))
      if (stale.value) recalculation.value = undefined
      notice.value = reviewFailureNotice(errorText(err) + (stale.value ? ' 请先重新读取并核对保存记录。' : ''), current)
      await exposeFeedback()
    }
  } finally { if (!guard.released()) processing.value = undefined }
}
onScopeDispose(() => guard.cancel())
defineExpose({ canLeave, locateLine: (key: string) => { select(key); locate(key) } })
</script>

<template>
  <div class="review-pair">
    <div ref="panel" class="values">
      <div class="bar">
        <b>{{ editing ? '修正票据字段' : '核对识别字段' }}</b>
        <button v-if="active && permission && !editing" id="voucher-edit" class="action-link" :disabled="saving"
          @click="reset(true)"><PencilLine :size="15" />修正字段</button>
        <button v-if="editing" id="voucher-reset" class="action-link" :disabled="!!processing" @click="cancel()">取消修正</button>
      </div>
      <p v-if="editing" class="tip">金额按元填写。明细与合计各自保留，请按原件逐项修正。清空已有值会记为删除。</p>
      <p v-else class="tip">蓝框为原文，红框提示金额或单价风险，橙框提示置信度偏低。</p>
      <fieldset :disabled="!!processing || saving || stale">
        <div class="head" :class="{ editing }">
          <div v-for="item in visibleHeader(model.header, draft)" :key="item.key" :class="{ current: activeCode === item.key }"
            class="cell" :data-field="item.key">
            <button class="voucher-locate" :data-locate="item.key" :disabled="!hasMark(item.key)"
              @click="locate(item.key)">
              <ScanLine v-if="hasMark(item.key)" :size="14" />{{ item.label }}{{ item.unit ? '（' + item.unit + '）' : '' }}
            </button>
            <input v-if="editing" v-model="draft[item.key]" :id="'voucher-' + item.key" :aria-label="item.label"
              :inputmode="item.unit ? 'decimal' : 'text'" :class="{ modified: draft[item.key] !== item.value }"
              :placeholder="item.key === 'date' ? 'YYYY-MM-DD' : '未填写'" />
            <b v-else>{{ item.shown }}</b>
            <small v-if="editing && draft[item.key] !== item.value">修正前 {{ item.shown }}</small>
            <small v-if="item.original">初始识别 {{ item.original }}</small>
          </div>
        </div>
        <template v-if="editing">
          <div v-for="(row, i) in model.lines" :key="i" class="edit-row" :class="{ current: activeCode === 'line-' + i }">
            <button class="voucher-locate" :data-locate="'line-' + i" :disabled="!hasMark('line-' + i)" @click="locate('line-' + i)">
              <ScanLine :size="14" /> 第 {{ i + 1 }} 项 · {{ source(doc.lines[i]) }}
            </button>
            <div class="line-inputs">
              <label v-for="item in row" :key="item.key">{{ item.label }}{{ item.unit ? '（' + item.unit + '）' : '' }}
                <input :id="'voucher-' + item.key" v-model="draft[item.key]" :aria-label="'第 ' + (i + 1) + ' 项' + item.label"
                  :inputmode="item.field === 'name' ? 'text' : 'decimal'" placeholder="未填写" :class="{ modified: draft[item.key] !== item.value }" />
                <small v-if="draft[item.key] !== item.value">修正前 {{ item.shown }}</small>
                <small v-if="item.original">初始识别 {{ item.original }}</small>
              </label>
            </div>
            <p class="multiline raw">{{ doc.lines[i].evidence }}</p>
          </div>
        </template>
        <div v-else-if="doc.lines.length" class="grid-scroll">
          <table aria-label="票据明细">
            <thead><tr><th>项目</th><th>数量</th><th>单价（元）</th><th>金额（元）</th></tr></thead>
            <tbody v-for="(line, i) in doc.lines" :key="i" class="review-line"
              :class="{ 'over-limit': lineWarning(line, result), current: activeCode === 'line-' + i }">
              <tr>
                <td><button class="voucher-locate" :data-locate="'line-' + i" :disabled="!hasMark('line-' + i)" @click="locate('line-' + i)">
                  <ScanLine v-if="line.box" :size="14" />{{ i + 1 }}. {{ line.name }}</button></td>
                <td>{{ line.quantity ?? '待核对' }}</td>
                <td><b v-if="result.thresholdBasis !== 'line_amount' && lineWarning(line, result)">单价预警 </b>{{ line.unitPrice ?? amount(line.unitPriceCents) }}</td>
                <td><b v-if="result.thresholdBasis === 'line_amount' && lineWarning(line, result)">行合计预警 </b>{{ amount(line.amountCents) }}</td>
              </tr>
              <tr><td colspan="4">
                <small v-if="line.taxRate != null || line.taxCents != null">税率 {{ formatValue('taxRate', line.taxRate) }} · 税额 {{ formatValue('taxCents', line.taxCents == null ? null : String(line.taxCents)) }}</small>
                <template v-for="item in model.lines[i]" :key="item.key">
                  <small v-if="item.original">{{ item.label }}初始识别 {{ item.original }}</small>
                </template>
                <details class="review-evidence">
                  <summary>明细原文 · {{ source(line) }}</summary>
                  <p class="multiline raw">{{ line.evidence }}</p>
                </details>
              </td></tr>
            </tbody>
          </table>
        </div>
        <details v-if="doc.evidence.length" class="review-evidence">
          <summary>查看字段原文（{{ doc.evidence.length }}）</summary>
          <div v-for="(entry, i) in doc.evidence" :key="i" class="raw" :class="{ current: selected === 'field-' + i }">
            <button class="voucher-locate" :data-locate="'field-' + i" :disabled="!entry.box" @click="locate('field-' + i)">
              <ScanLine v-if="entry.box" :size="14" />{{ entry.field }}　{{ entry.value }}
            </button>
            <small>{{ source(entry) }}</small>
            <p class="multiline">{{ entry.text }}</p>
          </div>
        </details>
      </fieldset>
    </div>
    <div v-if="active" class="view">
      <AnnotatedPage ref="viewer" :claim-id="claim.id" :file-id="doc.id" :pages="doc.pages" :active="selected"
        :banner="{ text:voucherBanner(doc.lines,result), tone:doc.lines.some(l => lineWarning(l,result)) ? 'high' : 'manual' }"
        :items="marks" voucher @select="select" />
      <p v-if="selectedMark" class="multiline quote">{{ source(selectedMark.e) }}　{{ selectedMark.e.text }}</p>
    </div>
  </div>
  <div v-if="editing" ref="feedback" class="correction">
    <div class="bar">
      <strong>修正依据（必填） · 已改 {{ changed.length }} 处</strong>
      <button v-if="changed.length" class="action-link" :disabled="!!processing || stale" @click="reset(true)">撤销本次修改</button>
    </div>
    <textarea id="voucher-reason" v-model="reason" rows="2" maxlength="500" aria-label="修正依据"
      placeholder="请填写原件中的正确内容和修正依据，最多 500 字。" :disabled="!!processing || stale" />
    <div v-if="recalculation" id="voucher-result" aria-live="polite">
      <div class="bar"><strong>整单试算 · 尚未保存</strong>
        <b>高风险 {{ recalculation.result.issues.filter(i => i.level === 'warning').length }} 项</b>
      </div>
      <p>发票合计（元）　{{ amount(result.invoiceTotalCents) }} → {{ amount(recalculation.result.invoiceTotalCents) }}</p>
      <p>签收合计（元）　{{ amount(result.receiptTotalCents) }} → {{ amount(recalculation.result.receiptTotalCents) }}</p>
      <div class="changes">
        <p v-for="(entry, i) in recalculation.body.changes" :key="i">
          <template v-if="entry.lineIndex !== null">第 {{ entry.lineIndex + 1 }} 项 · </template>
          {{ fields[entry.field] }}　{{ model.items.find(f => f.field === entry.field && f.index === entry.lineIndex)?.shown }}
          → <b>{{ formatValue(entry.field, entry.value) }}</b>
        </p>
      </div>
      <div class="changes">
        <p v-for="(issue, i) in recalculation.result.issues" :key="i" :class="issue.level === 'warning' ? 'error' : 'warn'">
          <b v-if="issue.attachmentId">{{ attachmentName(issue.attachmentId) }}<template v-if="issue.page"> · 第 {{ issue.page }} 页</template>　</b>
          {{ issue.message }}
        </p>
        <p v-if="!recalculation.result.issues.length">暂无自动提示，仍需人工核对。</p>
      </div>
    </div>
    <p v-if="error" class="error" role="alert">{{ error }} <button v-if="stale" class="action-link" @click="cancel(true)">重新读取</button></p>
    <div class="bar">
      <span>{{ recalculation ? '保存将保留历史并更新整单风险。' : '保存前请先重新核算。' }}</span>
      <div>
        <ElButton id="voucher-preview" plain type="primary" :loading="processing === 'preview'"
          :disabled="!!processing || stale || !changed.length" @click="calculate(false)">重新核算</ElButton>
        <ElButton id="voucher-save" type="primary" :loading="processing === 'corrections'" :disabled="!ready"
          @click="calculate(true)">保存修正</ElButton>
      </div>
    </div>
  </div>
</template>

<style scoped>
.review-pair { display: grid; grid-template-columns: minmax(0, 10fr) minmax(0, 11fr); gap: 14px; margin: 10px 0; }
.values { max-height: min(calc(68dvh + 88px), 908px); overflow: auto; padding-right: 6px; }
.bar, .action-link, .voucher-locate { display: flex; gap: 6px; align-items: center; }
.bar { flex-wrap: wrap; justify-content: space-between; }
.bar .action-link { padding: 4px 0; }
small, .tip { color: var(--muted); font-size: 12px; display: block; margin: 4px 0; }
fieldset { border: 0; padding: 0; margin: 0; min-width: 0; }
.head, .line-inputs { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; margin: 10px 0; }
.cell { background: #f2f7f8; padding: 9px 10px; border-radius: 6px; }
.cell b { display: block; margin-top: 4px; font-weight: 600; }
.cell[data-field=totalCents] { color: #106966; background: #e7f6f4; }
.cell[data-field=buyer], .cell[data-field=seller] { grid-column: 1/-1; }
.current { background: #e5f8f5; box-shadow: inset 3px 0 var(--teal); }
.voucher-locate { font-size: 12px; color: var(--teal); text-align: left; padding: 2px 0; }
.voucher-locate :deep(svg) { flex: none; }
.voucher-locate:hover:not(:disabled) { text-decoration: underline; }
.voucher-locate:disabled { opacity: 1; color: #556d77; cursor: default; }
.view :deep(.high) { --ink: #c2342e; }
.view :deep(.low) { --ink: #2366a3; }
.view :deep(.medium) { --ink: #ad6602; }
.view, table, .cell { font-variant-numeric: tabular-nums; }
.quote { margin: 8px 0; padding: 8px; background: #e7f6f4; border-radius: 5px; font-size: 12px; }
table { border-collapse: collapse; width: 100%; }
thead { position: sticky; top: 0; }
th, td { padding: 7px 6px 0; text-align: right; white-space: nowrap; }
th { font-weight: 500; background: #f1f6f7; padding-bottom: 7px; }
th:first-child, td:first-child { white-space: normal; text-align: left; }
td[colspan] { padding: 0 6px; border-bottom: 1px solid var(--line); }
.over-limit { background: #fff4ec; }
.over-limit td:nth-child(3) { color: #a7392d; font-weight: 600; }
summary { color: #09736d; cursor: pointer; padding: 7px 0; font-size: 12px; }
summary:hover { text-decoration: underline; }
.raw { padding: 7px; background: #f6f9fa; margin-bottom: 6px; }
.raw p { margin: 0; }
input, textarea { width: 100%; border: 1px solid #cadbdd; border-radius: 5px; padding: 7px; margin-top: 5px; }
input.modified { background: #fff8ee; border-color: #d99d48; }
textarea { resize: vertical; margin-bottom: 5px; }
.edit-row, .correction { border-top: 1px solid var(--line); padding-top: 10px; margin-top: 12px; }
.line-inputs { grid-template-columns: repeat(3, minmax(0, 1fr)); font-size: 12px; }
.line-inputs label:first-child { grid-column: 1/-1; }
#voucher-result { border: 1px solid #c6dedb; padding: 12px 14px; margin-bottom: 10px; border-radius: 7px; background: #f5fbfa; }
#voucher-result p { margin: 5px 0; font-size: 13px; }
.changes { overflow: auto; max-height: 195px; margin-top: 6px; border-top: 1px solid #d9e8e5; }
@media (max-width: 840px) {
  .review-pair { display: flex; flex-direction: column; }
  .values { max-height: none; padding: 0; }
  th, td { font-size: 12px; padding-inline: 4px; }
  th:first-child { min-width: 65px; }
  .over-limit b { display: block; }
  .line-inputs { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
</style>
