<script setup lang="ts">
import { computed, ref } from 'vue'
import { canSeeOriginal, contractStates, decisions, riskLevels, type ContractDocument, type ContractReport, type Evidence } from '@/contracts'
import { formatCents } from '@/domain'
import { localTime } from '@/office'
import ContractViewer from './ContractViewer.vue'

const props = defineProps<{ claimId: number; report: ContractReport; previewTaskId?: number }>()
const visible = computed(() => canSeeOriginal(props.report))
const selection = ref<{ id: number; page: number; code?: string; line?: number }>()
const selected = computed(() => props.report.documents.find(doc => doc.id === selection.value?.id))
function open(doc: ContractDocument, code?: string, evidence?: Evidence) {
  if (!visible.value || doc.pages < 1) return
  selection.value = { id: doc.id, page: evidence?.page ?? 1, code, line: evidence?.line }
}
function title(doc: ContractDocument, code: string) {
  return doc.analysis?.findings.find(item => item.code === code)?.title || code
}
</script>

<template>
  <view>
    <view v-if="!previewTaskId" class="hint intro">系统筛查仅供参考，请以原件与人工复核为准。{{ report.complete ? '财务已完成复核。' : '' }}</view>
    <view v-for="doc in report.documents" :key="doc.id" class="document">
      <view v-if="!previewTaskId" class="between">
        <text class="wrap name">{{ doc.name }}</text>
        <text class="state" :class="{ rejected: doc.state === 'failed', archived: doc.state === 'ready' }">{{ contractStates[doc.state] }}</text>
      </view>
      <view v-if="doc.state === 'running'" class="hint intro">正在识别合同条款，结果将自动更新。</view>
      <view v-if="doc.state === 'failed' || doc.state === 'not_run'" class="notice warning">
        {{ visible && doc.error || '暂无识别结果，请由财务人员核对原件。' }}
        <text v-if="report.canReview && !doc.review">可在 Web 端重试或按原件复核。</text>
      </view>
      <template v-if="doc.analysis">
        <view v-if="visible" class="meta">
          <view class="wrap">甲方 · {{ doc.analysis.partyA || '待核验' }}{{ doc.analysis.schoolRole === 'A' ? '（校方）' : '' }}</view>
          <view class="wrap">乙方 · {{ doc.analysis.partyB || '待核验' }}{{ doc.analysis.schoolRole === 'B' ? '（校方）' : '' }}</view>
          <view>合同金额 · {{ doc.analysis.amountCents == null ? '待核验' : '¥' + formatCents(doc.analysis.amountCents) }}</view>
          <button v-if="doc.pages" class="link show-page" @tap="open(doc)">查看标注原文 · 共 {{ doc.pages }} 页</button>
          <view v-for="(notice, n) in doc.analysis.notices" :key="n" class="notice warning">{{ notice }}</view>
        </view>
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
        </view>
      </template>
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
