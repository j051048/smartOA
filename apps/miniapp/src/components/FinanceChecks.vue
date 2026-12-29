<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { checkChoices, checkLabels, checkRows, type Action, type Check, type Clearance } from '@/finance-audit'
import { formatCents } from '@/domain'
import { localTime, type Claim } from '@/office'

const props = defineProps<{ report: Clearance; state: Claim['state']; disabled: boolean }>()
const emit = defineEmits<{ submit: [body: { key: string; token: string; decision: Action; note: string }] }>()
const rows = computed(() => checkRows(props.report, props.state))
const drafts = ref<Record<string, { decision: Action | ''; note: string }>>({})
const retired = ref('')
const history = ref(false)
const expanded = ref(false)
const levels = { receipt: '逐份核对', block: '退回或排除', explain: '待说明', info: '提示' }
watch(rows, items => {
  const next: typeof drafts.value = {}
  for (const { item, actions } of items) {
    if (actions.length) next[item.token] = drafts.value[item.token] || { decision: '', note: '' }
  }
  if (Object.entries(drafts.value).some(([k,d]) => !items.some(r => r.item.token === k) && (d.decision || d.note)))
    retired.value = '识别依据已变化，旧意见未提交，请按最新结果重新填写。'
  drafts.value = next
}, { immediate: true })

function save(item: Check) {
  const draft = drafts.value[item.token]
  if (props.disabled || !draft?.decision || !draft.note.trim() ||
      !checkChoices(props.report, item, props.state).includes(draft.decision)) return
  emit('submit', { key: item.key, token: item.token, decision: draft.decision, note: draft.note.trim() })
}
</script>

<template>
  <view>
    <view class="hint">按提交时的{{ report.thresholdBasis === 'unit_price' ? '单价' : '行合计' }}核验，达到 ¥{{ formatCents(report.thresholdCents) }} 预警。{{ report.formal ? '每份签收单均需核对。' : '本单核对记录选填。' }}</view>
    <view v-if="report.waiting" class="notice warning">部分材料仍在识别，可按原件核对。识别完成后请复查变化项。</view>
    <view v-if="report.late" class="notice warning">二审后识别结果已更新，请核对新增风险并登记跟进措施。</view>
    <view v-if="retired" class="notice warning">{{ retired }}</view>
    <view v-if="!rows.length" class="hint audit-part">当前没有补充核对事项。</view>
    <button v-if="report.outstanding === 0 && rows.length" class="link toggle" @tap="expanded = !expanded">
      {{ expanded ? '收起核对清单' : '展开核对清单' }}
    </button>
    <template v-if="expanded || report.outstanding > 0">
      <view v-for="row in rows" :key="row.item.token" class="audit-part">
        <view class="between">
          <text class="name wrap">{{ row.item.title }}</text>
          <text class="light" :class="row.tone">{{ row.entry ? '已记录' : levels[row.item.level] }}</text>
        </view>
        <view v-for="(msg,i) in row.item.messages" :key="i" class="wrap hint">{{ msg }}</view>
        <view v-if="row.entry" class="notice wrap">
          <view>{{ row.entry.actor }} · {{ checkLabels[row.entry.decision] }} · {{ localTime(row.entry.createdAt) }}</view>
          {{ row.entry.note }}
        </view>
        <template v-else-if="row.actions.length && drafts[row.item.token]">
          <view class="audit-options">
            <button v-for="value in row.actions" :id="'check-' + row.item.key + '-' + value" :key="value" :disabled="disabled"
              :class="{ chosen: drafts[row.item.token].decision === value }" @tap="drafts[row.item.token].decision = value">
              {{ value !== 'dismissed' ? checkLabels[value] : row.item.key.startsWith('edition-') ? '原件版本正确' : '已核实并非合同' }}
            </button>
          </view>
          <label class="field audit-input">核对依据与处理意见
            <textarea :id="'check-note-' + row.item.key" v-model="drafts[row.item.token].note" :disabled="disabled" :maxlength="500" placeholder="请说明核对结果或跟进措施" />
          </label>
          <button :id="'check-submit-' + row.item.key" class="audit-submit"
            :disabled="disabled || !drafts[row.item.token].decision || !drafts[row.item.token].note.trim()" @tap="save(row.item)">
            {{ row.item.key === 'followup' ? '完成跟进' : '保存本项意见' }}
          </button>
        </template>
        <view v-else-if="report.canReview && row.item.key === 'followup'" class="hint">请先核对其余事项，再登记跟进措施。</view>
      </view>
    </template>
    <button v-if="report.history.length" class="link toggle" @tap="history = !history">
      {{ history ? '收起记录' : '历次核对记录' }}（{{ report.history.length }}）
    </button>
    <template v-if="history">
      <view v-for="entry in report.history" :key="entry.item.token" class="audit-part">
        <view class="name wrap">{{ entry.item.title }} · {{ checkLabels[entry.decision] }}</view>
        <view class="hint">{{ entry.actor }} · {{ localTime(entry.createdAt) }}{{ entry.late ? ' · 二审后跟进' : '' }}</view>
        <view class="hint">{{ entry.thresholdBasis === 'line_amount' ? '行合计' : '单价' }} ≥ ¥{{ formatCents(entry.thresholdCents) }}</view>
        <view class="wrap">{{ entry.note }}</view>
        <view v-for="(line,i) in entry.item.messages" :key="i" class="wrap hint">{{ line }}</view>
      </view>
    </template>
  </view>
</template>

<style scoped>
@import './finance-audit.css';
.name { font-weight: 650; margin-right: 14rpx; }
.hint { margin-top: 12rpx; }
.toggle { padding: 22rpx 0 4rpx; }
</style>
