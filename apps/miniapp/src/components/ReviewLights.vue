<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { type Claim } from '@/office'
import { type ContractReport } from '@/contracts'
import { billState, type Clearance, type Finance } from '@/finance-audit'
import ContractResults from './ContractResults.vue'
import FinanceChecks from './FinanceChecks.vue'
import VoucherChecks from './VoucherChecks.vue'
import AiAdvice from './AiAdvice.vue'
import { currentUser } from '@/api'

const props = defineProps<{
  claim: Claim; reviewing: boolean; contracts?: ContractReport; report?: Clearance; finance?: Finance
  contractError: string; checkError: string; financeError: string; disabled: boolean; editing: boolean
}>()
const emit = defineEmits<{
  submit: [path: string, body: object]; reload: []; editing: [value: boolean]
}>()
const choices = ref<Record<string, boolean>>({})
const other = computed(() => {
  const user = currentUser()
  return !!user && user.id !== props.claim.submitterId
})
const groups = computed(() => {
  const rows: { key: string; label: string; tone: string; summary: string }[] = []
  if (props.claim.attachments.some(f => f.code === 'contract')) {
    const report = props.contracts
    const high = report?.documents.some(d => d.analysis?.findings.some(f => f.level === 'high'))
    const warning = report?.documents.some(d => d.analysis?.findings.some(f => f.level === 'medium'))
    const done = report?.complete && report.status === 'ready' &&
      report.documents.every(d => d.analysis?.findings.every(f => f.level === 'low'))
    rows.push({ key: 'contracts', label: '合同风险', tone: high ? 'red' : warning ? 'amber' : done ? 'green' : 'grey',
      summary: props.contractError ? '请刷新' : !report ? '读取中' : report.complete ? '已复核' : report.canReview ? '待复核' : '查看' })
  }
  if (props.reviewing) {
    const review = props.finance
    const r = props.report
    const docs = review?.documents.filter(d => d.state !== 'skipped')
    const tones = docs?.map(d => billState(d,review!).tone) || []
    const needsReceipt = !r || r.waiting || r.items.some(i => i.key.startsWith('receipt-') &&
      !r.history.some(e => e.item.token === i.token))
    const tone = tones.includes('red') ? 'red' : review?.issues.some(i => i.level === 'warning') ? 'amber' :
      !review || needsReceipt || !docs?.length || review.status === 'running' || review.issues.length || tones.includes('grey') ? 'grey' : 'green'
    rows.push({ key: 'review', label: '发票与签收明细', tone,
      summary: props.financeError ? '请刷新' : !review ? '读取中' : review.status === 'running' ? '识别中' :
        tone === 'red' ? '金额预警' : tone === 'amber' ? '有差异' : tone === 'green' ? '未见异常' : '核对原件' })
    const block = r?.items.some(i => i.level === 'block' && !r.history.some(e => e.item.token === i.token))
    rows.push({ key: 'clearance', label: '逐份核对与处置',
      tone: block ? 'red' : r?.outstanding ? 'amber' : !r || r.waiting ? 'grey' : 'green',
      summary: props.checkError ? '请刷新' : !r ? '读取中' : r.outstanding ? '待核对 ' + r.outstanding + ' 项' : r.waiting ? '识别中' : '无待办' })
  }
  const order = ['red','amber','grey','green']
  return rows.sort((a,b) => order.indexOf(a.tone) - order.indexOf(b.tone))
    .map(r => ({ ...r, expanded: choices.value[r.key] ?? (!props.reviewing || r.tone !== 'green') }))
})
watch(groups, (now,prev) => {
  for (const group of now) if (group.tone === 'red' && prev.find(p => p.key === group.key)?.tone !== 'red')
    delete choices.value[group.key]
})
function saveContract(id: number, body: object) { emit('submit','contracts/' + id + '/review',body) }
</script>

<template>
  <view v-if="groups.length">
    <view v-if="reviewing" class="card audit-head">
      <view class="between"><text class="heading">财务核查</text><button class="link" :disabled="disabled || editing" @tap="emit('reload')">刷新核查</button></view>
      <view class="hint">优先处理异常，灰色项请核对原件。点击下方标题展开或收起。</view>
    </view>
    <view v-for="group in groups" :id="'claim-' + group.key" :key="group.key" class="card audit-group" :class="[group.tone, { 'contract-report': group.key === 'contracts' }]">
      <button class="between group" :disabled="disabled || editing" @tap="choices[group.key] = !group.expanded">
        <text class="heading">{{ group.label }}</text>
        <text class="light" :class="group.tone">{{ group.summary }} {{ group.expanded ? '−' : '+' }}</text>
      </button>
      <view v-show="group.expanded" class="body">
        <template v-if="group.key === 'contracts'">
          <ContractResults v-if="contracts" :report="contracts" :claim-id="claim.id" :disabled="disabled || editing"
            :revision="other && group.expanded ? claim.revision : undefined"
            @submit="saveContract" @retry="emit('submit','contracts',{})" />
          <view v-else-if="contractError" class="error">{{ contractError }}</view>
          <view v-else class="hint">正在读取合同…</view>
          <button v-if="!reviewing" class="link" :disabled="disabled" @tap="emit('reload')">刷新合同结果</button>
        </template>
        <template v-else-if="group.key === 'review'">
          <AiAdvice v-if="group.expanded && reviewing && !editing && !disabled && finance && !financeError && finance.status !== 'running' && finance.status !== 'not_run'"
            :input="{ scene: 'voucher', claimId: claim.id, revision: claim.revision }"
            :stamp="finance.editVersion + '/' + finance.sourceToken" />
          <VoucherChecks v-if="finance" :key="finance.editVersion" :claim="claim" :report="finance" :disabled="disabled"
            @correct="emit('submit','review/corrections',$event)" @retry="emit('submit','review',{})" @editing="emit('editing',$event)" />
          <view v-else-if="financeError" class="error">{{ financeError }} 仍可按附件原件核对。</view>
          <view v-else class="hint">正在读取票据…</view>
        </template>
        <template v-else>
          <AiAdvice v-if="group.expanded && reviewing && !editing && !disabled && report && !checkError"
            :input="{ scene: 'supplement', claimId: claim.id, revision: claim.revision }"
            :stamp="finance?.editVersion + '/' + finance?.sourceToken + '/' + report.outstanding" />
          <FinanceChecks v-if="report" :report="report" :state="claim.state" :disabled="disabled || editing" @submit="emit('submit','clearance',$event)" />
          <view v-else-if="checkError" class="error">{{ checkError }}</view>
          <view v-else class="hint">正在读取核对进度…</view>
        </template>
      </view>
    </view>
  </view>
</template>

<style scoped>
@import './finance-audit.css';
.audit-head, .audit-group { margin: 22rpx 0; }
.audit-head .hint, .body { margin-top: 14rpx; }
.group { width: 100%; min-height: 64rpx; }
.audit-group { border-left: 7rpx solid #91a0ad; }
.audit-group.red { border-left-color: #ca3644; }
.audit-group.amber { border-left-color: #d98b1b; }
.audit-group.green { border-left-color: #15826a; }
</style>
