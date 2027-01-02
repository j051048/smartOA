<script setup lang="ts">
import { computed, nextTick, onMounted, onScopeDispose, ref } from 'vue'
import { ElButton, ElDrawer, ElMessage } from 'element-plus'
import { ArrowLeft, FileDown } from '@lucide/vue'
import { ApiError, downloadBankReceipt, errorText, request } from './api'
import type { User } from './office'
import { formatAmount, toCents } from './reimbursement'
import { beijingToday } from './schedule'
import {
  approvalLabel, cashierChoices, itemStates, operationBody, paymentActions, paymentForm, preferredCashier, skipsApproval, sumCents, timestamp,
  type PayBatch, type PayBoard, type PayClaim, type PayItem, type PayOperation,
} from './payments'

const props = defineProps<{
  board: PayBoard; selected: PayClaim[]; batch?: PayBatch; user: User
  focusItem?: { itemId: number; operation?: PayOperation }
}>()
const emit = defineEmits<{ close: []; reload: [batchId?: number] }>()
const note = ref('')
const requestId = props.batch ? '' : crypto.randomUUID()
const cashiers = computed(() => cashierChoices(props.board, props.selected, props.user.id))
const cashierId = ref<number | ''>(preferredCashier(cashiers.value, props.board.defaultCashierId))
const history = computed(() => props.board.events.filter(e => e.batchId === props.batch?.id))
const inspectOnly = computed(() => !!props.focusItem && !props.focusItem.operation)
const itemById = computed(() => new Map(props.batch?.items.map(i => [i.id, i])))
const detailItems = computed(() => {
  const items = props.batch?.items ?? []
  const first = props.focusItem && itemById.value.get(props.focusItem.itemId)
  return first ? [first, ...items.filter(item => item.id !== first.id)] : items
})
const vouchers = computed(() => props.board.vouchers.filter(v => itemById.value.has(v.itemId)))
const saving = ref(false)
const issue = ref('')
const stale = ref(false)
const focus = ref<HTMLElement>()
const operation = ref<{ key: PayOperation; name: string; item: PayItem }>()
const f = ref(paymentForm())
const today = beijingToday()
const target = computed(() => operation.value?.item)
const mode = computed(() => operation.value?.key)
const unconfirmed = computed(() => mode.value === 'register' && f.value.success === null)
const needsAmount = computed(() => (mode.value === 'register' && f.value.success === true) || (mode.value === 'review' && f.value.approve))
const wrongAmount = computed(() => needsAmount.value && toCents(f.value.bankAmount) !== target.value?.amountCents)
const earliest = computed(() => {
  const item = target.value
  if (item && mode.value === 'register') {
    const archive = props.board.claims.find(c => c.id === item.revisionId)
    return archive && beijingToday(Date.parse(archive.archivedAt))
  }
  return vouchers.value.find(v => v.itemId === item?.id && v.direction === 1)?.entryDate || item?.paidOn
})
const back = () => {
  operation.value = undefined
  issue.value = ''
  f.value = paymentForm()
}
function act(item: PayItem, action: { key: PayOperation; name: string }) {
  back()
  operation.value = { item, ...action }
  if (action.key === 'post') f.value.summary = item.title.slice(0, 200)
  void nextTick(() => focus.value?.scrollIntoView({ block: 'start' }))
}
onMounted(() => {
  const target = props.focusItem
  if (!target?.operation) return
  const item = itemById.value.get(target.itemId)
  if (!item) return
  const action = paymentActions(item).find(a => a.key === target.operation)
  if (action) act(item, action)
})
function choose(event: Event) {
  const input = event.target as HTMLInputElement
  f.value.file = input.files?.[0]
}
let active = true
onScopeDispose(() => { active = false })
async function download(item: PayItem) {
  if (!item.canDownload || saving.value) return
  saving.value = true
  try { await downloadBankReceipt(item.id, item.receiptName) }
  catch (err) { if (active) ElMessage.error(errorText(err)) }
  finally { saving.value = false }
}
async function submit(path: string, body: object, message: string) {
  if (saving.value || stale.value || inspectOnly.value) return
  saving.value = true
  issue.value = ''
  try {
    const result = await request<{ id: number }>('payments/' + path, body)
    if (active) {
      ElMessage.success(message)
      emit('reload', props.batch?.id ?? result.id)
    }
  } catch (err) {
    if (!active) return
    stale.value = !(err instanceof ApiError) || err.disconnected || err.status === 409 || err.status === 403
    issue.value = errorText(err) + (stale.value ? ' 请刷新核对记录后再操作。' : '')
    ElMessage.error(issue.value)
  } finally { saving.value = false }
}
function create() {
  if (props.batch || !props.selected.length || !cashiers.value.some(c => c.id === cashierId.value)) return
  void submit('batches', { requestId, revisionIds: props.selected.map(c => c.id), cashierId: cashierId.value, note: note.value.trim() }, '已提交付款审批')
}
function decide(approve: boolean) {
  const b = props.batch
  if (!b?.canApprove || skipsApproval(b) || !f.value.opinion.trim()) return
  void submit('batches/' + b.id + '/decision', { version: b.version, approve, opinion: f.value.opinion.trim() },
    approve ? '已批准，等待出纳登记' : '已退回，可重新组批')
}
function save() {
  const action = operation.value
  if (!action || !props.batch || wrongAmount.value || unconfirmed.value) return
  const body = operationBody(action.key, action.item, f.value)
  if (!body) { issue.value = action.key === 'receipt' ? '请上传不超过 5 MB 的 PDF、PNG 或 JPEG 回单。' : '请核对本次办理内容和权限。'; return }
  const messages = { register: f.value.success ? '已登记，请上传银行回单' : '已记录未付款原因，退回财务核对',
    receipt: '已关联银行回单', post: '已生成凭证并入账', reverse: '已提交冲正申请',
    review: f.value.approve ? '已冲正，原报账单恢复待付款' : '已驳回冲正申请' }
  void submit('items/' + action.item.id + '/' + action.key, body, messages[action.key])
}
</script>

<template>
  <ElDrawer :model-value="true" :title="operation?.name || batch?.batchNo || '发起批量付款'" size="min(640px, 100%)"
    :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving" @close="emit('close')">
    <div class="pay-detail" ref="focus">
      <div class="claim-summary">
        <template v-if="target">
          {{ target.claimNo }} · {{ target.archiveNo }}
          <h2>{{ target.title }}</h2>
          <p>{{ target.submitterName }} · {{ batch?.unitName }} · {{ batch?.batchNo }}</p>
          <strong>¥ {{ formatAmount(target.amountCents) }}</strong>
          <p v-if="target.bankRef">{{ target.paidOn }} 付款 · 流水号 {{ target.bankRef }}</p>
          <p v-if="target.reverseReason">冲正原因　{{ target.reverseReason }}</p>
          <button v-if="target.canDownload && target.receiptName" class="action-link" type="button" :disabled="saving" @click="download(target)">
            <FileDown :size="15" /> {{ target.receiptName }}</button>
        </template>
        <template v-else-if="batch">
          {{ batch.unitName }} · {{ batch.items.length }} 笔 · {{ timestamp(batch.createdAt) }}
          <strong>¥ {{ formatAmount(batch.totalCents) }}</strong>
          <p v-if="skipsApproval(batch)">简易模式 · 归档自动派单 · {{ approvalLabel(batch) }}<br />
            原单财务 {{ batch.creatorName }}　原单校领导 {{ batch.decisionName }}　出纳 {{ batch.cashierName }}</p>
          <p v-else>严格模式 · 发起人 {{ batch.creatorName }}　出纳 {{ batch.cashierName }}　校领导 {{ batch.approverName }}</p>
          <p v-if="batch.note">用途　{{ batch.note }}</p>
          <p v-if="!skipsApproval(batch)">{{ approvalLabel(batch) }}　{{ batch.decisionName }} {{ batch.opinion }}</p>
        </template>
        <template v-else>
          {{ selected[0]?.unitName }} · 已选 {{ selected.length }} 笔
          <strong>¥ {{ formatAmount(sumCents(selected)) }}</strong>
          <p>手动组批按严格模式交校领导审批。请核对全部单据和金额。</p>
        </template>
      </div>
      <form v-if="target && mode" class="editor" @submit.prevent="save">
        <template v-if="mode==='register'">
          <label>实际银行结果<select id="pay-result" v-model="f.success">
            <option :value="true">付款成功</option><option :value="false">付款失败</option>
            <option :value="null">结果待核实，暂不登记</option>
          </select></label>
          <p v-if="unconfirmed" role="status" class="warn">请向银行核实扣款结果。关闭后仍为待登记，不释放待付，请勿重复转账。</p>
          <p v-else :class="{error: !f.success}">{{ f.success ? '仅登记已付款项，不会触发转账。结果不明时请选择「结果待核实」。' : '仅在确认银行未扣款后登记失败。操作后该单退回财务核对。' }}</p>
        </template>
        <template v-if="mode==='review'">
          <label>复核结论<select id="pay-verdict" v-model="f.approve">
            <option :value="true">同意冲正</option><option :value="false">驳回冲正</option>
          </select></label>
          <p v-if="f.approve" class="error">请先核实银行退款流水。通过后原单重新进入待付款，已入账的款项同步生成红字凭证。</p>
          <label>复核意见<input id="pay-opinion" v-model="f.opinion" required maxlength="200" /></label>
        </template>
        <template v-if="needsAmount">
          <label>{{ mode==='review' ? '银行冲正流水号' : '银行付款流水号' }}
            <input id="pay-bank-ref" v-model="f.bankRef" required minlength="4" maxlength="64" autocomplete="off" placeholder="请按银行流水原样录入" /></label>
          <label>{{ mode==='review' ? '银行实际退款金额（元）' : '银行实际付款金额（元）' }}
            <input id="pay-bank-amount" v-model="f.bankAmount" required inputmode="decimal" maxlength="12" autocomplete="off"
              placeholder="按银行流水填写，最多两位小数" /></label>
          <p v-if="f.bankAmount && wrongAmount" class="error" role="alert">实际金额须为正数，最多两位小数，并与本笔原单金额一致。</p>
        </template>
        <label v-if="mode==='post' || needsAmount">
          {{ mode==='post' ? '记账日期' : mode==='register' ? '付款日期' : '冲正日期' }}
          <input id="pay-date" v-model="f.date" type="date" :min="earliest" :max="today" required />
        </label>
        <template v-if="mode==='reverse' || (mode==='register' && f.success === false)">
          <p v-if="mode==='reverse'">请核实退款依据后提交校领导复核。只有复核通过才会恢复待付款。</p>
          <label>{{ mode==='reverse' ? '冲正原因' : '失败原因' }}<input id="pay-reason" v-model="f.reason" required maxlength="200" /></label>
        </template>
        <template v-if="mode==='receipt'">
          <label>银行回单<input id="pay-file" type="file" accept=".pdf,.jpg,.jpeg,.png" required @change="choose" /></label>
          <p>支持单份 PDF、PNG 或 JPEG 文件，最大 5 MB。提交后回单将永久关联本笔付款，请核对银行流水及金额。</p>
        </template>
        <template v-if="mode==='post'">
          <p>请下载回单核实金额与流水，再按本校科目填写。借、贷双方各记 ¥ {{ formatAmount(target.amountCents) }}。</p>
          <label>借方科目<input id="pay-debit" v-model="f.debitCode" required maxlength="80" /></label>
          <label>贷方科目<input id="pay-credit" v-model="f.creditCode" required maxlength="80" /></label>
          <label>摘要<input id="pay-summary" v-model="f.summary" required maxlength="200" /></label>
          <p v-if="f.debitCode.trim() && f.debitCode.trim()===f.creditCode.trim()" class="error">借贷科目须不同。</p>
        </template>
        <div class="actions">
          <button class="text-link" type="button" :disabled="saving" @click="back"><ArrowLeft :size="15" />返回批次</button>
          <ElButton id="pay-submit" type="primary" native-type="submit" :loading="saving"
            :disabled="stale || wrongAmount || unconfirmed || (mode==='register' && f.success === false && !f.reason.trim()) || (mode==='post' && f.debitCode.trim()===f.creditCode.trim())">
            {{ unconfirmed ? '暂不登记' : mode==='post' ? '生成凭证并入账' : mode==='register' ? (f.success ? '确认已付款' : '确认付款失败')
              : mode==='review' ? (f.approve ? '确认冲正' : '驳回冲正') : mode==='receipt' ? '确认关联回单' : '提交冲正申请' }}
          </ElButton>
        </div>
      </form>
      <template v-else-if="batch">
        <h3>付款明细{{ inspectOnly ? ' · 仅供核查' : '' }}</h3>
        <article v-for="item in detailItems" :key="item.id">
          <strong v-if="item.id === focusItem?.itemId" class="tag in_review">本次核查明细</strong>
          <div class="line"><b>{{ item.title }}</b><b>¥ {{ formatAmount(item.amountCents) }}</b></div>
          <p>{{ item.submitterName }} · {{ item.claimNo }} · {{ item.archiveNo }}</p>
          <p><span class="tag" :class="{ rejected: item.state==='failed' || item.state==='rejected' }">{{ itemStates[item.state] }}</span>
            {{ item.paidOn }} {{ item.bankRef }}</p>
          <p v-if="item.reverseReason">冲正　{{ item.reverseReason }} {{ item.reverseOn }} {{ item.reverseRef }}</p>
          <p v-if="item.receiptName && !item.canDownload">已关联回单</p>
          <button v-if="item.receiptName && item.canDownload" class="action-link" :disabled="saving" @click="download(item)">
            <FileDown :size="15" /> {{ item.receiptName }}</button>
          <p v-for="v in vouchers.filter(v=>v.itemId===item.id)" :key="v.id" :class="{ error:v.direction<0 }">
            {{ v.direction<0 ? '红字凭证' : '记账凭证' }} {{ v.voucherNo }} · {{ v.entryDate }} · {{ v.actorName }}
            <br />借 {{ v.debitCode }}　贷 {{ v.creditCode }}　¥ {{ formatAmount(v.direction * v.amountCents) }}
          </p>
          <div v-if="!inspectOnly && paymentActions(item).length" class="actions">
            <ElButton v-for="action in paymentActions(item)" :key="action.key" :id="'pay-'+action.key+'-'+item.id"
              :type="action.key==='reverse' ? 'default' : 'primary'" :disabled="saving || stale" @click="act(item, action)">{{ action.name }}</ElButton>
          </div>
        </article>
        <div v-if="!inspectOnly && batch.canApprove && !skipsApproval(batch)" class="editor">
          <label>审批意见<input id="pay-opinion" v-model="f.opinion" required maxlength="200" placeholder="核对本批次后填写意见" /></label>
          <div class="actions">
            <ElButton id="pay-reject" :disabled="saving || stale || !f.opinion.trim()" @click="decide(false)">退回批次</ElButton>
            <ElButton id="pay-approve" type="primary" :loading="saving" :disabled="stale || !f.opinion.trim()" @click="decide(true)">批准本批付款</ElButton>
          </div>
        </div>
        <h3>办理记录</h3>
        <div v-for="(event, n) in history" :key="n" class="record">
          <b>{{ event.action }}</b>　{{ event.actorName }} · {{ timestamp(event.createdAt) }}
          <p>{{ event.itemId && itemById.get(event.itemId)?.claimNo }} {{ event.note }}</p>
        </div>
      </template>
      <template v-else>
        <article v-for="row in selected" :key="row.id">
          <div class="line"><b>{{ row.title }}</b><b>¥ {{ formatAmount(row.amountCents) }}</b></div>
          <p>{{ row.submitterName }} · {{ row.claimNo }} · {{ row.archiveNo }}</p>
        </article>
        <form class="editor" @submit.prevent="create">
          <label>指定出纳<select id="pay-cashier" v-model="cashierId" required>
            <option value="" disabled>选择另一名财务人员</option>
            <option v-for="person in cashiers" :value="person.id" :key="person.id">{{ person.name }} · #{{ person.id }}{{ person.id === board.defaultCashierId ? '（默认）' : '' }}</option>
          </select></label>
          <p v-if="!cashiers.length" class="error">暂无适用出纳。请配置另一名在岗财务，并避开本批单据的申请人。</p>
          <p v-else-if="board.defaultCashierId && !preferredCashier(cashiers, board.defaultCashierId)">默认出纳不适用于本批次，请指定其他财务。</p>
          <label>用途说明（可选）<input id="pay-note" v-model="note" maxlength="200" /></label>
          <ElButton type="primary" id="pay-submit" native-type="submit" :disabled="!cashierId || stale" :loading="saving">提交付款审批</ElButton>
        </form>
      </template>
      <p v-if="issue" class="error" role="alert">{{ issue }}
        <button v-if="stale" class="action-link" :disabled="saving" @click="emit('reload',batch?.id)">刷新记录</button>
      </p>
    </div>
  </ElDrawer>
</template>

<style scoped>
.pay-detail { overflow-wrap:anywhere; font-variant-numeric:tabular-nums; }
.pay-detail p { font-size:13px; margin-top:6px; }
article { padding:15px 0; border-bottom:1px solid var(--line); }
.line,.actions { display:flex; justify-content:space-between; gap:12px; align-items:center; flex-wrap:wrap; }
.actions,.editor,h3 { margin-top:18px; }
.record { font-size:13px; padding:0 14px; border-left:3px solid #bcded8; margin-top:16px; }
.action-link { max-width:100%; text-align:left; overflow-wrap:anywhere; }
.editor input[type=file] { padding:8px; }
</style>
