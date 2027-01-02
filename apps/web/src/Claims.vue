<script setup lang="ts">
const animateRows=()=>!window.matchMedia('(prefers-reduced-motion: reduce)').matches
import { reviewShortcut } from './review-tools'
import { revealSection } from './interaction'
import { computed, h, nextTick, onMounted, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { ElButton, ElDrawer, ElMessage, ElMessageBox } from 'element-plus'
import { ArrowLeft, ArrowRight, Check, CheckCheck, Download, FileSpreadsheet, Inbox, Paperclip, RefreshCw, Search, Undo2 } from '@lucide/vue'
import { ApiError, downloadArchiveBatch, downloadAttachment, errorText, exportLimit, request, sessionGeneration } from './api'
import type { DeskClaim } from './desk'
import { currentApproval } from './desk-approval'
import { archiveAmount, archiveExport, archivePath, type ArchivePage, type ArchiveRow } from '../../shared/archive-query'
import { afterApproval, claimPage, ledgerPage } from '../../shared/claim-navigation'
import { approvalPath, categories, formatAmount } from './reimbursement'
import { fundingStates } from './budgets'
import ArchiveDocuments from './ArchiveDocuments.vue'
import ApprovalBrief from './ApprovalBrief.vue'
import ClaimFlow from './ClaimFlow.vue'
import { claimJourney } from '../../shared/claim-journey'
import ClaimPayment from './ClaimPayment.vue'
import { canViewClaimPayment } from '../../shared/claim-payment'
import { onAgreement, signLabel, type SignRequest } from '../../shared/claim-flow'
import { phrases, lateNotice, type Light, type Brief } from '../../shared/approval-brief'
import { claimReceipt } from '../../shared/claim-receipt'
import ReviewBoard from './ReviewBoard.vue'
import ReviewBatch from './ReviewBatch.vue'
import ReturnComposer from './ReturnComposer.vue'
import { oneSigner, reviewFlag } from './approval-queue'
import { pendingPath, pageSummaries, type BoardSelection, type PendingPage } from './review-board'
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

const props = defineProps<{ scope: Scope; user: User; noticeClaim?: Claim; quick?: DeskClaim }>()
const emit = defineEmits<{ opened: []; closed: []; stale: []; decided: [outcome?:import('./desk').QuickResult]; resume: [id: number] }>()
const session = sessionGeneration()
const actor = props.user.id
const headings = { pending: '待审单据', processed: '已办记录', archive: '归档单据', mine: '报账记录' }
const statuses = { in_review: '审批中', rejected: '已退回', archived: '已归档' }
const items = ref<Claim[]>([])
const loading = ref(false)
const failure = ref('')
const page = ref(1)
const pageSize = 12
const jumpValue = ref('')
const initial = { keyword: '', category: '', state: '', start: '', end: '' }
const filters = reactive({ ...initial })
const pending = props.scope === 'pending' && permissions(props.user).reviewer
const workspace = pending && !props.quick && mayReview(props.user)
const professional = ref(false)
const compact = ref(false)
const tableScroll = ref<HTMLDivElement>()
const listAnchor = ref<{top:number;left:number}>()
const detailPane = ref<HTMLElement>()
const switching = ref(false)
const activeRisk=ref<Light>()
const targets = computed(()=>lights.value.filter(light=>light.tone==='amber'||light.tone==='red'))
const availableOriginal = computed(()=>finance.value?.result?.documents.some(d=>d.state==='ready'))
const queued = computed(()=>workspace && open.value && detail.value && mayDecide(detail.value))
const indexInPage = computed(()=>currentRows.value.findIndex(c=>c.id===detail.value?.id))
const navigating = computed(()=>!!busy.value||loading.value||switching.value||confirming.value||!queued.value)

function rememberList() {
  const scroller=tableScroll.value
  if (scroller && !open.value) listAnchor.value={top:window.scrollY,left:scroller.scrollLeft}
}
function restoreList() {
  const anchor=listAnchor.value
  if(!anchor||open.value||destroyed||loading.value) return
  if (tableScroll.value) tableScroll.value.scrollLeft=anchor.left
  window.scrollTo({top:anchor.top,behavior:'instant'})
  listAnchor.value=undefined
}
function drawerClosed() {
  emit('closed')
  if(workspace) restoreList()
}
function canMove(step:1|-1) {
  if(indexInPage.value<0) return currentRows.value.length>0
  return step===1 ? indexInPage.value<currentRows.value.length-1||page.value<lastPage.value
    : indexInPage.value>0||page.value>1
}
async function moveTo(c?:Claim,step?:1|-1) {
  const from=detail.value
  if(!from||navigating.value||c?.id===from.id) return
  switching.value=true
  try {
    if(!await canLeave()||!open.value||detail.value!==from||!mayDecide(from))return
    if(step && indexInPage.value>=0 && !currentRows.value[indexInPage.value+step]){
      if(!canMove(step)||!await readPending(page.value+step))return
      c=step===1?currentRows.value[0]:currentRows.value.at(-1)
    }else if(step){
      c=indexInPage.value<0 ? (step===1?currentRows.value[0]:currentRows.value.at(-1))
        : currentRows.value[indexInPage.value+step]
    }
    if(!c||!currentRows.value.includes(c)||!mayDecide(c)||!open.value||detail.value!==from||c.id===from.id)return
    await show(c)
  }finally{switching.value=false}
}
async function original() {
  if (!queued.value) return
  const current=detail.value
  const voucher=availableOriginal.value
  const key=voucher?'voucher':hasContracts.value?'contract':'voucher'
  expanded[key]=true
  await nextTick()
  if (detail.value!==current || !open.value) return
  if (key==='voucher' && finance.value?.original()) return
  revealSection(stack.value?.querySelector('[data-panel="'+key+'"]'))
}
function cycleRisk(delta:1|-1) {
  const risks=targets.value
  if (!risks.length) return
  const i=risks.findIndex(row=>row.key===activeRisk.value?.key&&row.title===activeRisk.value?.title)
  const risk=risks[(i<0?(delta===1?0:risks.length-1):i+delta+risks.length)%risks.length]
  activeRisk.value=risk
  void jump(risk.key)
}
function onShortcut(e:KeyboardEvent) {
  if(!queued.value||navigating.value||e.keyCode===229||!(e.target instanceof Element)||
     !e.target.closest('.review-workspace')||
     e.target.closest('input,textarea,select,[contenteditable],[role=textbox],[role=combobox]')||
     Array.from(document.querySelectorAll('.el-message-box')).some(box=>box.getClientRects().length)) return
  const action=reviewShortcut(e)
  if(!action)return
  e.preventDefault()
  if(action==='original') void original()
  else if(action==='nextRisk'||action==='previousRisk') cycleRisk(action==='nextRisk'?1:-1)
  else if(canMove(action==='next'?1:-1)) void moveTo(undefined,action==='next'?1:-1)
}
if(workspace){
  onMounted(()=>window.addEventListener('keydown',onShortcut))
  onBeforeUnmount(()=>window.removeEventListener('keydown',onShortcut))
}

const board = ref<InstanceType<typeof ReviewBoard>>()
const boardFilter = ref<BoardSelection>({department:'',tag:'all'})
const queue = ref<PendingPage>()
const summaries = ref<Record<number,Brief>>({})
const votes = ref<number[]>([])
const batching = ref(false)
const returnState = ref({text:'',active:false,editing:false})
const leaving=ref<number>()
const receipt = ref<{no:string; result:ReturnType<typeof claimReceipt>}>()
const continuation = ref<{id:number; claimNo:string; order:number[]}>()
const matches = computed(() => pending ? queue.value?.items ?? [] : items.value.filter(item => matchesClaim(item, props.scope, filters)))
const following = computed(() => {
  const signed=continuation.value
  if (!signed || loading.value || failure.value) return
  return afterApproval(signed.order,signed,matches.value.filter(mayDecide))
})
const currentRows = computed(() => pending ? matches.value : matches.value.slice((page.value - 1) * pageSize, page.value * pageSize))
const candidates = computed(()=>currentRows.value.filter(c=>oneSigner(c,props.user.id)))
const selected = computed(()=>candidates.value.filter(c=>votes.value.includes(c.id)))
const canSelectAll = computed(()=>!!candidates.value.length && selected.value.length===candidates.value.length)
const flags = computed(()=>new Map(currentRows.value.map(c=>[c.id,reviewFlag(c,summaries.value[c.id])])))
function filterBoard(selection:BoardSelection) {
  boardFilter.value=selection
  void readPending(1)
}
function inspect(id:number) {
  const focus=queue.value?.board.focus
  const item=matches.value.find(c=>c.id===id) ?? (focus?.id===id ? focus : undefined)
  if(item && !batching.value && !loading.value) void show(item)
}
function refreshAfterBatch(){
  votes.value=[]
  receipt.value=undefined
  emit('decided')
  void refresh()
}
let controller:AbortController|undefined
let destroyed=false
onBeforeUnmount(()=>{destroyed=true;controller?.abort();detailRequest++})
const total = computed(() => matches.value.reduce((value, item) => value + item.amountCents, 0))
const archive = props.scope === 'archive'
const paged = archive || props.scope === 'processed'
const ledger = ref<ArchivePage>()
const rows = computed(() => paged ? ledger.value?.items ?? [] : currentRows.value)
const count = computed(() => pending ? queue.value?.total ?? 0 : paged ? ledger.value?.total ?? 0 : matches.value.length)
const lastPage = computed(() => Math.ceil(count.value/pageSize))
const batch = ref(1)
const volumes = computed(() => Math.ceil(count.value/exportLimit))
const validVolume = computed(() => Number.isInteger(batch.value) && batch.value > 0 && batch.value <= volumes.value)
const volumeStart = computed(() => (batch.value-1)*exportLimit+1)
const volumeEnd = computed(() => Math.min(batch.value*exportLimit,count.value))
const amountText = computed(() => pending ? archiveAmount(queue.value?.totalCents??'0')
  : paged ? archiveAmount(ledger.value?.totalCents??'0') : formatAmount(total.value))
const exporting = ref(false)
const showExport = mayExport(props.user, props.scope)
const canExport = computed(() => showExport && !loading.value && !exporting.value
  && !!ledger.value?.snapshot && validVolume.value)
const open = ref(false)
const detail = ref<Claim>()
const detailError = ref('')
const opinionError = ref('')
const opinion = ref('')
const opinionBox = ref<HTMLTextAreaElement>()
function focusOpinion() {
  opinionBox.value?.focus({ preventScroll: true })
  revealSection(opinionBox.value?.closest('.decision'))
}
const saving = ref(false)
const confirming = ref(false)
const adding = ref(false)
const agreement = computed(() => detail.value && onAgreement(detail.value, approvalPath))
const downloading = ref(0)
const contracts = ref<InstanceType<typeof ContractReview>>()
const finance = ref<InstanceType<typeof FinanceReview>>()
const joint = ref<InstanceType<typeof JointReview>>()
const clearance = ref<InstanceType<typeof FinanceClearance>>()
const brief = ref<InstanceType<typeof ApprovalBrief>>()
const lights = ref<Light[]>([])
const allowNext = ref(false)
const lateBlock = ref(false)
const expanded = reactive<Record<string,boolean>>({})
const stack = ref<HTMLElement>()
function refreshReviews() { joint.value?.reload(); void clearance.value?.reload(); void brief.value?.reload() }
function panel(key:string) { return lights.value.find(row => row.key === key) }
function panelOrder(key:string) {
  const pos = lights.value.findIndex(row => row.key === key)
  return pos < 0 ? 5 : pos
}
function folded(key:string) {
  return mayReview(props.user) && panel(key)?.tone === 'green' && !expanded[key]
}
function updateLights(next: Light[], quick: boolean, late?:boolean) {
  if (late !== undefined) lateBlock.value = late && (detail.value?.stage ?? 0) >= 3
  // Do not hide a just-saved note, an open editor or the current evidence while the reviewer reads it.
  for (const row of next) {
    const prior = panel(row.key)
    if (prior && prior.tone !== 'green' && row.tone === 'green') expanded[row.key] = true
  }
  const current=activeRisk.value
  if(current) activeRisk.value=next.find(row=>row.key===current.key && row.title===current.title && (row.tone==='amber'||row.tone==='red'))
  allowNext.value = quick
  lights.value = next
  if (next.some(l => l.key === 'joint' && l.tone === 'red')) joint.value?.expand()
}
async function jump(key:Light['key']) {
  expanded[key] = true
  await nextTick()
  if (key === 'joint') joint.value?.expand()
  if (key === 'clearance') clearance.value?.jump()
  revealSection(stack.value?.querySelector('[data-panel="' + key + '"]'))
}
watch([professional,availableOriginal],([active,ready])=>{
  if(active && ready && queued.value && !finance.value?.editing) void original()
},{flush:'post'})
watch(() => detail.value?.id, () => {
  activeRisk.value=undefined
  returnState.value={text:'',active:false,editing:false}
  adding.value = false
  lights.value = []
  lateBlock.value = allowNext.value = false
  for (const key of Object.keys(expanded)) delete expanded[key]
})
function usePhrase(text:string) {
  if (saving.value) return
  if (opinion.value.trim().split('\n').includes(text)) return
  const next = opinion.value.trim() ? opinion.value.trim() + '\n' + text : text
  if (next.length > 500) { opinionError.value = '审批意见最多 500 字。'; return }
  opinion.value = next
  opinionError.value = ''
}
const hasContracts = computed(() => permissions(props.user).business
  && detail.value?.attachments.some(file => file.code === 'contract'))
const financialStage = computed(() => !!detail.value && detail.value.stage === 2
  && mayReview(props.user) && mayDecide(detail.value))
const needsReview = computed(() => hasContracts.value && financialStage.value && !contracts.value?.completed)
const busy = computed(() => batching.value || saving.value || contracts.value?.submitting || finance.value?.submitting || joint.value?.submitting || clearance.value?.submitting)
async function canLeave(deciding = false) {
  if (batching.value || (!deciding && (saving.value || confirming.value))) return false
  if (!deciding && open.value && detail.value && (returnState.value.editing || returnState.value.active || ((props.quick||workspace) && opinion.value.trim()) || (workspace && (contracts.value?.dirty || adding.value))) &&
    !await ElMessageBox.confirm('尚未提交的意见、补正或审核内容会丢失。','确认离开？',{confirmButtonText:'放弃并离开',cancelButtonText:'继续填写',autofocus:false}).catch(()=>false)) return false
  return !busy.value && (await finance.value?.canLeave(deciding) ?? true) && (await joint.value?.canLeave(deciding) ?? true) && (await clearance.value?.canLeave() ?? true)
}
async function closeDetails(done: () => void) { if (await canLeave()) done() }
defineExpose({ canLeave })
let detailRequest = 0

let debounce: ReturnType<typeof setTimeout> | undefined
onBeforeUnmount(() => clearTimeout(debounce))
watch(filters, () => {
  page.value = 1
  jumpValue.value=''
  votes.value=[]
  if (!paged && !pending) return
  clearTimeout(debounce)
  controller?.abort()
  ledger.value=undefined
  queue.value=undefined
  failure.value=''
  loading.value=true
  debounce=setTimeout(()=>void refresh(),220)
}, {flush:'sync'})
watch(page,()=>{votes.value=[]})
watch(rows,()=>{votes.value=selected.value.map(c=>c.id)})
watch(open, value => {
  if (value) return
  detailRequest++
  // A correction can change a different claim's duplicate flag or move this row out of the filter.
  const c=detail.value
  if(pending && !props.quick && c && !saving.value && mayDecide(c)) void readPending(page.value,true)
})
watch(() => props.noticeClaim, item => {
  if (!item || props.quick) return
  detailRequest++
  detailError.value = opinionError.value = opinion.value = ''
  detail.value = item
  open.value = true
  emit('opened')
}, { immediate: true })
// In-place approvals do not need a pending board or a request for every other summary.
onMounted(() => props.quick ? show(props.quick) : refresh())

async function exportMatches() {
  if (!canExport.value || !ledger.value) return
  exporting.value = true
  try { await downloadArchiveBatch(archiveExport(filters,ledger.value,batch.value,exportLimit), batch.value, volumes.value) }
  catch (err) { ElMessage.error(errorText(err)) }
  finally { exporting.value = false }
}

async function readArchive(target:number,snapshot=0) {
  clearTimeout(debounce)
  controller?.abort()
  const query=new AbortController()
  controller=query
  if (!snapshot) batch.value=1
  loading.value=true
  failure.value=''
  try {
    if (filters.end && filters.start>filters.end) { ledger.value=undefined;return }
    const response=await ledgerPage(target,pageSize,snapshot,count.value,
      (index,cutoff)=>request<ArchivePage>(archivePath(index,pageSize,filters,cutoff,false,!archive,ledger.value),undefined,undefined,query.signal),
      ()=>!query.signal.aborted && !destroyed && sessionGeneration()===session && actor===props.user.id)
    if(!response || query.signal.aborted)return
    ledger.value=response
    page.value=response.page
    jumpValue.value=''
  } catch(err) {
    if(!query.signal.aborted){ledger.value=undefined;failure.value=errorText(err)}
  } finally { if(!query.signal.aborted)loading.value=false }
}
async function readPending(target:number,keepSelection=false) {
  if(!pending || props.quick || batching.value || destroyed) return
  clearTimeout(debounce)
  controller?.abort()
  const query=new AbortController()
  controller=query
  const before=keepSelection ? new Map(selected.value.map(c=>[c.id,c.flow?.version])) : new Map<number,number>()
  votes.value=[]
  loading.value=true
  failure.value=''
  summaries.value={}
  try {
    if (filters.end && filters.start>filters.end) { queue.value=undefined;return }
    const data=await request<PendingPage>(pendingPath(target,pageSize,filters,boardFilter.value),undefined,undefined,query.signal)
    if(query.signal.aborted || destroyed || sessionGeneration()!==session || actor!==props.user.id) return
    if(!data.board || !data.briefs || !Array.isArray(data.items) || data.items.length>pageSize ||
       data.items.some(c=>!mayDecide(c))) throw new Error('待审列表已变化，请刷新重试。')
    summaries.value=pageSummaries(data,props.user)
    queue.value=data
    page.value=data.page
    votes.value=candidates.value.filter(c=>before.has(c.id) && before.get(c.id)===c.flow?.version).map(c=>c.id)
    return data
  } catch(err) {
    if(!query.signal.aborted){queue.value=undefined;failure.value=errorText(err)}
  } finally {
    if(!query.signal.aborted){
      loading.value=false
      if(workspace&&!open.value)await nextTick(restoreList)
    }
  }
}
function turnPage(direction:number) {
  if(pending)return void readPending(page.value+direction)
  if(paged)void readArchive(page.value+direction,ledger.value?.snapshot)
  else page.value+=direction
}
function jumpToPage() {
  if (!paged || loading.value || !jumpValue.value.trim()) return
  const target=claimPage(jumpValue.value,count.value,pageSize)
  if (!target) return ElMessage.warning('请输入 1 至 '+lastPage.value+' 的整数页码。')
  jumpValue.value=''
  if(target!==page.value)void readArchive(target,ledger.value?.snapshot)
}
async function refresh() {
  if (props.quick) return
  if(pending)return readPending(page.value)
  if(paged && !destroyed)return readArchive(page.value)
  if (loading.value || batching.value || destroyed) return
  controller?.abort()
  votes.value=[]
  summaries.value={}
  loading.value = true
  failure.value = ''
  items.value = []
  try {
    items.value = await request<Claim[]>('claims?scope=' + props.scope)
    page.value = Math.min(page.value, Math.max(1, Math.ceil(matches.value.length / pageSize)))
  } catch (err) { failure.value = errorText(err) }
  finally { loading.value = false }
}

function stateLabel(item: Claim|ArchiveRow) {
  return item.state === 'in_review' ? '待' + approvalPath[item.stage - 1] + '审批' : statuses[item.state]
}
async function show(item: Pick<Claim,'id'|'revision'|'claimNo'> & Partial<Pick<Claim,'stage'|'flow'>>) {
  if(workspace) rememberList()
  const current = ++detailRequest
  detail.value = undefined
  detailError.value = opinionError.value = opinion.value = ''
  open.value = true
  try {
    const value = await request<Claim>('claims/' + item.id)
    if (current === detailRequest) {
      if ((props.quick || pending) && (!mayDecide(value) || (item.stage!==undefined && item.stage!==value.stage) ||
        (item.flow && item.flow.version!==value.flow?.version))) {
        detailError.value = '当前待办或审批权限已变化。请关闭详情，核对最新待办。'
        if (props.quick) emit('stale')
        else void readPending(page.value)
      } else if (value.id !== item.id || value.claimNo!==item.claimNo || value.revision !== item.revision) detailError.value = '报账版本已变化，请刷新列表。'
      else {
        detail.value = value
        if(workspace) {
          await nextTick()
          if(current!==detailRequest)return
          const pane=detailPane.value
          const body=pane?.closest('.el-drawer__body')
          body?.scrollTo({top:0,behavior:'instant'})
          pane?.querySelector('.queue-nav [aria-current="true"]')?.scrollIntoView({block:'nearest',inline:'nearest'})
          pane?.focus({preventScroll:true})
        }
      }
    }
  } catch (err) {
    if (current === detailRequest) {
      detailError.value = errorText(err)
      if (props.quick && err instanceof ApiError && [403,404,409].includes(err.status)) emit('stale')
    }
  }
}
async function download(file: Attachment) {
  if (downloading.value || (file.code === 'contract' && !contracts.value?.canOpen)) return
  downloading.value = file.id
  try { await downloadAttachment(file.id, file.name) }
  catch (err) { ElMessage.error(errorText(err)) }
  finally { downloading.value = 0 }
}

function retire(el:Element) { el.setAttribute('inert','') }
function mayDecide(item: Claim|ArchiveRow): boolean {
  return props.scope === 'pending' && item.state === 'in_review' && 'canDecide' in item && item.canDecide
    && item.submitterId !== props.user.id && !destroyed && session === sessionGeneration() && props.user.id === actor
    && (!props.quick || currentApproval(props.quick,item,props.user))
}
async function addSigner(body: SignRequest) {
  const current = detail.value
  if (!current || !open.value || !adding.value || !mayDecide(current) || busy.value ||
    body.stage !== current.stage || body.version !== current.flow?.version) return
  saving.value = true
  try {
    const saved = await request<Claim>('claims/' + current.id + '/signers', body)
    if (detail.value !== current || destroyed) return
    detail.value = saved
    adding.value = false
    ElMessage.success('已发起加签，你仍需审批。')
    if (props.quick) emit('stale')
    else await refresh()
  } catch (err) {
    if (detail.value !== current) return
    if (err instanceof ApiError && (err.status === 409 || err.status === 403 || err.disconnected)) {
      detail.value = undefined
      detailError.value = errorText(err) + ' 请关闭详情并刷新列表，核对最新审批进度。'
      if (props.quick) emit('stale')
      else await refresh()
    } else ElMessage.error(errorText(err))
  } finally { saving.value = false }
}
const canNext = computed(() => !!detail.value && mayDecide(detail.value) && detail.value.stage >= 2
  && !returnState.value.active && !returnState.value.editing && !needsReview.value && !clearance.value?.blocked
  && allowNext.value && !lateBlock.value
  && !detail.value.budget?.warning && (count.value>1 || matches.value.some(c => c.id !== detail.value?.id)))
const waitingForBrief = computed(() => !!props.quick && !lights.value.length)
const approvalBlocked = computed(() => waitingForBrief.value || returnState.value.active || lateBlock.value || needsReview.value || clearance.value?.blocked)
async function confirmDecision(current: Claim, agree: boolean) {
  if (!await canLeave(true) || !open.value || current !== detail.value || !mayDecide(current)) return false
  const action = agree ? '同意' : '退回'
  const outcome = onAgreement(current, approvalPath)
  const summary = !agree ? '将单据退回经办人补充材料。' : outcome.message
  return ElMessageBox.confirm(
    h('span', [
      '《' + current.title + '》　',
      h('strong', { style: { whiteSpace: 'nowrap' } }, '¥ ' + formatAmount(current.amountCents)),
      '。' + summary,
      current.budget?.state !== 'held' ? '' : !agree ? '将释放本单占用的项目经费。' : outcome.finalStage
        ? '归档时将把已占用的项目经费转为实际支出。' : '项目经费继续占用。',
    ]),
    '确认' + action + '此单？',
    { confirmButtonText: '确认' + action, cancelButtonText: '取消', type: agree ? 'info' : 'warning', autofocus: false },
  ).catch(() => false)
}
async function decide(decision: Decision, next = false) {
  const current = detail.value
  const agree = decision === 'approved'
  if (!current || confirming.value) return
  const canSubmit = () => current === detail.value && open.value && mayDecide(current) && !busy.value && !adding.value && !switching.value
    && !returnState.value.editing && (!agree || !approvalBlocked.value) && (!next || canNext.value)
  if (!canSubmit()) return
  const body = decisionBody(current.stage, decision, returnState.value.active ? returnState.value.text : opinion.value)
  if (!body) {
    opinionError.value = '退回时请填写原因，审批意见最多 500 字。'
    return
  }
  const order=matches.value.map(c=>c.id)
  confirming.value = true
  try {
    if (!await confirmDecision(current, agree) || !canSubmit()) return
  } finally { confirming.value = false }
  saving.value = true
  opinionError.value = ''
  try {
    const saved = await request<Claim>('claims/' + current.id + '/decisions', { ...body, version: current.flow?.version })
    if (destroyed || current !== detail.value) return
    if (saved.id !== current.id || saved.claimNo !== current.claimNo || saved.revision !== current.revision) {
      throw new ApiError('审批结果未确认，请从已办记录核对。',true)
    }
    receipt.value={no:saved.claimNo,result:claimReceipt(saved,approvalPath,decision)}
    continuation.value={id:current.id,claimNo:current.claimNo,order}
    ElMessage.success(props.quick ? receipt.value.result.title + ' · ' + receipt.value.result.next
      : saved.state === 'archived' ? '终审通过，已自动归档 ' + (saved.archiveNo ?? '')
      : !agree ? '已退回经办人。' : saved.stage === current.stage ? '已同意，等待本环节其他人签署。' : '已同意，转交下一节点。')
    open.value = false
    emit('decided',{...receipt.value,id:current.id})
    if (!props.quick && animateRows()) {
      // Only fade a decision acknowledged by the server, never a cancelled or failed one.
      leaving.value=current.id
      await new Promise(resolve=>window.setTimeout(resolve,150))
    }
    leaving.value=undefined
    const updated=await refresh()
    const candidate=following.value
    if (next && updated && !destroyed && !open.value && candidate && mayDecide(candidate)) await show(candidate)
  } catch (err) {
    // 网络中断时不重复提交。重新读取服务端状态供用户核对。
    if (err instanceof ApiError && (err.status === 409 || err.status === 403 || err.disconnected)) {
      detail.value = undefined
      detailError.value = errorText(err) + ' 请关闭详情并刷新列表，核对当前状态。'
      if (props.quick) emit('stale')
      else await refresh()
    } else opinionError.value = errorText(err)
  } finally { saving.value = false }
}
</script>

<template>
  <template v-if="!quick">
  <ReviewBoard v-if="pending" ref="board" :user="user" :board="queue?.board" :total="count"
    :claims="currentRows" :briefs="summaries"
    :total-cents="queue?.totalCents ?? '0'" :busy="batching || loading" :loading="loading"
    @filter="filterBoard" @open="inspect" @retry="refresh" />
  <div v-if="pending && receipt" class="last-result" :class="{returned:receipt.result.warn}" id="decision-result" role="status">
    <div><b>{{ receipt.result.title }} · {{ receipt.no }}</b>　{{ receipt.result.next }}
      <div v-if="receipt.result.note">{{ receipt.result.note }}</div>
    </div>
    <button v-if="following" class="text-link" id="result-next" :disabled="!!busy" @click="inspect(following.id)">继续审批 · {{following.claimNo}}</button>
    <button class="text-link" @click="receipt=undefined">收起</button>
  </div>
  <section class="panel data-panel">
    <div class="panel-title">
      <h2>{{ headings[scope] }}<small>{{ count }} 笔</small></h2>
      <div class="row-actions">
        <button v-if="pending" type="button" id="review-density" class="mode" :aria-pressed="compact" @click="compact=!compact">{{compact?'紧凑列表':'标准列表'}}</button>
        <button v-if="workspace" type="button" id="review-pro" class="mode" :aria-pressed="professional" @click="professional=!professional">专业审核</button>
        <span v-if="pending && rows.length" class="hint batch-hint">勾选本页单据可批量办理 · 会签、加签逐笔处理</span>
        <button class="text-link" :disabled="loading || batching" @click="refresh"><RefreshCw :size="15" :class="{ spin: loading }" />刷新</button>
        <label v-if="showExport && volumes>1" class="volume">第
          <input v-model.number="batch" aria-label="导出卷号" type="number" min="1" :max="volumes" :disabled="exporting || loading" />
          / {{ volumes }} 卷
        </label>
        <ElButton v-if="showExport" id="archive-export" type="primary" :disabled="!canExport"
          :loading="exporting" :title="volumes>1?'导出当前卷的筛选结果':'导出所有页的筛选结果'" @click="exportMatches">
          <FileSpreadsheet v-if="!exporting" :size="16" />导出 Excel（{{ validVolume ? volumeEnd-volumeStart+1 : 0 }} 笔）
        </ElButton>
      </div>
    </div>
    <div class="filters">
      <label class="search-box"><Search :size="16" /><input id="claim-search" v-model="filters.keyword" type="search"
        :maxlength="paged || pending ? 120 : undefined" placeholder="单号、标题、经办人或部门" aria-label="搜索报账单" /></label>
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
      <button class="text-link" @click="Object.assign(filters, initial);board?.reset()">清空筛选</button>
    </div>
    <ReviewBatch v-if="pending" :selected="selected" :actor="user.id" :briefs="summaries"
      :disabled="open || loading || batching" @clear="votes=[]" @lock="batching=$event" @complete="refreshAfterBatch" @inspect="inspect" />
    <p v-if="showExport && volumes>1" class="export-warning">
      每卷最多 {{ exportLimit }} 笔，按归档时间从新到旧排列。
      <span v-if="validVolume">当前卷含第 {{ volumeStart }} 至 {{ volumeEnd }} 笔，修改卷号可导出其余记录。</span>
      <span v-else class="warn">请填写 1 至 {{ volumes }} 的整数。</span>
    </p>
    <p v-if="failure" class="error result-placeholder" role="alert">{{ failure }}</p>
    <p v-else-if="loading" class="result-placeholder">正在读取单据…</p>
    <p v-else-if="filters.end && filters.start > filters.end" class="error result-placeholder">结束日期不能早于起始日期。</p>
    <div v-else-if="!rows.length" class="empty">
      <Inbox :size="42" /><h3>{{ items.length || ((paged || pending) && Object.values(filters).some(Boolean)) || (pending && (boardFilter.department || boardFilter.tag!=='all')) ? '没有符合筛选条件的单据' : '暂无' + headings[scope] }}</h3>
      <p v-if="scope === 'mine' && !items.length">从报账草稿或微信小程序提交后，可在这里查看进度。</p>
    </div>
    <template v-else>
      <div ref="tableScroll" class="grid-scroll">
        <table class="office-table" :class="{dense:compact}">
          <thead><tr><th><label v-if="pending" class="choose"><input type="checkbox" id="batch-page" aria-label="选择本页可批量办理的单人主审"
            :disabled="batching || !candidates.length" :checked="canSelectAll" :indeterminate="!!selected.length && !canSelectAll"
            @change="votes=canSelectAll?[]:candidates.map(c=>c.id)" /></label>报账单</th><th>经办人</th><th>类型</th><th class="money">金额（元）</th>
            <th>{{ archive ? '归档编号' : '当前状态' }}</th><th>{{ archive ? '归档时间' : '提交时间' }}</th><th>操作</th></tr></thead>
          <TransitionGroup tag="tbody" name="queue" :css="animateRows()" @before-leave="retire">
            <tr v-for="item in rows" :key="item.id" :data-claim-id="item.id" :inert="leaving===item.id" :class="{retiring:leaving===item.id}">
              <td><div class="subject">
                <label v-if="pending" class="choose" :title="candidates.some(c=>c.id===item.id)?'加入批量办理':'会签、加签请单独办理'">
                  <input type="checkbox" :id="'batch-pick-'+item.id" v-model="votes" :value="item.id" :aria-label="'选择'+item.claimNo" :disabled="batching || !candidates.some(c=>c.id===item.id)" />
                </label>
                <div><strong>{{ item.title }}</strong><small>{{ item.claimNo }} · 第 {{ item.revision }} 版</small></div>
              </div></td>
              <td>{{ item.submitterName }}<small>{{ item.unitName }}</small></td>
              <td>{{ categories[item.category] }}</td>
              <td class="money">{{ formatAmount(item.amountCents) }}</td>
              <td><template v-if="archive">{{ item.archiveNo }}</template>
                <span v-else class="tag" :class="item.state">{{ stateLabel(item) }}</span>
                <small v-if="pending" class="flag" :class="flags.get(item.id)?.tone">{{ flags.get(item.id)?.text }}</small>
              </td>
              <td>{{ localTime(archive && item.archivedAt ? item.archivedAt : item.createdAt) }}</td>
              <td><button class="action-link claim-open" :disabled="batching" @click="show(item)">{{ mayDecide(item) ? '审批' : scope === 'mine' && item.state === 'archived' ? '详情与付款进度' : '详情' }}</button></td>
            </tr>
          </TransitionGroup>
        </table>
      </div>
      <div class="table-footer">
        <span>筛选合计　<strong>¥ {{ amountText }}</strong></span>
        <div v-if="count > pageSize" class="row-actions ledger-pages">
          <button class="icon-link" aria-label="上一页" :disabled="page === 1" @click="turnPage(-1)"><ArrowLeft /></button>
          <span>{{ page }} / {{ lastPage }}</span>
          <button class="icon-link" aria-label="下一页" :disabled="page * pageSize >= count" @click="turnPage(1)"><ArrowRight /></button>
          <form v-if="paged && lastPage>2" class="jump-page" @submit.prevent="jumpToPage">
            <input id="ledger-page" v-model="jumpValue" inputmode="numeric" maxlength="10"
              aria-label="跳转到指定页" placeholder="页码" />
            <button type="submit" class="text-link" :disabled="!jumpValue.trim()">跳转</button>
          </form>
        </div>
      </div>
    </template>
  </section>

  </template>
  <ElDrawer v-model="open" :class="{'review-workspace':workspace}" :size="professional ? '100%' : hasContracts || mayReview(user) ? 'min(1140px, 100%)' : 'min(650px, 100%)'" title="报账详情" :close-on-click-modal="false"
    :before-close="closeDetails"
    :close-on-press-escape="!busy && !confirming" :show-close="!busy" destroy-on-close @closed="drawerClosed">
    <template v-if="quick" #header="{ titleId, titleClass }">
      <span :id="titleId" :class="titleClass">报账审批</span>
      <button v-if="detail && mayDecide(detail)" id="quick-opinion" class="action-link"
        :disabled="busy || confirming" @click="focusOpinion">填写审批意见</button>
    </template>
    <template v-else-if="workspace" #header="{ titleId, titleClass }">
      <div class="review-head">
        <span :id="titleId" :class="titleClass">财务审核</span>
        <button class="mode" id="review-layout" :aria-pressed="professional" @click="professional=!professional">专业模式</button>
        <template v-if="queued">
          <button class="mode" id="prev-claim" title="Alt + ↑" :disabled="navigating||!canMove(-1)" @click="moveTo(undefined,-1)">上一笔</button>
          <small v-if="indexInPage>=0">{{ (page-1)*pageSize+indexInPage+1 }} / {{count}}</small>
          <button class="mode" id="next-claim" title="Alt + ↓" :disabled="navigating||!canMove(1)" @click="moveTo(undefined,1)">下一笔</button>
          <button class="mode" title="Alt + [" :disabled="navigating||!targets.length" @click="cycleRisk(-1)">上个风险</button>
          <button class="mode" title="Alt + ]" id="next-risk" :disabled="navigating||!targets.length" @click="cycleRisk(1)">下个风险 · {{targets.length}}</button>
          <button class="mode" id="review-source" title="Alt + O" :disabled="navigating" @click="original">查看原文</button>
          <small aria-live="polite" class="risk-info" v-if="activeRisk">{{activeRisk.title}} · {{activeRisk.text}}</small>
        </template>
      </div>
    </template>
    <p v-if="detailError" :id="quick ? 'quick-error' : undefined" class="error" role="alert">{{ detailError }}</p>
    <p v-else-if="!detail" role="status">正在读取详情…</p>
    <div v-else ref="detailPane" :class="{'pro-layout':professional}" class="claim-detail" :inert="switching && loading" :tabindex="workspace?-1:undefined">
      <div v-if="professional" role="navigation" class="queue-nav" aria-label="本页待审单据">
        <b>本页待审 · {{currentRows.length}}</b>
        <p>Alt + ↑ ↓ 切单 · Alt + [ ] 风险<br />Alt + O 查看原文</p>
        <button v-for="c in currentRows" :key="c.id" type="button" :data-queue="c.id"
          :aria-current="c.id===detail.id" :disabled="navigating" @click="moveTo(c)">
          <strong>{{c.submitterName}} · ¥{{formatAmount(c.amountCents)}}</strong>
          <span>{{c.title}}</span>
          <small>{{c.claimNo}} · {{flags.get(c.id)?.text}}</small>
        </button>
      </div>
      <div class="review-dossier">
      <div class="claim-summary">
        <span class="tag" :class="detail.state">{{ stateLabel(detail) }}</span>
        <h2>{{ detail.title }}</h2>
        <p>{{ detail.claimNo }} · 第 {{ detail.revision }} 版 · {{ categories[detail.category] }}</p>
        <strong>¥ {{ formatAmount(detail.amountCents) }}</strong>
      </div>
      <details v-if="detail.submitterId===user.id && user.roles.includes('teacher')" class="journey" :key="'journey-'+detail.id">
        <summary>申请进度 · {{claimJourney(detail,approvalPath, localTime).at(-1)?.title}}</summary>
        <div v-for="(item,i) in claimJourney(detail,approvalPath,localTime)" :key="i" class="event" :class="{returned:item.warn}">
          <b>{{item.title}}</b><span>{{item.text}}</span>
        </div>
      </details>
      <ClaimPayment v-if="open && canViewClaimPayment(detail, user)" :key="'payment-'+user.id+'-'+detail.id" :claim-id="detail.id" :amount-cents="detail.amountCents" />
      <ArchiveDocuments v-if="open && detail.state==='archived' && detail.archiveNo" :key="'doc-'+user.id+'-'+detail.id" :claim="detail" :finance="mayReview(user)" />
      <ApprovalBrief v-if="open" :key="'brief-'+user.id+'-'+detail.id" ref="brief" :claim="detail"
        :finance="mayReview(user)" :contract="!!hasContracts" @jump="jump" @update="updateLights" />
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
      <div ref="stack" class="review-stack">
      <div v-if="open && mayReview(user)" class="review-panel" data-panel="joint" :style="{order:panelOrder('joint')}">
        <button v-if="mayReview(user) && panel('joint')?.tone === 'green'" class="checked-panel" :aria-expanded="!folded('joint')" @click="expanded.joint = folded('joint')">
          联合审核 · {{ panel('joint')?.text }} <span>{{ folded('joint') ? '展开' : '收起' }}</span>
        </button>
        <div v-show="!folded('joint')">
      <JointReview ref="joint" :key="'joint/' + user.id + '/' + detail.id + '/' + detail.revision"
        :claim="detail" :assigned="financialStage" :saving="saving || !!contracts?.submitting || !!finance?.submitting" :editing="!!finance?.editing" />
        </div>
      </div>
      <div v-if="open && hasContracts" class="review-panel" data-panel="contract" :style="{order:panelOrder('contract')}">
        <button v-if="mayReview(user) && panel('contract')?.tone === 'green'" class="checked-panel" :aria-expanded="!folded('contract')" @click="expanded.contract = folded('contract')">
          合同复核 · {{ panel('contract')?.text }} <span>{{ folded('contract') ? '展开' : '收起' }}</span>
        </button>
        <div v-show="!folded('contract')">
      <ContractReview ref="contracts" :key="'contract/' + user.id + '/' + detail.id + '/' + detail.revision"
        :own="detail.submitterId === user.id"
        :claim="detail" :finance="mayReview(user)" :assigned="financialStage" :saving="saving || !!joint?.submitting" @changed="refreshReviews"
        :downloading="downloading" @download="download" />
        </div>
      </div>
      <div v-if="open && mayReview(user)" class="review-panel" data-panel="voucher" :style="{order:panelOrder('voucher')}">
        <button v-if="mayReview(user) && panel('voucher')?.tone === 'green'" class="checked-panel" :aria-expanded="!folded('voucher')" @click="expanded.voucher = folded('voucher')">
          票据与签收核验 · {{ panel('voucher')?.text }} <span>{{ folded('voucher') ? '展开' : '收起' }}</span>
        </button>
        <div v-show="!folded('voucher')">
      <FinanceReview ref="finance" :assigned="financialStage" :saving="saving || !!joint?.submitting" @changed="refreshReviews"
        :key="user.id + '/' + detail.id + '/' + detail.revision"
        :claim="detail" :downloading="downloading" :contract-download="contracts?.canOpen" @download="download" />
        </div>
      </div>
      <div v-if="open && mayReview(user)" class="review-panel" data-panel="clearance" :style="{order:panelOrder('clearance')}">
        <button v-if="mayReview(user) && panel('clearance')?.tone === 'green'" class="checked-panel" :aria-expanded="!folded('clearance')" @click="expanded.clearance = folded('clearance')">
          财务处置 · {{ panel('clearance')?.text }} <span>{{ folded('clearance') ? '展开' : '收起' }}</span>
        </button>
        <div v-show="!folded('clearance')">
      <FinanceClearance ref="clearance" :key="'checks/' + user.id + '/' + detail.id"
        :claim="detail" :saving="!!busy || !!finance?.editing" @download="download" @changed="expanded.clearance = true; brief?.reload()" />
        </div>
      </div>
      </div>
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
      <ClaimFlow v-if="open && detail.flow" :key="detail.id + '/' + detail.flow.version" :claim="detail"
        :editable="mayDecide(detail)" :disabled="!!busy || !!finance?.editing"
        @editing="adding = $event" @add="addSigner" />
      <h3>审批记录</h3>
      <p v-if="!detail.records.length">尚无审批记录。</p>
      <ol class="records">
        <li v-for="(record, index) in detail.records" :key="index">
          <div><span class="tag" :class="record.decision">{{ record.decision === 'approved' ? '已同意' : '已退回' }}</span>
            第 {{ record.revision }} 版 · {{ signLabel(approvalPath[record.stage - 1], record.kind) }}　{{ record.actorName }}
            <time>{{ localTime(record.decidedAt) }}</time>
          </div>
          <p class="multiline">{{ record.opinion || '未填写意见' }}</p>
        </li>
      </ol>
      </div>
      <div v-if="mayDecide(detail)" class="decision">
        <template v-if="professional">
          <h3>审核结论</h3>
          <strong>{{detail.submitterName}} · ¥{{formatAmount(detail.amountCents)}}</strong>
          <p>{{detail.title}} · {{detail.claimNo}}</p>
          <button v-if="detail.revision>1" id="review-corrections" class="action-link"
            @click="revealSection(detailPane?.querySelector('.revisions'))">第 {{detail.revision}} 版 · 查看补正前后</button>
          <p v-if="detail.budget">{{detail.budget.projectName}} · {{detail.budget.warning?'预算预警':'未触发预算预警'}}</p>
          <button class="signal" v-for="light in lights" :key="light.key+light.title" :class="light.tone" @click="jump(light.key)">
            <b>{{light.title}}</b> {{light.text}}
          </button>
        </template>
        <label for="opinion">审批意见</label>
        <div class="approval-phrases"><button v-for="text in phrases" :key="text" :disabled="busy" @click="usePhrase(text)">{{ text }}</button></div>
        <textarea id="opinion" ref="opinionBox" v-model="opinion" rows="3" maxlength="500" :disabled="saving"
          placeholder="退回时请说明原因，最多 500 字" @input="opinionError = ''"></textarea>
        <ReturnComposer v-if="financialStage" :key="detail.id+'-'+detail.revision" :claim="detail"
          :disabled="!!busy || adding" :opinion="opinion" :finance="finance?.result" :contracts="contracts?.report"
          @change="returnState=$event" />
        <p v-if="opinionError" class="error" role="alert">{{ opinionError }}</p>
        <p v-if="adding" class="warn">请先完成或取消加签。</p>
        <p v-else-if="agreement" :class="agreement.archive ? 'warn' : 'hint'">{{ agreement.message }}</p>
        <p v-if="lateBlock" class="warn">{{ lateNotice }}</p>
        <p v-if="waitingForBrief" class="hint">同意前请先核对审批摘要。若摘要加载失败，请刷新摘要。</p>
        <p v-if="needsReview" class="warn" id="contract-required">
          请完成本版所有合同复核后再同意。材料不足时可填写原因退回。
          <button class="action-link" @click="contracts?.jump()">前往合同复核</button>
        </p>
        <p v-if="clearance?.blocked" class="warn">
          正式制度要求先核对签收单和重要异常，或填写原因退回补件。
          <button class="action-link" @click="clearance?.jump()">前往财务处置</button>
        </p>
        <div class="actions">
          <ElButton id="approve" type="primary" :disabled="busy || adding || returnState.editing || approvalBlocked" @click="decide('approved')">
            <CheckCheck v-if="agreement?.archive" :size="17" /><Check v-else :size="17" />同意
          </ElButton>
          <ElButton v-if="canNext" id="approve-next" :disabled="busy || adding" @click="decide('approved',true)">同意并打开下一笔</ElButton>
          <ElButton id="reject" :disabled="busy || adding || returnState.editing" @click="decide('rejected')"><Undo2 :size="17" />退回</ElButton>
        </div>
      </div>
    </div>
  </ElDrawer>
</template>

<style scoped>
.claim-detail[tabindex="-1"]:focus {outline:none}
.mode { padding:7px 11px; line-height:1.35; background:white; color:#33554f; border:1px solid #d6e5df; border-radius:7px; font-size:13px; white-space:nowrap }
.mode:disabled { color:#70837f; cursor:not-allowed }
.mode:hover:not(:disabled) { color:var(--teal); border-color:var(--teal) }
.mode[aria-pressed=true] { color:#006659; background:#e5f6f0; border-color:#9dcec4 }
.office-table.dense :is(th,td) {padding-block:7px}
.office-table.dense td strong {font-size:13px}
.office-table.dense small {margin-top:2px}
.review-head { display:flex; align-items:center; gap:6px; flex-wrap:wrap; min-width:0; flex:1; padding-right:8px }
.review-head span { flex:none }
.review-head small { color:#506e66; font-size:13px }
.risk-info { overflow-wrap:anywhere }
.queue-nav { font-size:13px }
.queue-nav p { font-size:12px; color:var(--muted); margin:6px 0 12px }
.queue-nav button { background:transparent; display:grid; width:100%; gap:4px; border-bottom:1px solid var(--line); padding:11px; text-align:left; line-height:1.5; color:inherit; overflow-wrap:anywhere }
.queue-nav small { color:#526c65; font-size:12px }
.queue-nav button[aria-current=true],.queue-nav button:hover { background:#ebf8f5; color:#005f54; border-radius:8px }
.queue-nav button[aria-current=true] { box-shadow:inset 3px 0 var(--teal) }
.pro-layout .decision h3 { margin:0 0 12px }
.pro-layout .decision p { margin:6px 0; line-height:1.55; color:#516864; font-size:13px }
.pro-layout .decision .error,.pro-layout .decision .warn { color:#a73f21 }
.pro-layout .decision label { margin-top:14px }
.pro-layout .decision .actions {display:flex;flex-wrap:wrap;gap:6px}
.pro-layout .actions :deep(.el-button) { margin:0 }
.signal { background:#f1f4f4; display:block; width:100%; text-align:left; font-size:13px; color:inherit; padding:8px; line-height:1.5; margin:4px 0; border-radius:6px }
.signal b {margin-right:6px}
.signal.green { background:#edf8f3; color:#126856 }
.signal.red,.signal.amber {background:#fff1e6;color:#9b4518}
.signal:hover {text-decoration:underline}
@media(min-width:1160px) {
  .pro-layout {display:grid;grid-template-columns:clamp(186px,15vw,256px) minmax(0,1fr) clamp(245px,20vw,330px);gap:16px;height:100%;min-height:0}
  .pro-layout > :is(.queue-nav,.review-dossier,.decision) {overflow:auto;min-width:0;min-height:0;overscroll-behavior:contain;scrollbar-gutter:stable}
  .pro-layout .decision {margin:0;border-top:none;padding:0 0 0 14px;border-left:1px solid var(--line)}
  .pro-layout .review-dossier {padding-right:8px}
}
@media(max-width:1159px) {
  .queue-nav { display:flex; overflow:auto; gap:6px; padding-bottom:6px; margin-bottom:10px }
  .queue-nav > b,.queue-nav > p {display:none}
  .queue-nav button { flex:0 0 180px; padding:8px }
}
@media(max-width:820px) {
  .review-head {display:grid;grid-template-columns:repeat(3,auto);gap:4px}
  .review-head span,.review-head .risk-info { grid-column:1/-1 }
  .review-head button {padding:6px}
  .review-head small:not(.risk-info) {display:none}
}

.journey { margin:14px 0 0; color:var(--teal); font-size:14px; overflow-wrap:anywhere }
.journey summary { cursor:pointer; font-weight:600; padding:8px 0 }
.journey .event { display:flex; gap:5px 12px; flex-wrap:wrap; justify-content:space-between; padding:8px 12px; margin-left:6px; border-left:2px solid #99d8c6 }
.journey .event.returned { border-color:#c94f2a; color:#a34224 }
.journey .event span { color:var(--muted); font-size:13px }

@media(prefers-reduced-motion:no-preference){
  .retiring{opacity:0;transform:translateX(-8px);transition:opacity .14s ease-out,transform .14s ease-out}
}
#result-next{max-width:100%;overflow-wrap:anywhere}
.volume{display:flex;align-items:center;gap:6px;font-size:14px}
.volume input{width:76px;border:1px solid var(--line);border-radius:8px;padding:7px;background:white;font:inherit;color:inherit}
.ledger-pages {flex-wrap:wrap}
.jump-page {display:flex;align-items:center;gap:8px}
.jump-page input {width:71px;border:1px solid var(--line);border-radius:8px;padding:7px;text-align:center;font:inherit;color:inherit}
.subject, .last-result {display:flex;align-items:center}
.choose {display:inline-flex;vertical-align:middle;margin-right:12px}
.choose input {accent-color:#007368;width:16px;height:16px;cursor:pointer;margin:0}
.choose input:disabled {cursor:not-allowed}
tr:has(.choose input:checked){background:#eef8f5}
.office-table .flag {max-width:190px;white-space:normal;line-height:1.4;background:transparent}
.batch-hint {font-size:12px;font-weight:400}
.last-result>div {flex:1}
@media(max-width:820px){.batch-hint{display:none}.last-result{flex-wrap:wrap}}
.flag.green,.last-result {color:#006755}
.flag.red {color:#b22b33}
.flag.amber,.last-result.returned {color:#934517}
.last-result {margin-bottom:14px;gap:14px;justify-content:space-between;line-height:1.7;overflow-wrap:anywhere;font-size:14px;background:#e4f5f0;padding:14px 18px;border-radius:12px}
.last-result.returned {background:#fff4e3;white-space:pre-line}
.last-result button {flex-shrink:0}
.review-stack { display:flex; flex-direction:column; }
.review-panel { min-width:0; scroll-margin-top:15px; }
.checked-panel { margin:12px 0 0; padding:12px 16px; width:100%; background:#eaf6f1; color:#086b59; border-radius:7px; text-align:left; }
.checked-panel span { float:right; }
.approval-phrases { display:flex; gap:8px; flex-wrap:wrap; margin-top:12px; }
.approval-phrases button { background:#eef6f5; color:#006357; border-radius:6px; padding:8px 12px; font-size:13px; }
.approval-phrases button:hover { background:#d6efea; }
</style>
