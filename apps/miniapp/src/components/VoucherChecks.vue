<script setup lang="ts">
import { computed, onUnmounted, ref, shallowRef, watch } from 'vue'
import { request, errorText } from '@/api'
import { formatCents } from '@/domain'
import { localTime, type Claim } from '@/office'
import { correction, editFields, fieldLabel, fieldValue, original, type Editable } from '@/material-previews'
import { isDigitalInvoice } from '../../../shared/scan-fill'
import { authorizedReport, billState, editBody, thresholdState, type Bill, type Finance } from '@/finance-audit'
import ContractViewer from './ContractViewer.vue'
import VoucherLines from './VoucherLines.vue'

const props = defineProps<{ claim: Claim; report: Finance; disabled: boolean }>()
const emit = defineEmits<{ correct: [body: ReturnType<typeof editBody>]; retry: []; editing: [boolean] }>()
const amount = (value: number | null) => value == null ? '待核对' : '¥' + formatCents(value)
const policy = computed(() => (props.report.thresholdBasis === 'line_amount' ? '行合计' : '单价') + ' ≥ ' + amount(props.report.thresholdCents))
const bills = computed(() => props.report.documents.filter(d => d.state !== 'skipped' || d.declared === 'receipt' || d.declared === 'acceptance')
  .map(doc => ({ doc, ...billState(doc, props.report) }))
  .sort((a,b) => ['red','amber','grey','green'].indexOf(a.tone) - ['red','amber','grey','green'].indexOf(b.tone)))
const retry = computed(() => props.report.status !== 'running' && (props.report.status === 'not_run' || bills.value.some(r => r.doc.state === 'failed')))
const issues = computed(() => props.report.issues.filter(i => !bills.value.some(r => r.doc.id === i.attachmentId)))
const opened = ref(0)
const current = computed(() => bills.value.find(r => r.doc.id === opened.value))
const doc = computed(() => current.value?.doc)
const annotated = computed(() => doc.value && original({ id: doc.value.id, name: doc.value.name, pages: doc.value.pages,
  voucher: doc.value, contract: null }, props.report))
const view = ref<{ page: number; code?: string; line?: number }>()
const offset = ref(0)
const chunk = 10
const rows = computed(() => doc.value?.lines.slice(offset.value,offset.value + chunk).map((line,i) =>
  ({ line, index: i + offset.value, code: String(doc.value!.evidence.length + i + offset.value), state: thresholdState(line, props.report) })) || [])
const header = computed(() => doc.value?.state === 'ready' ? editFields(doc.value).filter(f => f.lineIndex == null && f.text
  && (f.field !== 'invoiceCode' || !isDigitalInvoice(doc.value?.number, doc.value?.invoiceCode))) : [])
const history = computed(() => props.report.history.filter(e => e.attachmentId === opened.value))
const fields = ref<Editable[]>([])
const editing = computed(() => fields.value.length > 0)
const digital = computed(() => isDigitalInvoice(fields.value.find(f => f.field === 'number')?.text,
  fields.value.find(f => f.field === 'invoiceCode')?.text))
const shown = computed(() => fields.value.filter(f => f.lineIndex == null && (!digital.value || f.field !== 'invoiceCode')))
const reason = ref('')
const failure = ref('')
const checking = ref(false)
const trial = shallowRef<Finance>()
const proof = shallowRef<ReturnType<typeof editBody>>()
let seq = 0

function toggle(d: Bill) {
  if (editing.value) return
  offset.value = 0
  view.value = undefined
  opened.value = opened.value === d.id ? 0 : d.id
}
function toggleEdit(start: boolean) {
  if (checking.value || props.disabled) return
  fields.value = start && doc.value && props.report.canEdit ? editFields(doc.value) : []
  reason.value = failure.value = ''
  invalidate()
  emit('editing', editing.value)
}
function invalidate() {
  ++seq
  trial.value = proof.value = undefined
}
watch([fields, reason], invalidate, { deep: true, flush: 'sync' })
watch(() => [props.report.sourceToken, props.report.editVersion].join('/'), () => {
  view.value = undefined
  fields.value = []
  checking.value = false
  emit('editing', false)
})
onUnmounted(() => { invalidate(); emit('editing', false) })
function body() {
  if (!doc.value) throw new Error('请选择要核对的票据。')
  const data = correction(props.report.editVersion,reason.value,fields.value)
  return editBody(props.report,doc.value,data)
}
async function preview() {
  if (checking.value || props.disabled || !editing.value) return
  invalidate()
  const key = seq
  failure.value = ''
  checking.value = true
  try {
    const input = body()
    const result = await request<Finance>('/claims/' + props.claim.id + '/review/preview', input)
    if (key !== seq) return
    trial.value = authorizedReport(result,props.claim)
    proof.value = input
  } catch (err) { if (key === seq) failure.value = errorText(err) }
  finally { checking.value = false }
}
function save() {
  if (!trial.value || checking.value || props.disabled || !proof.value) return
  try {
    if (JSON.stringify(proof.value) !== JSON.stringify(body())) throw new Error('输入已变化，请重新核算。')
    emit('correct',proof.value)
  } catch (err) { failure.value = errorText(err) }
}
</script>

<template>
  <view>
    <view class="between money">
      <text>发票 {{ amount(report.invoiceTotalCents) }}</text>
      <text>签收 {{ amount(report.receiptTotalCents) }}</text>
    </view>
    <view class="hint tip">预警线 · {{ policy }}。如识别失败，请直接打开附件按原件核对。</view>
    <view v-if="report.status === 'running'" class="hint tip">正在识别，结果将自动更新。</view>
    <button v-if="retry && claim.canDecide" class="link tap" :disabled="disabled || editing" @tap="emit('retry')">重新识别票据</button>
    <view v-for="(issue,i) in issues" :key="i" class="notice warning">{{ issue.message }}</view>
    <view v-for="item in bills" :key="item.doc.id" class="audit-part">
      <button :id="'voucher-' + item.doc.id" class="between doc" :disabled="editing" @tap="toggle(item.doc)">
        <text class="wrap name">{{ item.doc.name }}</text>
        <text class="light" :class="item.tone">{{ item.label }} {{ item.doc.id === opened ? '−' : '+' }}</text>
      </button>
      <view class="hint">{{ item.doc.kind === 'receipt' ? '签收单' : item.doc.kind === 'invoice' ? '发票' : '凭证' }} · {{ amount(item.doc.totalCents) }} · {{ item.doc.lines.length }} 行</view>
      <view v-for="(issue,i) in item.issues" :key="i" class="notice warning">{{ issue.message }}</view>
      <template v-if="doc && annotated && doc.id === item.doc.id">
        <button v-if="doc.pages" class="link tap" @tap="view = { page: 1 }">查看标注原文 · 共 {{ doc.pages }} 页</button>
        <view v-for="field in header" :key="field.id" class="hint wrap">{{ field.label }}　{{ field.text }}</view>
        <view v-for="r in rows" :key="r.index" class="line" :class="r.state">
          <view class="between"><text class="name wrap">第 {{ r.index + 1 }} 项 · {{ r.line.name }}</text>
            <text v-if="r.state !== 'below'" class="light" :class="r.state === 'alert' ? 'red' : 'grey'">{{ r.state === 'alert' ? '达到预警线' : '待核对' }}</text>
          </view>
          <view class="hint">数量 {{ r.line.quantity || '待核对' }}　单价 {{ r.line.unitPrice == null ? amount(r.line.unitPriceCents) : '¥' + r.line.unitPrice }}</view>
          <view class="between">
            <text>行合计 {{ amount(r.line.amountCents) }}</text>
            <button v-if="r.line.page > 0 && r.line.page <= doc.pages" class="link tap"
              @tap="view = { page: r.line.page, line: r.line.line, code: r.code }">定位第 {{ r.line.page }} 页</button>
            <text v-if="r.line.page === 0" class="hint">人工补录 · 无原文定位</text>
          </view>
        </view>
        <view v-if="doc.lines.length > chunk" class="between">
          <button class="link tap" :disabled="offset === 0" @tap="offset -= chunk">上一组</button>
          <text class="hint">第 {{ offset + 1 }}–{{ offset + rows.length }} 项</text>
          <button class="link tap" :disabled="offset + chunk >= doc.lines.length" @tap="offset += chunk">下一组</button>
        </view>
        <view v-for="entry in history" :key="entry.version" class="notice">
          <view class="hint">{{ entry.actor }} · {{ localTime(entry.createdAt) }}</view>
          <view class="wrap">{{ entry.reason }}</view>
          <view v-for="(delta,i) in entry.changes" :key="i" class="wrap">{{ fieldLabel(delta) }}　{{ fieldValue(delta.field,delta.before) || '空' }} → {{ fieldValue(delta.field,delta.after) || '空' }}</view>
        </view>
        <button v-if="!editing && report.canEdit && doc.state === 'ready' && (doc.kind === 'receipt' || doc.kind === 'invoice')"
          class="link tap" :id="'voucher-edit-' + doc.id" :disabled="disabled" @tap="toggleEdit(true)">修正识别值并重新核算</button>
        <template v-if="editing">
          <view class="notice">只修正识别偏差，原件有误请退回补件。更改后相关核对意见需重新确认。</view>
          <label v-for="f in shown" :key="f.id" class="field audit-input">
            {{ f.label }}
            <input :id="'voucher-' + f.id" v-model="f.text" :disabled="disabled || checking" :maxlength="120" :placeholder="f.field === 'date' ? 'YYYY-MM-DD' : '未识别'" />
          </label>
          <VoucherLines prefix="voucher" :invoice="doc.kind === 'invoice'" :fields="fields"
            :disabled="disabled || checking" @update="fields = $event" />
          <label class="field audit-input">修正依据
            <textarea id="voucher-reason" v-model="reason" :disabled="disabled || checking" :maxlength="500" placeholder="请说明原件内容和修正原因" />
          </label>
          <view v-if="trial" class="notice">
            <view>本次试算 · 尚未保存</view>
            <view>发票 {{ amount(trial.invoiceTotalCents) }}　签收 {{ amount(trial.receiptTotalCents) }}</view>
            <view v-for="(issue,i) in trial.issues" :key="i" class="wrap tip">{{ issue.message }}</view>
          </view>
          <view v-if="failure" class="error">{{ failure }}</view>
          <view class="between">
            <button class="tap" :disabled="disabled || checking" @tap="toggleEdit(false)">取消修正</button>
            <button v-if="!trial" id="voucher-preview" class="link tap" :disabled="disabled || checking" @tap="preview">{{ checking ? '核算中…' : '重新核算' }}</button>
            <button v-else id="voucher-save" class="link tap" :disabled="disabled" @tap="save">确认保存修正</button>
          </view>
        </template>
      </template>
    </view>
    <ContractViewer v-if="view && annotated && current" :claim-id="claim.id" :doc="annotated" :voucher="true"
      :initial="view" :banner="policy + ' · ' + (current.alerts ? '达到预警线 ' + current.alerts + ' 项' : current.label)" @close="view = undefined" />
  </view>
</template>

<style scoped>
@import './finance-audit.css';
.doc { width:100%; padding:8rpx 0; }
.tip { margin-top:12rpx; }
.money { gap:12rpx; flex-wrap:wrap; font-size:28rpx; font-weight:650; }
.name { font-weight:650; margin-right:12rpx; min-width:0; }
.tap { padding:20rpx 0; }
.line { padding:16rpx 18rpx 0; margin-top:14rpx; background:#f4f8f7; border-radius:14rpx; }
.alert { background:#fff2f0; }
</style>
