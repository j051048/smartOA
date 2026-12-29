<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { canSeeOriginal, contractStates, decisions, riskLevels, type ContractDocument, type ContractReport, type Evidence } from '@/contracts'
import { formatCents } from '@/domain'
import { localTime } from '@/office'
import { contractBody, newContractDraft, type Choice, type ContractDraft, type Task } from '@/finance-audit'
import { errorText } from '@/api'
import { canConfirmLowRisk } from '../../../shared/approval-brief'
import ContractViewer from './ContractViewer.vue'
import AiAdvice from './AiAdvice.vue'

const props = defineProps<{ claimId: number; revision?: number; report: ContractReport; previewTaskId?: number; disabled?: boolean }>()
const emit = defineEmits<{ submit: [id: number, body: ReturnType<typeof contractBody>]; retry: [] }>()
const choices: Choice[] = ['confirmed','corrected','dismissed']
const canReview = computed(() => !props.previewTaskId && props.report.scope === 'full' && props.report.canReview)
const retry = computed(() => canReview.value && props.report.status !== 'running' &&
  props.report.documents.some(d => !d.review && ['failed','not_run'].includes(d.state)))
const forms = ref<Record<number, ContractDraft & { stamp: string; failure: string }>>({})
// 轮询其他合同不丢失已填内容。任务、重试次数或状态变化后必须重新核对。
watch(() => props.report, report => {
  const next: typeof forms.value = {}
  if (canReview.value) for (const doc of report.documents as Task[]) {
    if (doc.review || doc.state === 'not_run') continue
    const stamp = [props.claimId, doc.taskId, doc.attempt, doc.state].join('-')
    const old = forms.value[doc.id]
    next[doc.id] = old?.stamp === stamp ? old : { ...newContractDraft(), stamp,
      failure: old ? '识别状态已变化，请重新核对。' : '' }
  }
  forms.value = next
}, { immediate: true })
function untouched(doc:ContractDocument) {
  const draft = forms.value[doc.id]
  if (!draft || !canReview.value || doc.state !== 'ready') return []
  return (doc.analysis?.findings || []).filter(f => canConfirmLowRisk(f,draft.decisions[f.code]))
}
function confirmLow(doc:ContractDocument) {
  if (props.disabled) return
  for (const item of untouched(doc)) forms.value[doc.id].decisions[item.code].decision = 'confirmed'
}
function save(doc: ContractDocument) {
  const draft = forms.value[doc.id]
  if (!draft || !canReview.value || props.disabled) return
  draft.failure = ''
  try { emit('submit', doc.id, contractBody(props.report, doc, draft)) }
  catch (error) { draft.failure = errorText(error) }
}
const visible = computed(() => canSeeOriginal(props.report))
const selection = ref<{ id: number; page: number; code?: string; line?: number }>()
const selected = computed(() => props.report.documents.find(doc => doc.id === selection.value?.id))
function open(doc: ContractDocument, code?: string, evidence?: Evidence) {
  if (!visible.value || doc.pages < 1) return
  selection.value = { id: doc.id, page: evidence?.page ?? 1, code, line: evidence?.line }
}
function showPage(doc: ContractDocument, page: number) {
  if (page > 0 && page <= doc.pages && visible.value) selection.value = { id: doc.id, page }
}
function title(doc: ContractDocument, code: string) {
  return doc.analysis?.findings.find(item => item.code === code)?.title || code
}
</script>

<template>
  <view>
    <view v-if="!previewTaskId" class="hint intro">系统筛查仅供参考，请以原件与人工复核为准。{{ report.complete ? '财务已完成复核。' : '' }}</view>
    <button v-if="retry" class="link show-page" :disabled="disabled" @tap="emit('retry')">重新识别未完成的合同</button>
    <view v-for="doc in report.documents" :key="doc.id" class="document">
      <view v-if="!previewTaskId" class="between">
        <text class="wrap name">{{ doc.name }}</text>
        <text class="state" :class="{ rejected: doc.state === 'failed', archived: doc.state === 'ready' }">{{ contractStates[doc.state] }}</text>
      </view>
      <view v-if="doc.state === 'running'" class="hint intro">正在识别合同条款，结果将自动更新。</view>
      <view v-if="doc.state === 'failed' || doc.state === 'not_run'" class="notice warning">
        {{ visible && doc.error || '暂无识别结果，请由财务人员核对原件。' }}
        <text v-if="canReview && !doc.review">{{ doc.state === 'not_run' ? ' 请先发起识别。' : ' 可重试或按原件复核。' }}</text>
      </view>
      <template v-if="doc.analysis">
        <view v-if="visible" class="meta">
          <view class="wrap">甲方 · {{ doc.analysis.partyA || '待核验' }}{{ doc.analysis.schoolRole === 'A' ? '（校方）' : '' }}</view>
          <view class="wrap">乙方 · {{ doc.analysis.partyB || '待核验' }}{{ doc.analysis.schoolRole === 'B' ? '（校方）' : '' }}</view>
          <view>合同金额 · {{ doc.analysis.amountCents == null ? '待核验' : '¥' + formatCents(doc.analysis.amountCents) }}</view>
          <button v-if="doc.pages" class="link show-page" @tap="open(doc)">查看标注原文 · 共 {{ doc.pages }} 页</button>
          <view v-for="(notice, n) in doc.analysis.notices" :key="n" class="notice warning">{{ notice }}</view>
        </view>
        <AiAdvice v-if="!disabled && revision && !previewTaskId && report.scope === 'full' && doc.state === 'ready'"
          :input="{ scene: 'contract', claimId, revision, attachmentId: doc.id }" :pages="doc.pages"
          @page="showPage(doc, $event)" />
        <button v-if="untouched(doc).length" class="link show-page" :id="'low-risks-'+doc.id" :disabled="disabled"
          @tap="confirmLow(doc)">已核对，确认其余 {{ untouched(doc).length }} 项低风险</button>
        <view v-for="item in doc.analysis.findings" :key="item.code" class="finding">
          <view class="between">
            <text class="wrap name">{{ item.title }}</text>
            <text class="state risk" :class="item.level">{{ riskLevels[item.level] }}</text>
          </view>
          <view v-if="item.reason" class="wrap intro">{{ item.reason }}</view>
          <view v-if="visible && item.suggestion" class="hint wrap intro">建议 · {{ item.suggestion }}</view>
          <template v-if="visible">
            <button v-for="(e, i) in item.evidence" :key="i" class="evidence-link wrap" :class="item.level"
              hover-class="pressed" @tap="open(doc, item.code, e)">
              <view class="between link">定位原文 · 第 {{ e.page }} 页第 {{ e.line }} 行<text class="chevron" /></view>
              <view class="excerpt">{{ e.text }}</view>
            </button>
          </template>
          <template v-if="forms[doc.id]?.decisions[item.code]">
            <view class="audit-options">
              <button v-for="value in choices" :key="value" :id="'contract-' + doc.id + '-' + item.code + '-' + value"
                :class="{ chosen: forms[doc.id].decisions[item.code].decision === value }" :disabled="disabled"
                @tap="forms[doc.id].decisions[item.code].decision = value">{{ decisions[value] }}</button>
            </view>
            <label v-if="forms[doc.id].decisions[item.code].decision" class="field audit-input">
              {{ forms[doc.id].decisions[item.code].decision === 'confirmed' ? '备注（选填）' : '处置依据（必填）' }}
              <textarea v-model="forms[doc.id].decisions[item.code].note" :maxlength="300" :disabled="disabled" placeholder="对照原件说明情况" />
            </label>
          </template>
        </view>
      </template>
      <view v-if="forms[doc.id]" class="audit-part">
        <button v-if="doc.state !== 'ready'" class="link" :disabled="disabled" @tap="forms[doc.id].manual = !forms[doc.id].manual">
          {{ forms[doc.id].manual ? '☑' : '☐' }} 已对照上方合同原件逐页人工复核
        </button>
        <label class="field audit-input">本份合同复核意见
          <textarea :id="'contract-summary-' + doc.id" v-model="forms[doc.id].summary" :disabled="disabled" :maxlength="500" placeholder="请说明核对结论及风险处置措施" />
        </label>
        <view v-if="forms[doc.id].failure" class="error">{{ forms[doc.id].failure }}</view>
        <button :id="'contract-submit-' + doc.id" class="audit-submit" :disabled="disabled" @tap="save(doc)">保存本份合同复核意见</button>
      </view>
      <view v-if="report.scope === 'full' && doc.review" class="notice review">
        <view class="link">财务复核 · {{ doc.review.manual ? '按原件复核' : '逐项复核' }}</view>
        <view class="hint">{{ doc.review.reviewer }} · {{ localTime(doc.review.reviewedAt) }}</view>
        <view class="wrap intro">{{ doc.review.summary }}</view>
        <view v-for="record in doc.review.decisions" :key="record.code" class="wrap intro">
          {{ title(doc, record.code) }} · {{ decisions[record.decision] }}{{ record.note ? '，' + record.note : '' }}
        </view>
      </view>
    </view>
    <ContractViewer v-if="visible && selected && selection" :claim-id="claimId" :doc="selected"
      :preview-task-id="previewTaskId" :initial="selection" @close="selection = undefined" />
  </view>
</template>

<style scoped>
@import './finance-audit.css';
.intro { margin-top: 12rpx; }
.document { margin-top: 28rpx; padding-top: 26rpx; border-top: 2px solid var(--line); }
.name { min-width: 0; font-weight: 650; margin-right: 16rpx; }
.meta { line-height: 1.8; font-size: 26rpx; margin-top: 16rpx; }
.show-page { padding: 14rpx 0; }
.finding { margin-top: 20rpx; border-top: 1px solid var(--line); padding-top: 20rpx; font-size: 27rpx; }
.high { color: #a52d2d; }
.medium { color: #865012; }
.low { color: #145ea6; }
.manual { color: #536b75; }
.risk.high { background: #fff0ee; }
.risk.medium { background: #fff3d9; }
.risk.manual { background: #eef2f4; }
.evidence-link { margin: 16rpx 0 0; padding: 18rpx 20rpx; background: #f5f8f8; border-left: 6rpx solid currentColor; border-radius: 0 14rpx 14rpx 0; text-align: left; }
.evidence-link .link { font-size: 26rpx; }
.excerpt { margin-top: 6rpx; color: var(--ink); font-size: 26rpx; }
</style>
