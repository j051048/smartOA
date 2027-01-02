<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { ArrowLeft, ArrowRight, Banknote, Download, RefreshCw, Search } from '@lucide/vue'
import { ElButton, ElMessage } from 'element-plus'
import { useBudgetRead } from './budget-read'
import { mayReview, type User } from './office'
import { downloadPayments, errorText } from './api'
import { formatAmount } from './reimbursement'
import {
  actionLabel, approvalLabel, batchMatches, batchStates, cashierIssue, cashierTask, checkStates, exception, selectionError, sumCents, timestamp, itemStates,
  type PayBoard, type PayClaim, type PayOperation,
} from './payments'
import { caseCounts, caseLabels, paymentCases, type PaymentCase } from './payment-exceptions'
import PaymentDrawer from './PaymentDrawer.vue'

const props = defineProps<{ user: User; focusId?: number }>()
const emit = defineEmits<{ claim: [number]; opened: [] }>()
const finance = mayReview(props.user)
const { read, data, busy, failure } = useBudgetRead<PayBoard>()
const tabs = { waiting: '待付款 · 待组批', batches: '付款批次', vouchers: '会计凭证', check: '四方对账', issues: '异常处理中心' }
type Tab = keyof typeof tabs
const tab = ref<Tab>(finance ? 'waiting' : 'batches')
const query = ref('')
const filter = ref('')
const page = ref(1)
const pageSize = 15
const selected = ref<PayClaim[]>([])
const open = ref<number>() // 0 为新批次
const target = ref<{ itemId: number; operation?: PayOperation }>()
const exporting = ref(false)
const current = computed(() => data.value?.batches.find(b => b.id === open.value))
const waiting = computed(() => data.value?.claims.filter(row => row.status === 'waiting') ?? [])
const cashierWarning = computed(() => finance && data.value && tab.value === 'waiting' && waiting.value.length
  ? cashierIssue(data.value, selected.value, props.user.id) : '')
const todo = computed(() => data.value?.batches.filter(actionLabel).length ?? 0)
const cashierItems = computed(() => data.value?.batches.flatMap(b => b.items.filter(cashierTask)) ?? [])
const exceptions = computed(() => data.value?.claims.filter(exception).length ?? 0)
const cases = computed(() => finance && data.value ? paymentCases(data.value, props.user.id) : [])
const matchingCases = computed(() => cases.value.filter(({ row, owner, attempt }) =>
  matches(row.title, row.claimNo, row.archiveNo, row.unitName, row.submitterName, row.projectCode, owner, attempt?.batch.batchNo)))
const groups = computed(() => caseCounts(matchingCases.value))
const filteredCases = computed(() => matchingCases.value.filter(c => !filter.value || c.reasons.some(k => k === filter.value)))
const voucherLines = computed(() => {
  const details = new Map(data.value?.batches.flatMap(batch => batch.items.map(item => [item.id, { item, batch }] as const)))
  return data.value?.vouchers.map(v => ({ ...v, ...details.get(v.itemId) })) ?? []
})
const filters = computed(() => {
  if (tab.value === 'batches') return { mine: '待我办理', ...(finance ? { cashier: '我的出纳待办' } : {}),
    automatic: '自动派单', ...batchStates, failed: '含失败', reversing: '含冲正待审', reversed: '含冲正' }
  if (tab.value === 'vouchers') return { positive: '正常凭证', negative: '红字凭证' }
  return tab.value === 'check' ? { exception: '需核查', ...checkStates } : {}
})
function matches(...values: (string | undefined)[]) {
  const term = query.value.trim().toLowerCase()
  return !term || values.some(value => value?.toLowerCase().includes(term))
}
const claims = computed(() => (tab.value === 'waiting' ? waiting.value : data.value?.claims ?? [])
  .filter(row => (!filter.value || filter.value === row.status || (filter.value === 'exception' && exception(row)))
    && matches(row.title, row.submitterName, row.unitName, row.projectCode, row.archiveNo, row.claimNo)))
const batches = computed(() => data.value?.batches.filter(batch =>
  batchMatches(batch, filter.value) &&
  (matches(batch.batchNo, batch.creatorName, batch.cashierName, batch.unitName, batch.approverName, batch.decisionName)
   || batch.items.some(i => matches(i.claimNo, i.title, i.archiveNo, i.submitterName, i.bankRef, i.reverseRef)))) ?? [])
const vouchers = computed(() => voucherLines.value.filter(v =>
  (!filter.value || v.direction === (filter.value === 'negative' ? -1 : 1)) &&
  matches(v.voucherNo, v.originalNo, v.debitCode, v.creditCode, v.summary, v.actorName, v.item?.claimNo, v.item?.bankRef, v.batch?.batchNo)))
const count = computed(() => tab.value === 'issues' ? filteredCases.value.length :
  tab.value === 'batches' ? batches.value.length : tab.value === 'vouchers' ? vouchers.value.length : claims.value.length)
const placeholders = {
  waiting: '报账单号、归档号、部门、申请人或项目', check: '报账单号、归档号、部门、申请人或项目',
  batches: '批次号、报账单号、审批人或银行流水号', vouchers: '凭证号、科目、摘要或报账单号',
  issues: '报账单号、归档号、项目、人员或批次号',
}
const empty = {
  waiting: '暂无需手动组批的归档单。已派单请查看「付款批次」，暂停付款请查看「四方对账」。', batches: '暂无付款批次。',
  vouchers: '核对银行回单并入账后，可在这里查看凭证。', check: '暂无可核对的归档单。',
  issues: '当前没有需要核查或跟进的归档单。',
}
function slice<T>(rows: T[]) {
  return rows.slice((page.value - 1) * pageSize, page.value * pageSize)
}
watch([query, filter], () => { page.value = 1 })
function show(key: Tab, text = '') {
  tab.value = key
  query.value = text
  filter.value = ''
  page.value = 1
  selected.value = []
}
function inspect(entry: PaymentCase, viewOnly = false) {
  const operation = viewOnly ? undefined : entry.action
  if (operation === 'waiting') return show('waiting', entry.row.claimNo)
  if (!entry.attempt) return
  target.value = { itemId: entry.attempt.item.id, operation }
  open.value = entry.attempt.batch.id
}
function closeDrawer() {
  target.value = undefined
  open.value = undefined
}
const shortcuts = { waiting: '核对待组批', register: '核实付款', receipt: '上传回单', post: '生成凭证', review: '复核冲正' }
function disabled(row: PayClaim) {
  return selected.value.includes(row) ? '' : selectionError(row, props.user.id, selected.value)
}
function toggle(row: PayClaim) {
  if (disabled(row)) return
  if (selected.value.includes(row)) selected.value = selected.value.filter(v => v.id !== row.id)
  else selected.value.push(row)
}
async function refresh() {
  closeDrawer()
  selected.value = []
  await read('payments')
  if (props.focusId !== undefined && data.value && !busy.value) {
    const batch = data.value.batches.find(b => b.id === props.focusId)
    show('batches', batch?.batchNo)
    if (batch) open.value = batch.id
    else ElMessage.warning('未找到该付款批次，请刷新待办。')
    emit('opened')
  }
  page.value = Math.max(1, Math.min(page.value, Math.ceil(count.value / pageSize)))
}
watch(() => props.focusId, id => {
  if (id !== undefined && open.value === undefined) void refresh()
})
async function reload(batchId?: number) {
  const created = open.value === 0
  if (created && batchId) show('batches')
  await refresh()
  if (batchId && data.value?.batches.some(b => b.id === batchId)) open.value = batchId
}
async function download() {
  exporting.value = true
  try { await downloadPayments() }
  catch (err) { ElMessage.error(errorText(err)) }
  finally { exporting.value = false }
}
defineExpose({ canLeave: () => open.value === undefined })
onMounted(refresh)
</script>

<template>
  <section class="panel data-panel pay-book">
    <div class="panel-title">
      <h2><Banknote />{{ finance ? '付款台账' : '付款审批' }}</h2>
      <button class="text-link" id="pay-refresh" :disabled="busy" @click="refresh"><RefreshCw :size="15" :class="{ spin: busy }" />刷新</button>
      <ElButton v-if="finance && data" id="pay-export" :loading="exporting" :disabled="!data.claims.length" @click="download">
        <Download :size="15" />导出全部台账
      </ElButton>
    </div>
    <p v-if="failure" class="result-placeholder error" role="alert">{{ failure }}</p>
    <p v-else-if="busy" class="result-placeholder">正在核对付款记录…</p>
    <template v-else-if="data">
      <div v-if="finance" class="steps">
        <button v-for="(label, key) in tabs" :id="'pay-' + key" :key="key" :aria-pressed="tab === key" @click="show(key)">
          <span>{{ label }}</span>
          <strong v-if="key === 'waiting'">¥ {{ formatAmount(sumCents(waiting)) }}</strong>
          <strong v-if="key === 'batches'">{{ todo }} <small>批待我办</small></strong>
          <strong v-if="key === 'vouchers'">{{ data.vouchers.length }} <small>张凭证</small></strong>
          <strong v-if="key === 'check'" :class="{ error: exceptions }"><small>全校</small> {{ exceptions }} <small>笔需核查</small></strong>
          <strong v-if="key === 'issues'">{{ cases.length }} <small>笔需跟进</small></strong>
        </button>
      </div>
      <button v-else id="pay-batches" class="leader" @click="show('batches'); filter='mine'">我的付款审批 · {{ todo }} 批待办理</button>
      <button v-if="finance && cashierItems.length" id="pay-cashier-todo" :aria-pressed="tab === 'batches' && filter === 'cashier'"
        @click="show('batches'); filter='cashier'">
        <strong>我的出纳待办</strong>
        <span>待登记 {{ cashierItems.filter(i => i.canPay).length }} 笔</span>
        <span>待上传回单 {{ cashierItems.filter(i => i.canUpload).length }} 笔</span>
        <ArrowRight :size="16" />
      </button>
      <div class="filters">
        <label class="search-box"><Search :size="16" /><input id="pay-search" v-model="query" type="search" aria-label="搜索付款记录"
          maxlength="100" :placeholder="placeholders[tab]" /></label>
        <select v-if="tab !== 'waiting' && tab !== 'issues'" v-model="filter" id="pay-filter" aria-label="筛选状态">
          <option value="">全部状态</option>
          <option v-for="(label, key) in filters" :key="key" :value="key">{{ label }}</option>
        </select>
        <button v-if="query || filter" class="action-link" @click="query=''; filter=''">清除筛选</button>
        <span v-if="tab === 'issues'" aria-live="polite">当前 {{ count }} 笔 · 同一单可涉及多项，合计只计一次</span>
        <template v-if="tab === 'waiting'">
          <span v-if="!selected.length && waiting.length">手动组批须经校领导审批</span>
          <span v-if="selected.length" aria-live="polite">{{ selected[0].unitName }} · {{ selected.length }} 笔 · ¥ {{ formatAmount(sumCents(selected)) }}</span>
          <button v-if="selected.length" class="action-link" @click="selected=[]">取消勾选</button>
          <ElButton type="primary" id="pay-create" :disabled="!selected.length || !!cashierWarning"
            :aria-describedby="cashierWarning ? 'pay-cashier-issue' : undefined" @click="open=0">发起批量付款</ElButton>
        </template>
      </div>
      <div v-if="tab === 'issues'" class="case-groups" role="group" aria-label="按跟进事项筛选">
        <button id="pay-issue-all" :aria-pressed="!filter" @click="filter=''">全部 <b>{{ matchingCases.length }}</b></button>
        <button v-for="g in groups.filter(g => g.count || filter === g.key)" :key="g.key" :id="'pay-issue-' + g.key"
          :aria-pressed="filter === g.key" @click="filter=g.key">{{ g.label }} <b>{{ g.count }}</b></button>
      </div>
      <p v-if="cashierWarning" id="pay-cashier-issue" class="warn" role="status">{{ cashierWarning }}</p>
      <p v-if="!count" class="result-placeholder">{{ query || filter ? '没有匹配的记录。' : empty[tab] }}</p>
      <div v-else class="grid-scroll">
        <table v-if="tab === 'waiting'" class="office-table budget-rows">
          <thead><tr><th>勾选报账单</th><th>申请人 / 部门</th><th>归档时间 / 项目</th><th class="money">应付（元）</th><th>操作</th></tr></thead>
          <tbody><tr v-for="row in slice(claims)" :key="row.id" :class="{ chosen: selected.includes(row) }">
            <td><label class="pick">
              <input :id="'pay-select-' + row.id" type="checkbox" :disabled="!!disabled(row)" :checked="selected.includes(row)" @change="toggle(row)" />
              <span><strong>{{ row.title }}</strong><small>{{ row.claimNo }} · {{ row.archiveNo }}</small>
                <small v-if="row.dispatchReason" class="dispatch warn">{{ row.dispatchReason }}</small>
                <small v-if="disabled(row)" class="warn">{{ disabled(row) }}</small></span>
            </label></td>
            <td data-label="申请人">{{ row.submitterName }}<small>{{ row.unitName }}</small></td>
            <td data-label="归档时间">{{ timestamp(row.archivedAt) }}<small>{{ row.projectCode }}</small></td>
            <td data-label="应付（元）" class="money">{{ formatAmount(row.amountCents) }}</td>
            <td><button class="action-link" @click="$emit('claim', row.id)">核对原单</button></td>
          </tr></tbody>
        </table>
        <table v-else-if="tab === 'batches'" class="office-table budget-rows">
          <thead><tr><th>批次 / 部门</th><th>来源 / 出纳</th><th>付款二次审批</th><th class="money">批次总额（元）</th><th>明细进度</th><th>操作</th></tr></thead>
          <tbody><tr v-for="b in slice(batches)" :key="b.id">
            <td><strong>{{ b.batchNo }}</strong><small>{{ b.unitName }} · {{ timestamp(b.createdAt) }}</small></td>
            <td data-label="来源 / 出纳">{{ b.automatic ? '归档自动派单' : b.creatorName + ' 发起' }}<small>出纳 {{ b.cashierName }}</small></td>
            <td data-label="付款二次审批"><span class="tag" :class="{ in_review:b.canApprove, rejected:b.state==='rejected' }">{{ approvalLabel(b) }}</span>
              <small>{{ b.automatic ? '沿用报账签署' : b.decisionName || b.approverName }}</small></td>
            <td class="money" data-label="批次总额（元）">{{ formatAmount(b.totalCents) }}<small>共 {{ b.items.length }} 笔</small></td>
            <td data-label="明细进度"><span class="states"><span v-for="state in new Set(b.items.map(i=>i.state))" :key="state"
              :class="{ error: state==='failed' }">{{ itemStates[state] }} {{ b.items.filter(i=>i.state===state).length }}</span></span></td>
            <td><button :id="'pay-open-' + b.id" class="action-link" @click="open=b.id">{{ actionLabel(b) || '查看明细' }}</button></td>
          </tr></tbody>
        </table>
        <table v-else-if="tab === 'vouchers'" class="office-table budget-rows">
          <thead><tr><th>凭证 / 摘要</th><th>记账日 / 会计</th><th>借方 / 贷方</th><th class="money">发生额（元）</th><th>关联单据</th></tr></thead>
          <tbody><tr v-for="v in slice(vouchers)" :key="v.id">
            <td><strong>{{ v.voucherNo }}</strong><small>{{ v.summary }}</small>
              <small v-if="v.originalNo" class="error">冲销 {{ v.originalNo }}</small></td>
            <td data-label="记账日">{{ v.entryDate }}<small>{{ v.actorName }}</small></td>
            <td class="wrap"><span>借　{{ v.debitCode }}</span><small>贷　{{ v.creditCode }}</small></td>
            <td data-label="发生额（元）" class="money" :class="{ error: v.direction < 0 }">{{ formatAmount(v.direction * v.amountCents) }}</td>
            <td v-if="v.batch"><button class="action-link" @click="open=v.batch.id">{{ v.item?.claimNo }}</button></td>
          </tr></tbody>
        </table>
        <table v-else-if="tab === 'issues'" class="office-table budget-rows case-rows" id="pay-issues-table">
          <thead><tr><th>报账单 / 申请人</th><th class="money">报账金额（元）</th><th>跟进事项</th><th>下一办理人 / 处理建议</th><th>操作</th></tr></thead>
          <tbody><tr v-for="entry in slice(filteredCases)" :key="entry.row.id" :id="'pay-issue-row-' + entry.row.id">
            <td><strong>{{ entry.row.title }}</strong>
              <small>{{ entry.row.claimNo }} · {{ entry.row.archiveNo }}</small>
              <small>{{ entry.row.unitName }} · {{ entry.row.submitterName }}</small>
            </td>
            <td class="money" data-label="报账金额（元）">{{ formatAmount(entry.row.amountCents) }}</td>
            <td data-label="跟进事项"><div class="states">
              <span v-for="key in entry.reasons" :key="key" class="tag"
                :class="['bank','receipt','post','reversing'].includes(key) ? 'in_review' : 'rejected'">{{ caseLabels[key] }}</span>
            </div></td>
            <td class="wrap case-next" data-label="下一办理人"><b>{{ entry.owner }}</b><small>{{ entry.next }}</small></td>
            <td><div class="case-links">
              <button v-if="entry.action" class="action-link" :id="'pay-handle-' + entry.row.id" @click="inspect(entry)">{{ shortcuts[entry.action] }}</button>
              <button v-if="entry.attempt && (!entry.action || entry.action === 'waiting')" class="action-link"
                @click="inspect(entry, true)">查看批次</button>
              <button class="action-link" @click="show('check', entry.row.claimNo)">四方对账</button>
              <button class="action-link" @click="$emit('claim', entry.row.id)">核对原单</button>
            </div></td>
          </tr></tbody>
        </table>
        <table v-else class="office-table budget-rows" id="pay-reconciliation">
          <thead><tr><th>报账单 / 项目</th><th class="money">预算扣减</th><th class="money">报账金额</th><th class="money">净付款</th><th class="money">净入账</th><th>核对结果</th><th>追溯</th></tr></thead>
          <tbody><tr v-for="row in slice(claims)" :key="row.id" :id="'pay-row-'+row.id">
            <td><strong>{{ row.title }}</strong><small>{{ row.claimNo }} · {{ row.submitterName }}</small><small>{{ row.unitName }} · {{ row.projectCode }}</small></td>
            <td class="money" data-label="预算扣减">{{ formatAmount(row.budgetCents) }}</td>
            <td class="money" data-label="报账金额">{{ formatAmount(row.amountCents) }}</td>
            <td class="money" data-label="净付款">{{ formatAmount(row.paidCents) }}</td>
            <td class="money" data-label="净入账">{{ formatAmount(row.voucherCents) }}</td>
            <td class="wrap"><span class="tag" :class="{ rejected: exception(row), in_review: !exception(row) && row.status!=='posted' }">{{ checkStates[row.status] }}</span>
              <small v-if="row.status === 'waiting' && row.dispatchReason" class="warn">{{ row.dispatchReason }}</small>
              <small v-if="row.issue" class="error">{{ row.issue }}</small></td>
            <td><button class="action-link" @click="$emit('claim', row.id)">原单</button>　<button class="action-link" @click="show('batches',row.claimNo)">流水</button></td>
          </tr></tbody>
        </table>
      </div>
      <div class="table-footer">
        <span>共 {{ count }} 条 · {{ tab === 'waiting' ? '每批可选择同一部门的 1 至 50 笔归档单。' :
          tab === 'check' ? '单位为元。净额已扣除冲正，冲正后原报账保留预算支出。' :
          tab === 'issues' ? '含异常和后续待办。银行结果不明时请先核实，切勿重复支付。' : '时间均为北京时间。' }}</span>
        <div v-if="count > pageSize" class="row-actions">
          <button class="icon-link" aria-label="上一页" :disabled="page === 1" @click="page--"><ArrowLeft /></button>
          {{ page }} / {{ Math.ceil(count/pageSize) }}
          <button class="icon-link" aria-label="下一页" :disabled="page * pageSize >= count" @click="page++"><ArrowRight /></button>
        </div>
      </div>
      <PaymentDrawer v-if="open !== undefined" :board="data" :batch="current" :selected="selected" :user="user"
        :focus-item="target" @close="closeDrawer" @reload="reload" />
    </template>
  </section>
</template>

<style scoped>
.pay-book { font-variant-numeric:tabular-nums; }
#pay-cashier-issue { margin:0; padding:12px 20px; background:#fff7e8; color:#854300; line-height:1.6; }
#pay-refresh { margin-left:auto; }
#pay-export svg { margin-right:6px; }
.steps { display:grid; grid-template-columns:repeat(5,minmax(0,1fr)); border-bottom:1px solid var(--line); }
.steps button,.leader { padding:18px 24px; text-align:left; font-weight:600; color:var(--muted); overflow-wrap:anywhere; }
.steps button:hover { background:#f6faf9; }
.steps button[aria-pressed=true] { color:var(--teal); background:#eff9f7; box-shadow:inset 0 -3px var(--teal); }
.steps strong { display:block; font-size:21px; margin-top:8px; }
.steps small { font-size:13px; font-weight:400; }
#pay-cashier-todo { display:flex; width:100%; flex-wrap:wrap; align-items:center; gap:8px 18px; padding:14px 22px; border-bottom:1px solid var(--line); color:var(--teal); font-size:14px; }
#pay-cashier-todo:hover,#pay-cashier-todo[aria-pressed=true] { background:#eff9f7; }
#pay-cashier-todo svg { margin-left:auto; }
.dispatch { white-space:normal; max-width:25em; }
.pick { display:flex; gap:12px; align-items:center; cursor:pointer; }
.pick input { accent-color:var(--teal); width:17px; height:17px; flex-shrink:0; margin:0; }
.pick input:disabled { cursor:not-allowed; }
.chosen { background:#eff9f7; }
.states { display:flex; gap:6px; flex-wrap:wrap; max-width:15em; }
.case-groups { display:flex; gap:8px; flex-wrap:wrap; padding:0 24px 18px; }
.case-groups button { border:1px solid var(--line); border-radius:8px; padding:7px 10px; font-size:13px; }
.case-groups b { margin-left:4px; }
.case-groups button:hover,.case-groups button[aria-pressed=true] { background:#eff9f7; color:var(--teal); border-color:var(--teal); }
.case-links { display:flex; gap:0 12px; flex-wrap:wrap; }
.case-next { min-width:13em; }
.case-next small { line-height:1.6; }
.case-rows .states { min-width:8em; }
.wrap,.office-table .action-link { white-space:normal; max-width:19em; overflow-wrap:anywhere; }
.table-footer { flex-wrap:wrap; }
@media (max-width:1130px) {
  .steps button { padding:15px 10px; }
  .steps strong { font-size:17px; }
}
@media (max-width:767px) {
  .steps { grid-template-columns:repeat(2,minmax(0,1fr)); }
  .steps button:last-child { grid-column:1/-1; display:flex; align-items:baseline; justify-content:space-between; }
  .steps button:last-child strong { margin-top:0; }
  .case-groups { padding:0 13px 13px; }
  .case-rows .case-next,.case-rows td:last-child { grid-column:1/-1; min-width:0; max-width:none; }
  .steps button,.leader,#pay-cashier-todo { padding:13px; }
  .steps strong { font-size:17px; margin-top:3px; }
  .office-table .action-link { padding:5px 0; }
}
</style>
