<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { ElButton, ElDrawer, ElMessage, ElMessageBox } from 'element-plus'
import { ArrowLeft, ArrowRight, Check, CheckCheck, Download, FileSpreadsheet, Inbox, Paperclip, RefreshCw, Search, Undo2 } from '@lucide/vue'
import { ApiError, downloadArchive, downloadAttachment, errorText, exportLimit, request } from './api'
import { approvalPath, categories, formatAmount } from './reimbursement'
import { fundingStates } from './budgets'
import FinanceReview from './FinanceReview.vue'
import FinanceClearance from './FinanceClearance.vue'
import RepairFiles from './RepairFiles.vue'
import Resubmissions from './Resubmissions.vue'
import JointReview from './JointReview.vue'
import ContractReview from './ContractReview.vue'
import {
  decisionBody, localTime, matchesClaim, mayExport, mayReview, permissions,
  type Attachment, type Claim, type Decision, type Scope, type User,
} from './office'

const props = defineProps<{ scope: Scope; user: User; noticeClaim?: Claim }>()
const emit = defineEmits<{ opened: []; decided: []; resume: [id: number] }>()
const headings = { pending: '待审单据', processed: '已办记录', archive: '归档单据', mine: '报账记录' }
const statuses = { in_review: '审批中', rejected: '已退回', archived: '已归档' }
const items = ref<Claim[]>([])
const loading = ref(false)
const failure = ref('')
const page = ref(1)
const pageSize = 12
const initial = { keyword: '', category: '', state: '', start: '', end: '' }
const filters = reactive({ ...initial })
const matches = computed(() => items.value.filter(item => matchesClaim(item, props.scope, filters)))
const rows = computed(() => matches.value.slice((page.value - 1) * pageSize, page.value * pageSize))
const total = computed(() => matches.value.reduce((value, item) => value + item.amountCents, 0))
const archive = props.scope === 'archive'
const exporting = ref(false)
const showExport = mayExport(props.user, props.scope)
const canExport = computed(() => showExport && !loading.value && !exporting.value
  && matches.value.length > 0 && matches.value.length <= exportLimit
  && matches.value.every(item => item.state === 'archived'))
const open = ref(false)
const detail = ref<Claim>()
const detailError = ref('')
const opinionError = ref('')
const opinion = ref('')
const saving = ref(false)
const downloading = ref(0)
const contracts = ref<InstanceType<typeof ContractReview>>()
const finance = ref<InstanceType<typeof FinanceReview>>()
const joint = ref<InstanceType<typeof JointReview>>()
const clearance = ref<InstanceType<typeof FinanceClearance>>()
function refreshReviews() { joint.value?.reload(); void clearance.value?.reload() }
const hasContracts = computed(() => permissions(props.user).business
  && detail.value?.attachments.some(file => file.code === 'contract'))
const financialStage = computed(() => !!detail.value && detail.value.stage === 2
  && mayReview(props.user) && mayDecide(detail.value))
const needsReview = computed(() => hasContracts.value && financialStage.value && !contracts.value?.completed)
const busy = computed(() => saving.value || contracts.value?.submitting || finance.value?.submitting || joint.value?.submitting || clearance.value?.submitting)
async function canLeave(deciding = false) {
  return !busy.value && (await finance.value?.canLeave(deciding) ?? true) && (await joint.value?.canLeave(deciding) ?? true) && (await clearance.value?.canLeave() ?? true)
}
async function closeDetails(done: () => void) { if (await canLeave()) done() }
defineExpose({ canLeave })
let detailRequest = 0

watch(filters, () => { page.value = 1 })
watch(open, value => { if (!value) detailRequest++ })
watch(() => props.noticeClaim, item => {
  if (!item) return
  detailRequest++
  detailError.value = opinionError.value = opinion.value = ''
  detail.value = item
  open.value = true
  emit('opened')
}, { immediate: true })
onMounted(refresh)

async function exportMatches() {
  if (!canExport.value) return
  exporting.value = true
  try { await downloadArchive(matches.value.map(item => item.id)) }
  catch (err) { ElMessage.error(errorText(err)) }
  finally { exporting.value = false }
}

async function refresh() {
  if (loading.value) return
  loading.value = true
  failure.value = ''
  items.value = []
  try {
    items.value = await request<Claim[]>('claims?scope=' + props.scope)
    page.value = Math.min(page.value, Math.max(1, Math.ceil(matches.value.length / pageSize)))
  } catch (err) { failure.value = errorText(err) }
  finally { loading.value = false }
}

function stateLabel(item: Claim) {
  return item.state === 'in_review' ? '待' + approvalPath[item.stage - 1] + '审批' : statuses[item.state]
}
async function show(item: Claim) {
  const current = ++detailRequest
  detail.value = undefined
  detailError.value = opinionError.value = opinion.value = ''
  open.value = true
  try {
    const value = await request<Claim>('claims/' + item.id)
    if (current === detailRequest) {
      if (value.id !== item.id || value.revision !== item.revision) detailError.value = '报账版本已变化，请刷新列表。'
      else detail.value = value
    }
  } catch (err) {
    if (current === detailRequest) detailError.value = errorText(err)
  }
}
async function download(file: Attachment) {
  if (downloading.value || (file.code === 'contract' && !contracts.value?.canOpen)) return
  downloading.value = file.id
  try { await downloadAttachment(file.id, file.name) }
  catch (err) { ElMessage.error(errorText(err)) }
  finally { downloading.value = 0 }
}

function mayDecide(item: Claim) {
  return props.scope === 'pending' && item.state === 'in_review' && item.canDecide
    && item.submitterId !== props.user.id
}
async function decide(decision: Decision) {
  const current = detail.value
  if (!current || !mayDecide(current) || busy.value || (decision === 'approved' && needsReview.value)) return
  const body = decisionBody(current.stage, decision, opinion.value)
  if (!body) {
    opinionError.value = '退回时请填写原因，审批意见最多 500 字。'
    return
  }
  const agree = decision === 'approved'
  if (!await canLeave(true)) return
  const action = agree ? '同意' : '退回'
  const summary = !agree ? '将单据退回经办人补充材料。'
    : current.stage === 4 ? '终审同意后，系统将自动归档。' : '同意后转交' + approvalPath[current.stage] + '审批。'
  const ok = await ElMessageBox.confirm(
    '《' + current.title + '》　¥ ' + formatAmount(current.amountCents) + '。' + summary
      + (current.budget?.state === 'held' ? !agree ? '将释放本单占用的项目经费。' : current.stage === 4
        ? '将把已占用的项目经费转为实际支出。' : '项目经费继续占用。' : ''),
    '确认' + action + '此单？',
    { confirmButtonText: '确认' + action, cancelButtonText: '取消', type: agree ? 'info' : 'warning' },
  ).catch(() => false)
  if (!ok || current !== detail.value || !open.value || busy.value || (agree && needsReview.value)) return
  saving.value = true
  opinionError.value = ''
  try {
    const saved = await request<Claim>('claims/' + current.id + '/decisions', body)
    ElMessage.success(saved.state === 'archived' ? '终审通过，已自动归档 ' + (saved.archiveNo ?? '')
      : agree ? '已同意，转交下一节点。' : '已退回经办人。')
    open.value = false
    emit('decided')
    await refresh()
  } catch (err) {
    // 网络中断时不重复提交。重新读取服务端状态供用户核对。
    if (err instanceof ApiError && (err.status === 409 || err.status === 403 || err.disconnected)) {
      detail.value = undefined
      detailError.value = errorText(err) + ' 请关闭详情并刷新列表，核对当前状态。'
      await refresh()
    } else opinionError.value = errorText(err)
  } finally { saving.value = false }
}
</script>

<template>
  <section class="panel data-panel">
    <div class="panel-title">
      <h2>{{ headings[scope] }}<small>{{ matches.length }} 笔</small></h2>
      <div class="row-actions">
        <button class="text-link" :disabled="loading" @click="refresh"><RefreshCw :size="15" :class="{ spin: loading }" />刷新</button>
        <ElButton v-if="showExport" id="archive-export" type="primary" :disabled="!canExport"
          :loading="exporting" title="导出所有页的筛选结果" @click="exportMatches">
          <FileSpreadsheet v-if="!exporting" :size="16" />导出 Excel（{{ matches.length }} 笔）
        </ElButton>
      </div>
    </div>
    <div class="filters">
      <label class="search-box"><Search :size="16" /><input id="claim-search" v-model="filters.keyword" type="search"
        placeholder="单号、标题、经办人或部门" aria-label="搜索报账单" /></label>
      <select v-model="filters.category" aria-label="按报账类型筛选">
        <option value="">全部类型</option>
        <option v-for="(name, key) in categories" :key="key" :value="key">{{ name }}</option>
      </select>
      <select v-if="!archive && scope !== 'pending'" v-model="filters.state" aria-label="按状态筛选">
        <option value="">全部状态</option><option v-for="(name, key) in statuses" :key="key" :value="key">{{ name }}</option>
      </select>
      <div class="date-filter">
        <span>{{ archive ? '归档' : '提交' }}日期</span>
        <input v-model="filters.start" type="date" aria-label="起始日期" :max="filters.end" />
        至
        <input v-model="filters.end" type="date" aria-label="结束日期" :min="filters.start" />
      </div>
      <button class="text-link" @click="Object.assign(filters, initial)">清空筛选</button>
    </div>
    <p v-if="showExport && matches.length > exportLimit" class="warn export-warning">一次最多导出 {{ exportLimit }} 笔，请缩小筛选范围。</p>
    <p v-if="failure" class="error result-placeholder" role="alert">{{ failure }}</p>
    <p v-else-if="loading" class="result-placeholder">正在读取单据…</p>
    <p v-else-if="filters.end && filters.start > filters.end" class="error result-placeholder">结束日期不能早于起始日期。</p>
    <div v-else-if="!rows.length" class="empty">
      <Inbox :size="42" /><h3>{{ items.length ? '没有符合筛选条件的单据' : '暂无' + headings[scope] }}</h3>
      <p v-if="scope === 'mine' && !items.length">从报账草稿或微信小程序提交后，可在这里查看进度。</p>
    </div>
    <template v-else>
      <div class="grid-scroll">
        <table class="office-table">
          <thead><tr><th>报账单</th><th>经办人</th><th>类型</th><th class="money">金额（元）</th>
            <th>{{ archive ? '归档编号' : '当前状态' }}</th><th>{{ archive ? '归档时间' : '提交时间' }}</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-for="item in rows" :key="item.id" :data-claim-id="item.id">
              <td><strong>{{ item.title }}</strong><small>{{ item.claimNo }} · 第 {{ item.revision }} 版</small></td>
              <td>{{ item.submitterName }}<small>{{ item.unitName }}</small></td>
              <td>{{ categories[item.category] }}</td>
              <td class="money">{{ formatAmount(item.amountCents) }}</td>
              <td><template v-if="archive">{{ item.archiveNo }}</template>
                <span v-else class="tag" :class="item.state">{{ stateLabel(item) }}</span></td>
              <td>{{ localTime(archive && item.archivedAt ? item.archivedAt : item.createdAt) }}</td>
              <td><button class="action-link claim-open" @click="show(item)">{{ mayDecide(item) ? '审批' : '详情' }}</button></td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="table-footer">
        <span>筛选合计　<strong>¥ {{ formatAmount(total) }}</strong></span>
        <div v-if="matches.length > pageSize" class="row-actions">
          <button class="icon-link" aria-label="上一页" :disabled="page === 1" @click="page--"><ArrowLeft /></button>
          {{ page }} / {{ Math.ceil(matches.length / pageSize) }}
          <button class="icon-link" aria-label="下一页" :disabled="page * pageSize >= matches.length" @click="page++"><ArrowRight /></button>
        </div>
      </div>
    </template>
  </section>

  <ElDrawer v-model="open" :size="hasContracts || mayReview(user) ? 'min(1140px, 100%)' : 'min(650px, 100%)'" title="报账详情" :close-on-click-modal="false"
    :before-close="closeDetails"
    :close-on-press-escape="!busy" :show-close="!busy" destroy-on-close>
    <p v-if="detailError" class="error" role="alert">{{ detailError }}</p>
    <p v-else-if="!detail">正在读取详情…</p>
    <div v-else class="claim-detail">
      <div class="claim-summary">
        <span class="tag" :class="detail.state">{{ stateLabel(detail) }}</span>
        <h2>{{ detail.title }}</h2>
        <p>{{ detail.claimNo }} · 第 {{ detail.revision }} 版 · {{ categories[detail.category] }}</p>
        <strong>¥ {{ formatAmount(detail.amountCents) }}</strong>
      </div>
      <p>{{ detail.unitName }}　{{ detail.submitterName }}　{{ localTime(detail.createdAt) }} 提交</p>
      <p v-if="detail.archivedAt">归档编号　{{ detail.archiveNo }}　{{ localTime(detail.archivedAt) }}</p>
      <Resubmissions v-if="open && detail.revision > 1" :key="'changes-' + user.id + '-' + detail.id" :claim-id="detail.id" />
      <div v-if="detail.canResubmit && detail.submitterId === user.id && permissions(user).teacher" class="row-actions">
        <ElButton id="draft-resume" type="primary" :disabled="busy" @click="emit('resume', detail.id)">补件重提</ElButton>
        <span class="hint">已保存的补件草稿可在两端续填。</span>
      </div>
      <section v-if="detail.repair" id="claim-repair">
        <h3>来源工单　{{ detail.repair.no }}</h3>
        <p>{{ detail.repair.place }} · 报价 V{{ detail.repair.quoteVersion }} · 批准金额 ¥ {{ formatAmount(detail.repair.amountCents) }}</p>
        <p class="multiline">{{ detail.repair.description }}</p>
        <RepairFiles :files="detail.repair.files" />
      </section>
      <section v-if="detail.budget" id="claim-budget">
        <h3>项目经费　<span class="tag" :class="{ in_review: detail.budget.state === 'held', neutral: detail.budget.state === 'released' }">
          已{{ fundingStates[detail.budget.state] }} ¥ {{ formatAmount(detail.budget.amountCents) }}</span></h3>
        <strong>{{ detail.budget.projectName }}（{{ detail.budget.projectCode }}）</strong>
        <p>{{ detail.budget.year }} 年度 · 提交时预算 V{{ detail.budget.version }} · {{ localTime(detail.budget.heldAt) }} 占用</p>
        <p><template v-if="detail.budget.settledAt">{{ localTime(detail.budget.settledAt) }} </template>
          {{ fundingStates[detail.budget.state] }}后项目可用余额 ¥ {{ formatAmount(detail.budget.availableAfterCents) }}</p>
        <p v-if="detail.budget.warning" class="warn">提交时预算使用率已达预警线。</p>
      </section>
      <JointReview v-if="open && mayReview(user)" ref="joint" :key="'joint/' + user.id + '/' + detail.id + '/' + detail.revision"
        :claim="detail" :assigned="financialStage" :saving="saving || !!contracts?.submitting || !!finance?.submitting" :editing="!!finance?.editing" />
      <ContractReview v-if="open && hasContracts" ref="contracts" :key="'contract/' + user.id + '/' + detail.id + '/' + detail.revision"
        :claim="detail" :finance="mayReview(user)" :assigned="financialStage" :saving="saving || !!joint?.submitting" @changed="refreshReviews"
        :downloading="downloading" @download="download" />
      <FinanceReview v-if="open && mayReview(user)" ref="finance" :assigned="financialStage" :saving="saving || !!joint?.submitting" @changed="refreshReviews"
        :key="user.id + '/' + detail.id + '/' + detail.revision"
        :claim="detail" :downloading="downloading" :contract-download="contracts?.canOpen" @download="download" />
      <FinanceClearance v-if="open && mayReview(user)" ref="clearance" :key="'checks/' + user.id + '/' + detail.id"
        :claim="detail" :saving="!!busy || !!finance?.editing" @download="download" />
      <h3>费用说明</h3>
      <p class="multiline">{{ detail.description }}</p>
      <h3>报账凭证（{{ detail.attachments.length }}）</h3>
      <p class="policy-summary">提交时材料规则 V{{ detail.ruleVersion }} · {{ detail.policyName }}</p>
      <button v-for="file in detail.attachments" :key="file.id" class="download-file"
        :disabled="!!downloading || (file.code === 'contract' && !contracts?.canOpen)" @click="download(file)">
        <Paperclip :size="16" /><span><b class="material-label">{{ file.label }}</b>{{ file.name }}</span>
        <small>{{ Math.ceil(file.size / 1024) }} KB</small>
        <template v-if="file.code === 'contract' && !contracts?.canOpen">不可下载</template>
        <template v-else><Download :size="16" />{{ downloading === file.id ? '下载中' : '下载' }}</template>
      </button>
      <h3>审批记录</h3>
      <p v-if="!detail.records.length">尚无审批记录。</p>
      <ol class="records">
        <li v-for="(record, index) in detail.records" :key="index">
          <div><span class="tag" :class="record.decision">{{ record.decision === 'approved' ? '已同意' : '已退回' }}</span>
            第 {{ record.revision }} 版 · {{ approvalPath[record.stage - 1] }}　{{ record.actorName }}
            <time>{{ localTime(record.decidedAt) }}</time>
          </div>
          <p class="multiline">{{ record.opinion || '未填写意见' }}</p>
        </li>
      </ol>
      <div v-if="mayDecide(detail)" class="decision">
        <label for="opinion">审批意见</label>
        <textarea id="opinion" v-model="opinion" rows="3" maxlength="500" :disabled="saving"
          placeholder="退回时请说明原因，最多 500 字" @input="opinionError = ''"></textarea>
        <p v-if="opinionError" class="error" role="alert">{{ opinionError }}</p>
        <p v-if="detail.stage === 4" class="warn">校领导终审同意后将自动归档。</p>
        <p v-if="needsReview" class="warn" id="contract-required">
          请完成本版所有合同复核后再同意。材料不足时可填写原因退回。
          <button class="action-link" @click="contracts?.jump()">前往合同复核</button>
        </p>
        <p v-if="clearance?.blocked" class="warn">
          正式制度要求先核对签收单和重要异常，或填写原因退回补件。
          <button class="action-link" @click="clearance?.jump()">前往财务处置</button>
        </p>
        <div class="actions">
          <ElButton id="approve" type="primary" :disabled="busy || needsReview || clearance?.blocked" @click="decide('approved')">
            <CheckCheck v-if="detail.stage === 4" :size="17" /><Check v-else :size="17" />同意
          </ElButton>
          <ElButton id="reject" :disabled="busy" @click="decide('rejected')"><Undo2 :size="17" />退回</ElButton>
        </div>
      </div>
    </div>
  </ElDrawer>
</template>
