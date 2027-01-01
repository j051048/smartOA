<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { onHide, onPullDownRefresh, onShow, onUnload } from '@dcloudio/uni-app'
import * as api from '@/api'
import { archiveLookup, archivePath, emptyArchives, type ArchiveRow, type ArchivePage } from '../../../../shared/archive-query'
import { claimPage, ledgerPage } from '../../../../shared/claim-navigation'
import { expandClaims, type SearchBatch } from '../../../../shared/desk-query'
import { currentUser, errorText, getWorkbench, listClaims, requireUser } from '@/api'
import { categoryLabels, formatCents } from '@/domain'
import { availableScopes, canReview, localTime, statusText, type Claim, type Scope } from '@/office'
import { consumeFilter, openDetail, openSchedule, type Filter } from '@/routing'
import { getModules } from '@/school-modules'
import { deskCatalog, foodAccess, quickServices, type DeskCatalog } from '@/desk-services'
import { chinaDay, matches, mine, priorityTasks, type Entry, type Workbench } from '@/workbench'
import { isInProgress } from '../../../../shared/desk-progress'
import { todoOrderSync, timeGuide, type TodoOrder } from '../../../../shared/desk-sync'
import { priorityChoices, priorityGuide, type Priority } from '../../../../shared/desk-priority'
import DeskEntry from '@/components/DeskEntry.vue'
import DeskServices from '@/components/DeskServices.vue'
import { updateBadge, refreshBadge } from '@/deskBadge'
import { batchHistory, group, groups, mergeResults, sources } from './search'

type ListScope = Scope | 'todo' | 'search'
const tabs = ref<{ scope: ListScope; label: string }[]>([])
const scope = ref<ListScope>('todo')
const applicationFilter = ref<'all' | 'progress' | 'rejected'>('all')
const rows = ref<(Claim|ArchiveRow)[]>([])
const paged=computed(()=>scope.value==='archive'||scope.value==='processed')
const archiveSize=20
const page=ref(1)
const recordCount=ref(0)
const lastPage=computed(()=>Math.ceil(recordCount.value/archiveSize))
const jumpValue=ref('')
const lastViewed=ref(0)
let snapshot=0
let previous:ArchivePage|undefined
let abortPage:(()=>void)|undefined
function cancelPage() {
  abortPage?.()
  abortPage=undefined
  previous=undefined
}
function resetPage() {
  cancelPage()
  page.value=1
  jumpValue.value=''
  lastViewed.value=recordCount.value=snapshot=0
}
let debounce:ReturnType<typeof setTimeout>|undefined
const order=ref<TodoOrder>('smart')
const switchingOrder=ref(false)
const orderSync=todoOrderSync(api.request,true,()=>currentUser()?.id,order)
async function changeOrder(){
  if(switchingOrder.value || currentUser()?.id!==owner)return
  switchingOrder.value=true
  try{
    const message=await orderSync.change()
    if(message && currentUser()?.id===owner)uni.showToast({title:message,icon:'none'})
  }finally{switchingOrder.value=false}
}
const entries = computed<(Entry & { priority?: Priority })[]>(()=>!preview.value || scope.value==='search'
  ? [] : scope.value==='mine' ? mine(preview.value) : priorityTasks(preview.value,order.value))
const priority = ref<Priority>('')
const explain = ref(false)
const catalog = shallowRef<DeskCatalog>()
const search = ref('')
const focus = ref(false)
const error = ref('')
const busy = ref(false)
const teacher = ref(false)
const food = ref(false)
const allowFeedback = ref(false)
const canBook = ref(false)
let sequence = 0, owner = 0
let jobs: ReturnType<typeof sources> = []
const preview=shallowRef<Workbench>()
const batch=shallowRef<SearchBatch>()
let searchDelay:ReturnType<typeof setTimeout>|undefined
let abortHistory:(()=>void)|undefined, abortArchive:(()=>void)|undefined
let searchSequence=0
const phase = ref<'idle'|'loading'|'ready'|'partial'>('idle')
const failures = ref<string[]>([])
const category = ref<keyof typeof groups | ''>('')
const limit = ref(25)
const history = shallowRef<Entry[]>([])
const archive = shallowRef(emptyArchives<Entry>())
const lookup = archiveLookup<Entry>(state=>{ archive.value=state })
const status = computed(()=>phase.value==='loading'||archive.value.loading?'loading':archive.value.failed?'partial':phase.value)
const combined = computed(() => {
  if(scope.value!=='search'||!preview.value)return []
  const data=expandClaims(preview.value,batch.value)
  return mergeResults(priorityTasks(data), mine(data), history.value.concat(archive.value.rows))
})
const choices = computed(() => {
  const kinds=new Set(combined.value.map(group))
  for(const job of jobs)kinds.add(job.kind)
  return [...kinds].map(key => ({ key,title:groups[key] }))
})
const hits = computed(() => search.value.trim() || category.value
  ? combined.value.filter(row => (!category.value || category.value === group(row)) && matches(row, search.value)) : [])
const shortcuts = computed(() => {
  if (scope.value !== 'search' || category.value || !catalog.value) return
  const favorites = quickServices(catalog.value, search.value)
  if (favorites.length) return { favorites, sections: [] }
})
const shown = computed(() => hits.value.slice(0,limit.value))
const visible = computed(() => paged.value ? recordCount.value : scope.value === 'search' ? hits.value.length : unified.value ? results.value.length : filtered.value.length)

function cancelHistory() {
  ++searchSequence
  clearTimeout(searchDelay)
  abortHistory?.()
  abortHistory=undefined
  history.value=[]
  batch.value=undefined
  phase.value='idle'
  failures.value=[]
}
function supplement() {
  cancelHistory()
  if (scope.value !== 'search' || busy.value || error.value || phase.value !== 'idle' ||
      !(search.value.trim() || category.value) || !jobs.length) return
  const id = sequence, query=searchSequence
  phase.value = 'loading'
  const live=()=>query===searchSequence && id===sequence && currentUser()?.id===owner
  searchDelay=setTimeout(async()=>{
    const data=await batchHistory(jobs,search.value,category.value,
      path=>api.request(path,undefined,true,undefined,cancel=>{abortHistory=cancel}),live)
    if (!data || !live()) return
    abortHistory=undefined
    batch.value=data.batch
    history.value = data.entries
    failures.value = data.failures
    phase.value = data.failures.length ? 'partial' : 'ready'
  },180)
}
watch([search,category], () => { limit.value = 25; void supplement() })

watch([scope,search,category,busy,error],()=>{
  abortArchive?.()
  abortArchive=undefined
  const enabled=scope.value==='search' && !busy.value && !error.value && (search.value.trim() || category.value)
    && (!category.value || category.value==='claim')
  lookup.schedule(enabled?jobs.find(j=>j.archive)?.archive:undefined,search.value)
})
function clearRows() {
  cancelPage()
  cancelHistory()
  abortArchive?.()
  abortArchive=undefined
  lookup.schedule()
  rows.value = []
  catalog.value = undefined
  jobs = []; preview.value=undefined
}
function hide() {
  clearTimeout(debounce)
  ++sequence
  clearRows()
}
onHide(hide)
onUnload(hide)

const unified = computed(() => scope.value === 'todo' || scope.value === 'mine')
const matched = computed(() => entries.value.filter(row => {
  if (applicationFilter.value === 'progress' && !isInProgress(row.kind, row.item)) return false
  if (applicationFilter.value === 'rejected' && !(row.kind === 'mine' && row.item.canResubmit)) return false
  return matches(row, search.value)
}))
const priorities = computed(() => priorityChoices(matched.value))
const results = computed(() => scope.value === 'todo' && priority.value
  ? matched.value.filter(row => row.priority === priority.value) : matched.value)
watch(search, () => { priority.value = '' })
const filtered = computed(() => {
  if(paged.value)return rows.value
  const q = search.value.trim().toLowerCase()
  return rows.value.filter(c => !q || [c.title, c.claimNo, c.submitterName, c.archiveNo].some(text => text?.toLowerCase().includes(q)))
})
const hasReturns = computed(() => entries.value.some(row => row.kind === 'mine' && row.item.canResubmit))

function selectFilter(requested: Filter) {
  resetPage()
  search.value = ''
  category.value = ''
  priority.value = ''
  explain.value = false
  applicationFilter.value = requested === 'rejected' || requested === 'progress' ? requested : 'all'
  const target = requested === 'rejected' || requested === 'progress' ? 'mine' : requested
  scope.value = tabs.value.some(tab => tab.scope === target) ? target : 'todo'
}
function change(scopeValue: Filter) {
  if (scopeValue === scope.value) return
  selectFilter(scopeValue)
  void refresh()
}

watch(search,()=>{
  if(!paged.value)return
  clearTimeout(debounce)
  ++sequence
  resetPage()
  busy.value=true
  error.value=''
  rows.value=[]
  debounce=setTimeout(()=>void refresh(),240)
},{flush:'sync'})
async function readArchive(target:number,cutoff=0,restore=0) {
  const id=++sequence
  const live=()=>id===sequence && currentUser()?.id===owner
  abortPage?.()
  busy.value=true
  error.value=''
  try {
    const result=await ledgerPage(target,archiveSize,cutoff,recordCount.value,(index,stamp)=>
      api.request<ArchivePage>('/'+archivePath(index,archiveSize,{keyword:search.value},stamp,false,scope.value==='processed',previous),
        undefined,true,undefined,cancel=>{abortPage=cancel}),live)
    if(!result || !live())return
    previous=result
    rows.value=result.items
    page.value=result.page
    snapshot=result.snapshot
    recordCount.value=result.total
    jumpValue.value=''
    lastViewed.value=restore && result.items.some(row=>row.id===restore) ? restore : 0
    if(cutoff) {
      await nextTick()
      if (!live()) return
      if (lastViewed.value) uni.pageScrollTo({selector:'#ledger-row-'+lastViewed.value,duration:0})
      else uni.pageScrollTo({scrollTop:0,duration:0})
    }
  } catch(e) {
    if(live()){
      rows.value=[]
      previous=undefined
      lastViewed.value=0
      error.value=errorText(e)
    }
  } finally {
    if(id===sequence){ busy.value=false; abortPage=undefined }
  }
}
function inspect(id:number) {
  if (busy.value) return
  if (paged.value) lastViewed.value=id
  openDetail(id)
}
function jumpToPage() {
  if(!paged.value || busy.value || !jumpValue.value.trim())return
  const target=claimPage(jumpValue.value,recordCount.value,archiveSize)
  if(!target) {
    uni.showToast({title:'请填写 1 至 '+lastPage.value+' 的整数页码',icon:'none'})
    return
  }
  jumpValue.value=''
  if(target!==page.value)void readArchive(target,snapshot)
}
function turnPage(delta:number){
  if(!busy.value && paged.value)void readArchive(page.value+delta,snapshot)
}
async function refresh(restore=0) {
  clearTimeout(debounce)
  if (!tabs.value.length) return
  const id = ++sequence
  const user = requireUser()
  if (!user || user.id !== owner) return
  busy.value = true
  error.value = ''
  clearRows()
  try {
    if (scope.value === 'todo' || scope.value === 'mine' || scope.value === 'search') {
      const [desk,config] = await Promise.all([scope.value==='search'
        ? api.request<Workbench>('/workbench?view=home') : getWorkbench(),getModules()])
      if (id !== sequence || currentUser()?.id !== owner) return
      allowFeedback.value = config.food
      if (scope.value === 'search') {
        preview.value=desk
        catalog.value = deskCatalog(user, config)
        jobs = sources(user, config, desk.today, {
          ...api,
          listArchived:(page,size,text,snapshot,terms,processed)=>api.request<ArchivePage>(
            '/'+archivePath(page,size,{keyword:text},snapshot,terms,processed),undefined,true,undefined,cancel=>{abortArchive=cancel})
        })
      } else {
        preview.value=desk
        if(scope.value==='todo')void orderSync.refresh()
        if (priority.value && !priorities.value.some(p => p.value === priority.value)) priority.value = ''
      }
      updateBadge(desk)
    } else if(paged.value) {
      void refreshBadge()
      await readArchive(page.value,restore?snapshot:0,restore)
    } else {
      void refreshBadge()
      const data = await listClaims(scope.value)
      if (id === sequence && currentUser()?.id === owner) rows.value = data
    }
  } catch (e) {
    if (id === sequence) error.value = errorText(e)
  } finally {
    if (id === sequence) {
      busy.value = false
      void supplement()
    }
  }
}
onShow(() => {
  const user = requireUser()
  if (!user) { hide(); return }
  if (owner !== user.id) {
    selectFilter('todo')
  }
  owner = user.id
  teacher.value = user.roles.includes('teacher')
  food.value = foodAccess(user)
  canBook.value = teacher.value || canReview(user)
  tabs.value = [{ scope: 'todo', label: '待办' }, ...availableScopes(user).map(t =>
    t.scope === 'mine' ? { ...t, label: '我的申请' } : t)]
  if (!teacher.value && (canBook.value || food.value)) tabs.value.splice(1, 0, { scope: 'mine', label: '我的申请' })
  tabs.value.push({scope:'search', label:'跨业务搜索'})
  const requested = consumeFilter()
  focus.value = requested === 'search'
  if (requested) selectFilter(requested)
  else if (!tabs.value.some(tab => tab.scope === scope.value)) selectFilter('todo')
  void refresh(lastViewed.value)
})
onPullDownRefresh(async () => {
  try { await refresh() } finally { uni.stopPullDownRefresh() }
})
</script>
<template>
  <view class="sheet">
    <template v-if="tabs.length">
      <view class="tabs" :class="{ many: tabs.length > 5 }">
        <button v-for="tab in tabs" :id="'scope-' + tab.scope" :key="tab.scope" :class="{ selected: scope === tab.scope }" hover-class="pressed" @tap="change(tab.scope)">
          {{ tab.label }}
        </button>
      </view>
      <view id="task-search" class="row search">
        <input v-model="search" :focus="focus" :placeholder="scope === 'search' ? '搜应用、标题、单号、人员或状态' : scope === 'todo' ? '搜索待办事项、单号或日程' : '搜索事由、编号或经办人'" confirm-type="search" maxlength="100" @blur="focus = false" />
        <button v-if="search" class="link" @tap="search = ''">清空</button>
      </view>
      <view v-if="shortcuts" class="card quick-services">
        <view class="between"><text class="heading">相关应用</text><navigator class="link" url="/pages/apps/index">全部应用 ›</navigator></view>
        <DeskServices :catalog="shortcuts" quick @filter="change" />
      </view>
      <view v-if="scope === 'todo' && priorities.length" class="row filters types">
        <button :class="{ chosen: !priority }" :aria-pressed="!priority" @tap="priority = ''">全部 {{ matched.length }}</button>
        <button v-for="p in priorities" :key="p.value" :class="{ chosen: priority === p.value }"
          :aria-pressed="priority === p.value" @tap="priority = p.value">{{ p.value }} {{ p.count }}</button>
      </view>
      <view v-if="scope === 'search'" id="search-status" :data-phase="status" class="hint scope-note">
        <view>仅查有权查看的业务记录。日程含个人待办及前后 30 天安排。</view>
        <view v-if="status === 'loading'">正在补充历史事项…</view>
        <view v-if="archive.failed" class="partial">归档记录暂未加载，请刷新重试。</view>
        <view v-if="phase === 'partial'" class="partial">{{ failures.join('、') }}部分记录未加载，请刷新重试。</view>
        <view v-if="choices.length || category" class="row filters types">
          <button :class="{ chosen: !category }" @tap="category = ''">全部</button>
          <button v-for="item in choices" :key="item.key" :class="{ chosen: category === item.key }" @tap="category = item.key">{{ item.title }}</button>
        </view>
      </view>
      <view v-if="scope === 'mine'" class="row filters">
        <button id="applications-all" :class="{ chosen: applicationFilter === 'all' }" @tap="applicationFilter = 'all'">全部</button>
        <button id="applications-progress" :class="{ chosen: applicationFilter === 'progress' }" @tap="applicationFilter = 'progress'">进行中</button>
        <button v-if="hasReturns || applicationFilter === 'rejected'" id="applications-rejected"
          :class="{ chosen: applicationFilter === 'rejected' }" @tap="applicationFilter = 'rejected'">待补件</button>
      </view>
      <view class="between caption">
        <button v-if="scope === 'todo' && !busy && !error && entries.length" class="link"
          :aria-expanded="explain" @tap="explain = !explain">{{order==='smart'?'优先排序':'时间排序'}} {{ explain ? '⌃' : '⌄' }}</button>
        <text class="hint">{{ busy ? '正在更新…' : error ? '读取失败' : scope === 'search' && !search.trim() && !category ? '按业务或关键词查找' : (scope==='search' && archive.more?'已加载 ':'共 ') + visible + ' 项' }}</text>
        <view v-if="paged && !busy && !error && lastPage>2" class="row jump-page">
          <input id="ledger-page" v-model="jumpValue" type="number" maxlength="10" placeholder="页码"
            aria-label="跳转到指定页" confirm-type="go" @confirm="jumpToPage" />
          <text>/ {{lastPage}}</text>
          <button class="link" :disabled="!jumpValue" @tap="jumpToPage">跳转</button>
        </view>
        <button class="link" :disabled="busy" hover-class="pressed" @tap="refresh()">刷新</button>
      </view>
      <view v-if="scope === 'todo' && explain && entries.length" class="hint guide">
        {{order==='smart'?priorityGuide:timeGuide}}
        <button class="link" id="desk-switch-order" :disabled="switchingOrder" @tap="changeOrder">切换为{{order==='smart'?'时间':'智能'}}排序 · 按账号同步</button>
      </view>
      <view v-if="error" class="card error">{{ error }}</view>
      <view v-else-if="scope === 'search'" id="search-results" class="card todo-list">
        <view v-if="!shown.length && !archive.more" class="empty hint">{{ busy || status === 'loading' ? '正在搜索…' : !search.trim() && !category ? '输入关键词，可用空格组合搜索' : '当前范围没有匹配的记录' }}</view>
        <DeskEntry v-for="entry in shown" :key="entry.kind + entry.item.id" :row="entry" search-result />
        <button v-if="hits.length > limit" class="link add" @tap="limit += 25">显示更多</button>
        <button v-else-if="archive.more" class="link add" :disabled="archive.loading" @tap="lookup.more()">加载更多归档记录</button>
      </view>
      <template v-else-if="unified">
        <view class="card todo-list">
          <view class="empty hint" v-if="busy || !results.length">{{ busy ? '更新中…' : search ? '没有匹配的记录' : scope === 'todo' ? '暂无待办事项' : applicationFilter === 'rejected' ? '暂无待补件单据' : applicationFilter === 'progress' ? '暂无进行中的申请' : '暂无申请' }}</view>
          <DeskEntry v-for="entry in results" :key="entry.kind + entry.item.id" :row="entry" />
        </view>
        <button v-if="scope === 'todo'" class="link add" @tap="openSchedule(chinaDay())">＋ 添加个人日程</button>
        <view v-else class="row launch">
          <navigator v-if="teacher" class="link add" url="/pages/precheck/index">＋ 发起报账</navigator>
          <navigator v-if="teacher" class="link add" url="/pages/repair/index?new=1">＋ 发起报修</navigator>
          <navigator v-if="teacher" class="link add" url="/pages/leave/index?new=1">＋ 发起请假</navigator>
          <navigator v-if="canBook" class="link add" url="/pages/venues/index">＋ 场馆预约</navigator>
          <navigator v-if="food && allowFeedback" class="link add" url="/pages/food-create/index?kind=feedback">＋ 食安反馈</navigator>
        </view>
      </template>
      <template v-else>
      <view v-if="!busy && !filtered.length" class="card empty">
        <image src="/static/tasks-selected.png" class="empty-icon" />
        <view class="heading">{{ search ? '没有匹配的报账单' : '暂无相关单据' }}</view>
      </view>
      <button class="card item" hover-class="pressed" v-for="row in filtered" :key="row.id"
        :id="'ledger-row-'+row.id" :class="{recent:paged && row.id===lastViewed}" :disabled="busy" @tap="inspect(row.id)">
        <view class="between">
          <text class="subject">{{ row.title }}</text>
          <text class="state" :class="row.state">{{ statusText({state:row.state,stage:row.stage,canResubmit:'canResubmit' in row && row.canResubmit}) }}</text>
        </view>
        <view class="address">{{ row.claimNo }} · 第 {{ row.revision }} 版</view>
        <view class="address" v-if="scope==='archive'">{{row.archiveNo}} · {{row.unitName}}</view>
        <view class="between meta">
          <view>
            <view class="hint">{{ row.submitterName }} · {{ categoryLabels[row.category] }}</view>
            <view class="hint">{{ localTime(scope==='archive' && row.archivedAt ? row.archivedAt : row.createdAt) }}</view>
          </view>
          <text class="amount">¥{{ formatCents(row.amountCents) }}</text>
        </view>
      </button>
      <view class="between caption" v-if="paged && recordCount>archiveSize">
        <button class="link" id="archive-prev" :disabled="busy || page<=1" @tap="turnPage(-1)">上一页</button>
        <text>第 {{page}} / {{lastPage}} 页</text>
        <button class="link" id="archive-next" :disabled="busy || page*archiveSize>=recordCount" @tap="turnPage(1)">下一页</button>
      </view>
      </template>
    </template>
  </view>
</template>

<style scoped>
.todo-list { padding-top: 8rpx; padding-bottom: 8rpx; }
.quick-services { margin-top: 20rpx; }
.guide { margin: -4rpx 8rpx 18rpx; }
.add { text-align: center; margin-top: 26rpx; padding: 14rpx; width: 100%; }
.launch { flex-wrap: wrap; justify-content: center; }
.launch .add { width: 50%; }
.tabs { display: flex; flex-wrap: wrap; align-items: center; padding: 8rpx; background: #e3ecec; border-radius: 22rpx; }
.tabs button { flex: 1; padding: 15rpx 0; min-width: 110rpx; text-align: center; border-radius: 16rpx; font-size: 25rpx; color: var(--muted); }
.tabs.many button { flex-basis: 32%; }
.tabs .selected { background: #fff; color: var(--brand); font-weight: 650; }
#scope-search { min-width: 155rpx; }
.scope-note { padding: 16rpx 8rpx 0; line-height: 1.6; }
.partial { color: #92410d; }
.types { flex-wrap: wrap; gap: 10rpx; }
.filters.types button { padding: 9rpx 17rpx; font-size: 24rpx; }
.search { background: white; border-radius: 20rpx; padding: 0 24rpx; margin-top: 24rpx; }
.search input { flex: 1; min-width: 0; height: 88rpx; }
.filters { gap: 15rpx; margin-top: 24rpx; }
.filters button { padding: 12rpx 27rpx; border-radius: 32rpx; background: white; color: var(--muted); font-size: 26rpx; }
.filters .chosen { background: var(--brand); color: white; font-weight: 600; }
.caption { padding: 24rpx 8rpx; flex-wrap:wrap; gap:12rpx; }
.jump-page {gap:12rpx;font-size:25rpx;color:var(--muted)}
.jump-page input {width:112rpx;height:68rpx;border:1px solid var(--line);border-radius:14rpx;background:white;text-align:center}
.jump-page button {padding:16rpx 8rpx}
.item.recent {box-shadow:inset 5rpx 0 var(--brand)}
.empty-icon { width: 84rpx; height: 84rpx; margin-bottom: 24rpx; }
.item { width: 100%; text-align: left; }
.subject { font-size: 32rpx; font-weight: 650; margin-right: 16rpx; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.address { margin-top: 12rpx; }
.meta { margin-top: 24rpx; padding-top: 20rpx; border-top: 1px solid var(--line); gap: 14rpx; }
.amount { font-size: 32rpx; font-weight: 650; overflow-wrap: anywhere; }
</style>
