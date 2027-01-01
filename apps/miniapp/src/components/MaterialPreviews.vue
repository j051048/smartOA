<script setup lang="ts">
import { computed, onUnmounted, ref, shallowRef, watch } from 'vue'
import { pollDelay, previewProgress } from '../../../shared/preview-poll'
import { correctMaterial, errorText, previewMaterials, request as readStatus } from '@/api'
import { formatCents } from '@/domain'
import { localTime, type Attachment } from '@/office'
import { correction, correctionOriginal, editFields, fieldLabel, fieldValue, kind, matchingReport, original, previewInput, scanOriginal, lineEdited,
  type Editable, type PreviewItem, type PreviewReport } from '@/material-previews'
import { isDigitalInvoice, scanConflict, scanPatch, scanPlan, type ScanForm, type ScanPatch, type ScanSource } from '../../../shared/scan-fill'
import ContractResults from './ContractResults.vue'
import { previewAdvice } from '../../../shared/preview-advice'
import { voucherBanner } from '../../../shared/approval-brief'
import ContractViewer from './ContractViewer.vue'
import VoucherLines from './VoucherLines.vue'

const props = defineProps<{
  files: Attachment[]; amountCents: number; disabled: boolean; active: boolean
  version?: number; hasContract: boolean; scanForm?: ScanForm; automatic?: ScanPatch
}>()
const emit = defineEmits<{
  editing: [boolean]; scan: [ScanPatch]; recognized: [number, string]; analyzed: [PreviewReport]; undo: []
}>()
const report = shallowRef<PreviewReport>()
const failure = ref('')
const loading = ref(false)
const opened = ref(0)
const selected = computed(() => report.value?.items.find(item => item.id === opened.value && item.state === 'ready'))
const doc = computed(() => selected.value ? original(selected.value, report.value) : undefined)
const view = ref<{ page: number; code?: string; line?: number }>()
function banner(id: number) {
  const item = report.value?.items.find(row => row.id === id)
  return item?.voucher && report.value ? voucherBanner(item.voucher.lines, report.value) : undefined
}
const fields = ref<Editable[]>([])
const editing = shallowRef<PreviewItem>()
const digital = computed(() => editing.value?.voucher?.kind === 'invoice' && isDigitalInvoice(
  fields.value.find(f => f.field === 'number')?.text, fields.value.find(f => f.field === 'invoiceCode')?.text))
const shown = computed(() => fields.value.filter(f => !digital.value || f.field !== 'invoiceCode'))
const header = computed(() => shown.value.filter(f => f.lineIndex == null))
const modified = computed(() => fields.value.some(lineEdited))
const reason = ref('')
const editError = ref('')
const saving = ref(false)
const stale = ref(false)
const saved = ref('')
const input = computed(() => previewInput(props.files, props.amountCents))
const pending = computed(() => report.value?.items.filter(item => item.state === 'running').length || 0)
const states = { running: '预审中', ready: '已分析', failed: '需人工核对', skipped: '暂不预审' }
const ocrNotes = new Set(['low_confidence', 'incomplete_row', 'missing_rows'])
const summaries = computed(() => report.value?.items.map(item => {
  const amount = item.voucher?.totalCents ?? item.contract?.amountCents
  const warnings = item.contract?.findings.filter(f => ['high', 'medium'].includes(f.level)) || []
  const issues = report.value!.issues.filter(issue => issue.attachmentId === item.id && issue.message !== item.error)
  const brief = issues.filter(i => i.level === 'warning' || !ocrNotes.has(i.code))
  return { item, amount, warnings, issues, brief, hasNotes: issues.length > brief.length, unclear: issues.some(i => i.code === 'low_confidence'),
    warn: !!warnings.length || issues.some(i => i.level === 'warning'),
    mismatch: !!item.contract && item.code !== 'contract' && props.hasContract && !issues.some(i => i.code === 'contract_type') }
}) || [])
const general = computed(() => report.value?.issues.filter(issue => !issue.attachmentId) || [])

let timer: ReturnType<typeof setTimeout> | undefined
let request = 0
let abortStatus: (() => void) | undefined
function cancel() {
  clearTimeout(timer)
  ++request
  abortStatus?.()
  abortStatus = undefined
  loading.value = false
}
async function refresh(retryId?: number, poll?: number, failures = 0) {
  cancel()
  if (!props.active || !props.files.length || editing.value) return
  const key = request
  const current = input.value
  loading.value = poll === undefined
  failure.value = ''
  try {
    if (poll !== undefined && report.value && pending.value) {
      const progress = await previewProgress(report.value.items, path =>
        readStatus('/' + path, undefined, true, undefined, abort => { abortStatus = abort }), failures)
      if (key !== request) return
      abortStatus = undefined
      if (progress !== 'refresh') {
        const retry = progress === 'retry' ? failures + 1 : 0
        timer = setTimeout(() => refresh(undefined, poll + 1, retry), pollDelay(poll + 1))
        return report.value
      }
    }
    const result = await previewMaterials(retryId ? { ...current, retryId } : current)
    if (key !== request) return
    if (!matchingReport(result, current)) throw new Error('预审材料与当前附件不一致，请刷新。')
    if (result.items.find(i => i.id === opened.value)?.taskId !== selected.value?.taskId) closeDetail()
    report.value = result
    for (const item of result.items) {
      const code = item.contract ? 'contract' : item.voucher?.kind
      if (item.state === 'ready' && !item.code && code && ['invoice', 'receipt', 'contract'].includes(code))
        emit('recognized', item.id, code)
    }
    if (key === request && pending.value) timer = setTimeout(() => refresh(undefined, 0), pollDelay(0))
    return result
  } catch (error) {
    if (key === request) {
      abortStatus = undefined
      if (poll !== undefined || [401, 403].includes((error as {status?: number})?.status ?? 0)) {
        report.value = undefined
        closeDetail()
      }
      failure.value = errorText(error)
    }
  } finally {
    if (key === request) loading.value = false
  }
}
function closeDetail() {
  opened.value = 0
  view.value = undefined
}
function resetEdit() {
  editing.value = undefined
  fields.value = []
  reason.value = editError.value = ''
  stale.value = false
  emit('editing', false)
}
watch(() => JSON.stringify([input.value, props.version]), () => {
  cancel()
  closeDetail()
  report.value = undefined
  saved.value = failure.value = ''
  if (editing.value) resetEdit()
  if (props.active) timer = setTimeout(() => refresh(), 220)
}, { immediate: true, flush: 'sync' })
watch(() => props.active, active => {
  if (active) void refresh()
  else cancel()
})
onUnmounted(cancel)
function edit(item: PreviewItem) {
  cancel()
  fields.value = editFields(item.voucher)
  editing.value = item
  saved.value = ''
  emit('editing', true)
}
function cancelEdit() {
  resetEdit()
  void refresh()
}
async function save() {
  const item = editing.value
  if (!item || saving.value || stale.value) return
  saving.value = true
  editError.value = ''
  try {
    const note = reason.value.trim() || (!modified.value && fields.value.length ? '已核对原件，识别内容无误。' : '')
    await correctMaterial(item.taskId, correction(item.version, note, fields.value))
    if (editing.value !== item) return
    resetEdit()
    saved.value = '核对记录已同步。换件后请重新核对新文件。'
    await refresh()
  } catch (e) {
    if (editing.value !== item) return
    stale.value = (e as {status?: number}).status === 409
    editError.value = stale.value ? '云端记录有变动。本端输入已保留，复制需要的内容后退出并刷新。' : errorText(e)
  } finally { saving.value = false }
}
function toggle(id: number) {
  view.value = undefined
  opened.value = opened.value === id ? 0 : id
}

// Travel expenses are calculated from the itinerary. Reuse OCR and corrections without overwriting that total.
const plan = computed(() => props.scanForm
  ? scanPlan(props.active && !failure.value && !editing.value ? report.value : undefined, props.scanForm)
  : { key:'', rows:[], notices:[], batch:undefined })
const choices = computed(() => plan.value.rows.filter(r => !r.disabled.startsWith('与当前')))
const batch = computed(() => plan.value.batch)
const filled = computed(() => !!props.automatic && Object.keys(props.automatic).length > 0)
const picks = ref<string[]>([])
const confirmed = ref(false)
const scanHint = ref('')
const scanView = shallowRef<ReturnType<typeof scanOriginal | typeof correctionOriginal>>()
// Travel claims have no scan form, so their document viewer cannot rely on the scan plan changing.
watch([report, () => props.active], () => { scanView.value = undefined }, { flush: 'sync' })
const conflict = computed(() => scanConflict(plan.value, picks.value))
const blocked = computed(() => props.disabled || loading.value || !props.active || !!editing.value)
const advice = computed(() => !failure.value && !blocked.value && report.value && matchingReport(report.value, input.value)
  ? previewAdvice(report.value) : undefined)
function openAdvice(id: number) {
  const target = advice.value?.targets.find(t => t.id === id)
  if (!target || scanView.value || view.value) return
  if (advice.value?.retry) void refresh(target.source.taskId)
  else locate(target.source)
}
watch([report, blocked], ([data, busy]) => {
  if (!busy && data && !failure.value && matchingReport(data, input.value)) emit('analyzed', data)
}, { flush: 'post' })
const canConfirm = computed(() => !blocked.value && picks.value.length > 0 && !conflict.value)
const proposed = computed(() => scanPatch(plan.value, picks.value, true))

function clearPicks() {
  picks.value = []
  confirmed.value = false
  scanHint.value = ''
}
watch(() => plan.value.key, () => {
  const changed = picks.value.length > 0
  clearPicks()
  scanView.value = undefined
  if (changed) scanHint.value = '表单或识别结果有变化，请重新勾选并核对原件。'
}, { flush: 'sync' })

function pick(id: string) {
  if (blocked.value || !plan.value.rows.some(r => r.id === id && !r.disabled)) return
  picks.value = picks.value.includes(id) ? picks.value.filter(x => x !== id) : [...picks.value, id]
  confirmed.value = false
  scanHint.value = ''
}
function locate(source: ScanSource) {
  if (!report.value || blocked.value) return
  scanView.value = scanOriginal(report.value, source)
  if (!scanView.value) scanHint.value = '暂无原文预览，请点上方附件核对原件。'
}
function locateCorrection(id: number, page?: number, line?: number) {
  if (!props.active || !report.value || editing.value || failure.value || !matchingReport(report.value, input.value)) return false
  const target = correctionOriginal(report.value, id, page, line)
  if (!target) return false
  scanView.value = target
  return true
}
defineExpose({ locateCorrection })
async function applyScan(merge = false) {
  if (blocked.value || (merge ? !batch.value?.action : !canConfirm.value || !confirmed.value)) return
  // 另一端可能刚刚修正票据。读取同一批材料的最新预审，版本或原值变化后不能沿用勾选。
  const key = plan.value.key
  if (!await refresh() || blocked.value) return
  if (key !== plan.value.key) {
    scanHint.value = merge ? '表单或识别结果有变化，请重新核对合计。' : '表单或识别结果有变化，请重新勾选并核对原件。'
    return
  }
  if (!merge && (!canConfirm.value || !confirmed.value)) return
  const patch = merge ? batch.value!.patch : scanPatch(plan.value, picks.value, confirmed.value)
  if (!Object.keys(patch).length) return
  clearPicks()
  emit('scan', patch)
}
</script>

<template>
  <view id="material-previews" class="card">
    <view class="between">
      <text class="heading">AI 材料预审</text>
      <button class="link" :disabled="loading || !!editing" @tap="refresh()">{{ loading ? '核对中…' : '刷新' }}</button>
    </view>
    <view v-if="failure" class="error">{{ failure }} {{ scanForm ? '请刷新预审，或先保存云草稿。' : '请刷新预审，或对照原件人工核实。' }}{{ report ? '下方为上次获取的结果。' : '' }}</view>
    <view v-if="pending || (!report && !failure)" class="hint tip">正在预审{{ pending ? ' ' + pending + ' 份材料' : '' }}，可以继续填表。</view>
    <view v-if="report && opened" class="hint tip">{{ report.thresholdBasis === 'line_amount' ? '行合计' : '单价' }}达到 ¥{{ formatCents(report.thresholdCents) }} 预警。正式提交后由财务复核。</view>
    <view v-if="saved" class="notice">{{ saved }}</view>
    <view v-if="advice" id="preview-advice" class="priority">
      <text class="name">优先核对</text><text class="hint">· 本地规则</text>
      <view class="tip wrap">{{ advice.action }}</view>
      <view class="links">
        <button v-for="target in advice.targets" :id="'advice-target-' + target.id" :key="target.id"
          class="link" hover-class="pressed" :disabled="!!scanView || !!view" @tap="openAdvice(target.id)">{{ target.label }}</button>
      </view>
    </view>
    <view v-if="report && report.items.length > 1 && ((!batch && report.invoiceTotalCents != null) || report.receiptTotalCents != null)" class="totals">
      <text v-if="!batch && report.invoiceTotalCents != null">发票 ¥{{ formatCents(report.invoiceTotalCents) }}</text>
      <text v-if="report.receiptTotalCents != null">签收 ¥{{ formatCents(report.receiptTotalCents) }}</text>
    </view>
    <view v-for="(issue, i) in general" :key="i" class="notice warning">{{ issue.message }}</view>
    <view v-if="batch || filled || choices.length || plan.notices.length" id="scan-fill" class="part">
      <view v-if="batch" class="batch">
        <view class="between"><text class="heading">合并报账 · {{ batch.tickets.length }} 张发票</text>
          <text v-if="batch.amount" id="scan-total" class="suggestion">¥{{ batch.amount }}</text>
        </view>
        <button v-for="ticket in batch.tickets" :id="'scan-batch-' + ticket.id" :key="ticket.id" class="ticket"
          :disabled="blocked" hover-class="pressed" @tap="locate(ticket.source)">
          <view class="between"><text class="wrap">{{ ticket.caption }}</text><text>{{ ticket.money }} ›</text></view>
          <view class="hint wrap">{{ ticket.source.name }}</view>
          <view v-if="ticket.problem" class="warning">{{ ticket.problem }}</view>
        </button>
        <view v-if="batch.comparison" class="tip">{{ batch.comparison }}</view>
        <view v-if="batch.warning" class="notice warning">{{ batch.warning }}</view>
        <view v-if="batch.patch.title" class="tip wrap">补齐标题　{{ batch.patch.title }}</view>
        <view v-if="batch.patch.description" class="tip wrap">补齐事由　{{ batch.patch.description }}</view>
        <button v-if="batch.action" id="scan-merge" class="apply tip" :disabled="blocked" @tap="applyScan(true)">{{ batch.action }}</button>
      </view>
      <view v-if="filled && automatic" class="notice wrap">
        <view class="between">
          <text class="heading">已自动填入，请核对</text>
          <button id="scan-undo" class="link" :disabled="disabled || !!editing" @tap="emit('undo')">撤销</button>
        </view>
        <view v-if="automatic.amount">金额　¥{{ automatic.amount }}</view>
        <view v-if="automatic.title">标题　{{ automatic.title }}</view>
        <view v-if="automatic.description">事由　{{ automatic.description }}</view>
      </view>
      <view v-if="choices.length" class="between tip">
        <text class="heading">可选填单建议</text>
        <button v-if="picks.length" class="link" :disabled="blocked" @tap="clearPicks">清空勾选</button>
      </view>
      <view v-if="choices.length" class="hint tip">核对原件后勾选，仅替换所选内容。</view>
      <view v-for="note in plan.notices" :key="note" class="notice warning">{{ note }}</view>
      <view v-for="row in choices" :key="row.id" class="candidate"
        :class="{ picked: picks.includes(row.id), muted: !!row.disabled }">
        <button :id="'scan-pick-' + row.id" class="pick row" :disabled="blocked || !!row.disabled"
          :aria-label="row.label + (picks.includes(row.id) ? '，已勾选' : '，未勾选')" hover-class="pressed" @tap="pick(row.id)">
          <text class="tick" :class="{ checked: picks.includes(row.id) }">{{ picks.includes(row.id) ? '✓' : '' }}</text>
          <view class="details wrap">
            <view class="field-name">{{ row.label }}</view>
            <view v-if="row.current" class="hint">原值　{{ row.current }}</view>
            <view class="suggestion">建议　{{ row.value }}</view>
            <view v-if="row.disabled" class="hint">{{ row.disabled }}</view>
          </view>
        </button>
        <button v-for="(source, i) in row.sources" :id="'scan-source-' + row.id + '-' + i" :key="source.attachmentId"
          class="source wrap" :disabled="blocked" hover-class="pressed" @tap="locate(source)">
          <view class="between link"><text>查看原文{{ source.page ? ' · 第 ' + source.page + ' 页' : '' }}</text><text class="chevron" /></view>
          <view v-if="files.length > 1">{{ source.name }}</view>
        </button>
      </view>
      <view v-if="proposed.description" class="notice wrap">带入后的报账事由{{ '\n' + proposed.description }}</view>
      <view v-if="scanHint || conflict" id="scan-hint" class="notice warning">{{ conflict || scanHint }}</view>
      <button v-if="picks.length" id="scan-confirm" class="confirmation row" :disabled="!canConfirm" hover-class="pressed"
        :aria-label="confirmed ? '已确认核对原件' : '确认核对原件'" @tap="confirmed = !confirmed">
        <text class="tick" :class="{ checked: confirmed }">{{ confirmed ? '✓' : '' }}</text>
        <text>已对照原件核实所选字段</text>
      </button>
      <button v-if="picks.length" id="scan-apply" class="apply" :disabled="!confirmed || !canConfirm" hover-class="pressed" @tap="applyScan()">
        {{ loading ? '核对最新结果中…' : '带入报账单（' + picks.length + ' 项）' }}
      </button>
    </view>
    <ContractViewer v-if="scanView" :claim-id="0" :preview-task-id="scanView.taskId" :doc="scanView.doc" :banner="banner(scanView.doc.id)"
      :initial="scanView.initial" @close="scanView = undefined" />
    <view v-for="row in summaries" :id="'preview-' + row.item.id" :key="row.item.id" class="part">
      <view class="between">
        <text class="name wrap">{{ kind(row.item) }}{{ row.amount == null ? '' : ' · ¥' + formatCents(row.amount) }}</text>
        <text class="state" :class="{ rejected: row.warn || row.item.state === 'failed' || row.mismatch }">
          {{ row.warn || row.mismatch ? '有风险提示' : states[row.item.state] }}
        </text>
      </view>
      <view v-if="row.item.state === 'failed'" class="notice warning">
        {{ row.item.error || '未能识别，请核对原件或换件。' }}
        <button class="link" :disabled="loading || !!editing" @tap="refresh(row.item.taskId)">重新预审</button>
      </view>
      <view v-if="files.length > 1 || opened === row.item.id" class="hint wrap tip">{{ row.item.name }}</view>
      <view v-if="row.hasNotes && opened !== row.item.id" class="hint tip">{{ row.unclear ? '部分内容不清晰，可换用原始 PDF 或清晰照片。' : '部分内容需核对，请查看原文。' }}提交后财务会复核。</view>
      <view v-for="(issue, i) in (opened === row.item.id ? row.issues : row.brief)" :key="i" class="notice warning">{{ issue.message }}</view>
      <template v-if="row.item.state === 'ready'">
        <view v-if="row.item.voucher?.seller" class="tip wrap">销售方　{{ row.item.voucher.seller }}</view>
        <view v-if="row.item.voucher?.buyer" class="tip wrap">购买方　{{ row.item.voucher.buyer }}</view>
        <view v-if="row.item.voucher?.lines.length && opened !== row.item.id" class="tip wrap">{{ row.item.voucher.lines[0].name }} · 共 {{ row.item.voucher.lines.length }} 项</view>
        <view v-if="row.item.history.length" class="hint tip">已核对 {{ row.item.history.length }} 次</view>
        <view v-if="row.mismatch" class="notice warning">疑似合同，请将上方材料类别改为合同后重新预审。</view>
        <view v-for="warn in row.warnings" :key="warn.code" class="notice warning">{{ warn.level === 'high' ? '高风险' : '中风险' }} · {{ warn.title }}</view>
        <button :id="'preview-open-' + row.item.id" class="show link" :disabled="!!editing" @tap="toggle(row.item.id)">
          {{ opened === row.item.id ? '收起详情' : '核对结果与原文' }}
        </button>
      </template>
      <template v-if="selected && doc && selected.id === row.item.id">
        <ContractResults v-if="selected.contract" :claim-id="0" :preview-task-id="selected.taskId"
          :report="{ documents: [doc], status: 'ready', canReview: false, complete: false, scope: 'preview' }" />
        <template v-else>
          <view v-if="selected.voucher" class="hint wrap">
            {{ selected.voucher.number || '编号待核对' }} · {{ selected.voucher.date || '日期待核对' }}
            <view v-for="(line, i) in selected.voucher.lines" :key="i" class="tip wrap">
              <text v-if="line.page === 0">人工补录 · </text>
              {{ line.name }} · {{ line.quantity || '数量待核对' }} × {{ line.unitPrice ? '¥' + line.unitPrice : '单价待核对' }}
              {{ line.amountCents == null ? '' : '　¥' + formatCents(line.amountCents) }}
            </view>
          </view>
          <button v-if="doc.pages" class="link show" @tap="view = { page: 1 }">查看标注原文 · 共 {{ doc.pages }} 页</button>
          <button v-for="mark in doc.analysis?.findings" :key="mark.code" class="evidence-link wrap"
            @tap="view = { page: mark.evidence[0].page, line: mark.evidence[0].line, code: mark.code }">
            <view class="between link">{{ mark.title }} · 第 {{ mark.evidence[0].page }} 页第 {{ mark.evidence[0].line }} 行<text class="chevron" /></view>
            <view class="excerpt">{{ mark.evidence[0].text }}</view>
          </button>
          <ContractViewer v-if="view" :claim-id="0" :preview-task-id="selected.taskId" :doc="doc" :banner="banner(selected.id)" :initial="view" @close="view = undefined" />
        </template>
        <view v-for="entry in selected.history" :key="entry.version" class="notice">
          <view class="hint">{{ entry.actor }} · {{ localTime(entry.createdAt) }}</view>
          <view class="wrap">{{ entry.reason }}</view>
          <view v-for="(delta, j) in entry.changes" :key="j" class="wrap">
            {{ fieldLabel(delta) }}　{{ fieldValue(delta.field, delta.before) || '空' }} → {{ fieldValue(delta.field, delta.after) || '空' }}
          </view>
        </view>
        <button v-if="!editing" :id="'preview-edit-' + selected.id" class="link show" :disabled="disabled" @tap="edit(selected)">
          {{ selected.contract ? '补充核对说明' : '修正识别值或补充说明' }}
        </button>
        <view v-else id="preview-editor" class="editor">
          <view class="hint">只修正识别偏差。核对记录单独同步，原件不变。原件内容有误请换件。</view>
          <view v-if="digital" class="hint tip">数电发票只需核对 20 位发票号码。</view>
          <label v-for="field in header" :key="field.id" class="field">
            {{ field.label }}
            <input :id="'preview-' + field.id" v-model="field.text" :disabled="saving || stale" :maxlength="120"
              :placeholder="field.field === 'date' ? 'YYYY-MM-DD' : '未识别'" />
          </label>
          <VoucherLines v-if="fields.length" prefix="preview" :invoice="selected.voucher?.kind === 'invoice'"
            :fields="fields" :disabled="saving || stale" @update="fields = $event" />
          <label class="field">{{ modified || !fields.length ? '修正或核对说明（必填）' : '核对说明（选填）' }}
            <textarea id="preview-reason" v-model="reason" :disabled="saving || stale" :maxlength="500" placeholder="更改识别值时请说明依据" />
          </label>
          <view v-if="editError" class="error">{{ editError }}</view>
          <view class="between">
            <button :disabled="saving" @tap="cancelEdit">{{ stale ? '退出并刷新' : '取消' }}</button>
            <button id="preview-save" class="show link" :disabled="saving || stale" @tap="save">{{ saving ? '同步中…' : modified || reason.trim() || !fields.length ? '保存核对记录' : '已核对无误' }}</button>
          </view>
        </view>
      </template>
    </view>
  </view>
</template>

<style scoped>
.tip { margin-top: 12rpx; }
.priority { margin-top: 16rpx; padding: 18rpx 20rpx 0; background: var(--mist); border-radius: 16rpx; font-size: 27rpx; }
.links { display: flex; flex-wrap: wrap; gap: 0 24rpx; }
.links button { padding: 18rpx 0; text-align: left; }
.batch { padding:20rpx; margin-bottom:16rpx; border-radius:16rpx; background:var(--mist); }
.ticket { width:100%; text-align:left; padding:16rpx 0; border-bottom:1px solid var(--line); font-size:27rpx; color:var(--brand); }
.ticket .hint { font-size:23rpx; }
.part { margin-top: 22rpx; padding-top: 22rpx; border-top: 1px solid var(--line); font-size: 27rpx; }
.name { min-width: 0; margin-right: 16rpx; font-weight: 650; }
.show { padding: 18rpx 0; }
.totals { margin-top: 14rpx; display: flex; gap: 20rpx; flex-wrap: wrap; font-weight: 600; font-size: 27rpx; }
.evidence-link { margin-top: 12rpx; width: 100%; background: #f4f8f7; border-radius: 12rpx; padding: 16rpx; text-align: left; }
.excerpt { margin-top: 6rpx; font-size: 25rpx; }
.notice { margin-top: 12rpx; }
.editor { margin-top: 18rpx; }
.candidate { margin-top: 18rpx; border: 1px solid var(--line); border-radius: 18rpx; overflow: hidden; }
.picked { border-color: var(--brand); background: var(--mist); }
.muted, .confirmation[disabled] { color: var(--muted); }
.pick, .source { width: 100%; padding: 20rpx; text-align: left; border-radius: 0; }
.pick { align-items: flex-start; }
.details { flex: 1; min-width: 0; }
.field-name, .suggestion { font-weight: 600; }
.suggestion { color: var(--brand); }
.tick { flex-shrink: 0; width: 38rpx; height: 38rpx; margin: 2rpx 16rpx 0 0; border: 1px solid #9fb6b3; border-radius: 9rpx; line-height: 35rpx; text-align: center; }
.checked { background: var(--brand); color: #fff; border-color: var(--brand); }
.source { border-top: 1px solid var(--line); background: #f5f8f8; color: var(--muted); font-size: 25rpx; }
.confirmation { width: 100%; padding: 26rpx 0; }
.apply { width: 100%; border-radius: 16rpx; background: var(--brand); color: white; text-align: center; padding: 22rpx; font-weight: 600; }
.apply[disabled] { background: #e6edeb; color: var(--muted); }
</style>
