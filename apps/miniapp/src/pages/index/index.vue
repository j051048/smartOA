<script setup lang="ts">
import { periodReviews } from '../../../../shared/activity'
import { lightweight } from '@/motion'
import { computed, ref, shallowRef } from 'vue'
import { onHide, onPullDownRefresh, onShow } from '@dcloudio/uni-app'
import { categories, categoryLabels } from '@/domain'
import { greeting as deskGreeting, recentDraft } from '../../../../shared/teacher-entry'
import { loadServices, todoOrderSync, type TodoOrder } from '../../../../shared/desk-sync'
import { request, baseURL, currentUser, errorText, getMe, requireUser, unreadCount } from '@/api'
import { canReview, repairRole, roleNames } from '@/office'
import { agentAccess, foodAccess, deskCatalog, deskRoles, withFavorites } from '@/desk-services'
import { deskPreferences } from '@/desk-preferences'
import { announcementAlerts } from '@/announcements'
import { openClaims, openCalendar, openDetail } from '@/routing'
import { readDraft } from '@/draft'
import { chinaDay, dailyFocus, deskOwner, dayLabel, mine, minePreview, priorityTasks, type Workbench } from '@/workbench'
import { withMissing } from '../../../../shared/desk-query'
import { isInProgress } from '../../../../shared/desk-progress'
import { getModules } from '@/school-modules'
import { preset } from '../../../../shared/school-modules'
import DeskServices from '@/components/DeskServices.vue'
import DeskEntry from '@/components/DeskEntry.vue'
import SchedulePanel from '@/components/SchedulePanel.vue'

import { updateBadge } from '@/deskBadge'

let topInset = 0
// #ifdef MP-WEIXIN
topInset = uni.getWindowInfo?.().statusBarHeight || uni.getSystemInfoSync().statusBarHeight || 0
// #endif
const modules=ref(preset(0,false))
const user = ref(currentUser())
const ready = ref(false)
const view = ref('all')
const choosing = ref(false)
const favorites = ref<unknown>()
const roles = computed(() => user.value ? deskRoles(user.value) : [])
const catalog = computed(() => user.value && withFavorites(deskCatalog(user.value, modules.value, view.value), favorites.value))
const tileKeys = computed(() => catalog.value?.favorites.map(item => item.key) || [])
const viewTitle = computed(() => view.value === 'all' ? '全部岗位' : roleNames[view.value])
const teacher = computed(() => user.value?.roles.includes('teacher'))
const teacherView = computed(() => teacher.value && (view.value === 'all' || view.value === 'teacher'))
const reviewer = computed(() => user.value && canReview(user.value))
const business = computed(() => reviewer.value || teacher.value)
const hasApplications = computed(() => business.value || user.value && foodAccess(user.value))
const repairs = computed(() => user.value && repairRole(user.value))
const desk = shallowRef<Workbench>()
const syncedAt=ref('')
let lastSnapshot=0
const quiet=lightweight()
const period=ref<'week'|'month'>('week')
const stats=computed(()=>desk.value?.reviewDays?periodReviews(desk.value.today,desk.value.reviewDays,period.value):null)
const recent = computed(() => teacherView.value && recentDraft(desk.value?.latestDraft,categoryLabels,desk.value?.today))
function resumeDraft() {
  if (!recent.value || !ready.value || user.value?.id !== currentUser()?.id) return
  uni.navigateTo({ url: '/pages/precheck/index?cloudId=' + recent.value.id })
}
const day = computed(() => desk.value?.today || chinaDay())
const order=ref<TodoOrder>('smart')
const orderSync=todoOrderSync(request,true,()=>currentUser()?.id,order)
const todo = computed(() => priorityTasks(desk.value,order.value))
const highlights = computed(() => dailyFocus(todo.value))
const todoCount = computed(() => withMissing(todo.value.length,desk.value?.claimTotals))
const progress = computed(() => withMissing(mine(desk.value).filter(row => isInProgress(row.kind, row.item)).length,desk.value?.claimTotals,true))
const reviewStage = computed(() => ['department_head','finance','supervising_leader','school_leader'].indexOf(view.value) + 1)
const rolePending = computed(() => todo.value.filter(entry => entry.kind === 'pending' &&
  (!reviewStage.value || entry.item.stage === reviewStage.value)))
const reviewCount = computed(() => {
  const totals=desk.value?.claimTotals
  return (reviewStage.value ? totals?.stages[reviewStage.value-1] : totals?.pending) ?? rolePending.value.length
})
function reviewNext() {
  if (!ready.value || busy.value || currentUser()?.id !== user.value?.id) return
  const row = rolePending.value[0]
  if (row?.kind === 'pending' && row.item.canDecide) openDetail(row.item.id)
}
// Compare only successful snapshots from this page and account. The displayed value
// always comes from the current response, never an interpolated balance.
let previous: (number | undefined)[] = []
const movements = ref<string[]>([])
function reflectCounts() {
  const current = [todoCount.value, progress.value, desk.value?.todayCount, desk.value?.agentWallet?.balance]
  movements.value = quiet ? [] : current.map((value, index) => {
    const old = previous[index]
    return value == null || old == null || value === old ? '' : value > old ? 'more' : 'less'
  })
  previous = current
}
const tab = ref<'mine' | 'todo'>('todo')
const entries = computed(() => tab.value === 'mine' ? minePreview(desk.value)
  : todo.value.filter(entry=>!highlights.value.includes(entry)).slice(0, 4))
const greeting = ref('')
const claimUnread = ref(0)
const unread = computed(() => claimUnread.value + announcementAlerts(desk.value?.announcements))
const saved = ref(false)
const busy = ref(true)
const error = ref('')
const schedules = ref<InstanceType<typeof SchedulePanel>>()
let sequence = 0
async function loadShortcuts() {
  const me=user.value, scope=view.value, generation=sequence
  if(!me)return
  try {
    const remote=await loadServices(request,scope,true)
    if(!remote.revision || sequence!==generation || currentUser()?.id!==me.id || scope!==view.value || !catalog.value)return
    favorites.value=remote.keys
    if(!remote.keys.length || catalog.value.favorites.some(k=>remote.keys.includes(k.key)))
      deskPreferences(baseURL,me).save(scope,catalog.value,remote.keys,!remote.keys.length)
  } catch { /* use device copy when offline */ }
}
function chooseView(role: string) {
  if (!user.value || !ready.value || currentUser()?.id !== user.value.id) return
  const prefs = deskPreferences(baseURL, user.value)
  try {
    view.value = prefs.choose(role)
    favorites.value = prefs.favorites(view.value)
    void loadShortcuts()
    tab.value = 'todo'
    choosing.value = false
  } catch {
    uni.showToast({ title: '本机未能保存岗位视图，请重试', icon: 'none' })
  }
}
function openScan() {
  uni.navigateTo({ url: '/pages/precheck/index?scan=invoice' })
}
function openAgents() {
  uni.navigateTo({ url: '/pages/agents/index' })
}

function forgetSnapshot() {
  previous = []
  movements.value=[]
  claimUnread.value=0
  desk.value=undefined
  saved.value=false
  ready.value=false
  lastSnapshot=0
  updateBadge()
}
async function refresh() {
  const id = ++sequence
  const active = requireUser()
  if (!active) { forgetSnapshot();user.value=undefined;return }
  const changed=deskOwner(active)!==deskOwner(user.value)
  if (changed || Date.now()-lastSnapshot>60_000) forgetSnapshot()
  if (changed) {
    user.value = active
    tab.value = 'todo'
    view.value = 'all'
    favorites.value = undefined
  }
  ready.value = false
  greeting.value = deskGreeting()
  busy.value = true
  choosing.value = false
  error.value = ''
  try {
    // Launch reads together; only reveal the new response after identity verification. If the role
    // changed during the request, discard the racing payload and get an authorized replacement.
    const [me,config,first] = await Promise.all([getMe(),getModules(),request<Workbench>('/workbench?view=home')])
    if (id !== sequence || me.id !== active.id || currentUser()?.id !== active.id) return
    const changedRole=deskOwner(me)!==deskOwner(active)
    if (changedRole) forgetSnapshot()
    const data=changedRole ? await request<Workbench>('/workbench?view=home') : first
    if (id !== sequence || deskOwner(currentUser())!==deskOwner(me)) return
    modules.value=config
    user.value = me
    const prefs = deskPreferences(baseURL, me)
    view.value = prefs.view()
    favorites.value = prefs.favorites(view.value)
    void loadShortcuts()
    void orderSync.refresh()
    ready.value = true
    if (!hasApplications.value) tab.value = 'todo'
    saved.value=!!teacher.value && !!readDraft()
    if (business.value) {
      void unreadCount().then(r => { if (id === sequence && currentUser()?.id === active.id) claimUnread.value = r.unread }).catch(() => {})
    }
    desk.value = data
    lastSnapshot=Date.now()
    syncedAt.value=new Date(lastSnapshot+8*3600000).toISOString().slice(11,16)
    reflectCounts()
    updateBadge(data)
  } catch (e) {
    if (id === sequence) {
      const status=(e as {status?:number})?.status
      if (status===401 || status===403 || deskOwner(active)!==deskOwner(currentUser())) forgetSnapshot()
      if (!desk.value) updateBadge()
      error.value = errorText(e)
    }
  } finally {
    if (id === sequence) busy.value = false
  }
}
onShow(() => {
  void refresh()
  void schedules.value?.refresh()
})
onHide(() => { sequence++ })
onPullDownRefresh(async () => {
  try { await Promise.all([refresh(), schedules.value?.refresh()]) } finally { uni.stopPullDownRefresh() }
})
</script>

<template>
  <view v-if="user" class="desk" :class="{quiet}">
    <view class="top between" :style="{ paddingTop: topInset + 'px' }">
      <view class="row brand">
        <view class="mark"><image src="/static/desk-logo.png" /></view>校园智慧办公
      </view>
      <view class="row controls">
        <button hover-class="pressed" aria-label="搜索事项" @tap="openClaims('search')"><image src="/static/desk-search.png" /></button>
        <navigator class="inbox" :url="business ? '/pages/notifications/index' : '/pages/messages/index'" hover-class="pressed" aria-label="站内通知">
          <image src="/static/desk-bell.png" /><text v-if="unread" class="badge">{{ unread > 99 ? '99+' : unread }}</text>
        </navigator>
        <navigator class="avatar" url="/pages/user/index" open-type="switchTab" aria-label="我的账号">{{ user.name.slice(0, 1) }}</navigator>
      </view>
    </view>
    <view class="sheet content">
      <view class="summary">
        <view class="welcome">
          <image class="landscape" src="/static/desk-campus.png" mode="widthFix" />
          <image class="partners" src="/static/desk-partners.png" mode="aspectFit" aria-label="众小科和众小合" />
          <view class="greet">
            <view class="date row"><image src="/static/calendar-selected.png" />{{ Number(day.slice(5, 7)) }}月{{ Number(day.slice(8)) }}日 周{{ dayLabel(day) }}<text class="unit">{{ user.unitName }}</text></view>
            <view class="title">{{ greeting }}，{{ user.name }}</view>
            <button v-if="roles.length > 1" id="desk-view" class="identity switch" hover-class="pressed"
              :disabled="!ready" @tap="choosing = !choosing">{{ viewTitle }}　{{ choosing ? '收起' : '切换' }} {{ choosing ? '⌃' : '⌄' }}</button>
            <view v-else class="identity">{{ roleNames[roles[0]] || '校园用户' }}</view>
          </view>
        </view>
        <view v-if="choosing && ready" class="view-picker">
          <view class="heading">我的岗位视图</view>
          <view class="hint">切换首页常用服务。全部应用、待办和消息仍覆盖本人所有岗位。</view>
          <view class="options">
            <button v-for="role in ['all', ...roles]" :id="'desk-view-' + role" :key="role"
              :class="{ chosen: role === view }" hover-class="pressed" @tap="chooseView(role)">
              {{ role === 'all' ? '全部岗位' : roleNames[role] }}
            </button>
          </view>
        </view>
        <view v-if="desk" class="stats row">
          <button id="desk-stat-todo" hover-class="pressed" @tap="openClaims('todo')">
            <view class="number" :class="movements[0]">{{ todoCount }}</view>待我处理
          </button>
          <button v-if="hasApplications" id="desk-stat-progress" hover-class="pressed" @tap="openClaims('progress')">
            <view class="number" :class="movements[1]">{{ progress }}</view>申请进行中
          </button>
          <button id="desk-stat-day" hover-class="pressed" @tap="openCalendar(day)">
            <view class="number" :class="movements[2]">{{ desk.todayCount }}</view>今日日程
          </button>
          <button v-if="teacherView && (!reviewer || view === 'teacher')" id="home-scan" hover-class="pressed" @tap="openScan">
            <image src="/static/desk-scan.png" mode="aspectFit" />发票扫描
          </button>
          <button v-else-if="agentAccess(user)" :id="tileKeys.includes('agents') ? 'desk-stat-agents' : 'desk-agents'" class="agent-balance" hover-class="pressed" @tap="openAgents">
            <view v-if="desk.agentWallet" class="number" :class="movements[3]">{{ desk.agentWallet.balance }}</view>
            <image v-else src="/static/desk-ke.png" mode="aspectFit" />
            {{ desk.agentWallet ? '可用积分' : '智能体中心' }}
          </button>
        </view>
        <view v-else-if="error" role="alert" class="error between">
          <text class="wrap">{{ error }}</text>
          <button class="link" hover-class="pressed" @tap="refresh">重试</button>
        </view>
        <view v-else class="stats empty hint" role="status" aria-live="polite">
          <view class="busy-ring" aria-hidden="true" />正在更新工作台…
        </view>
      </view>
      <view v-if="desk && (busy || error)" class="between snapshot hint" role="status">
        <text>{{ busy ? '正在更新' : '更新失败' }} · 上次同步 {{ syncedAt }}</text>
        <button v-if="error" class="link" @tap="refresh">重试</button>
      </view>
      <view v-if="highlights.length" id="desk-priorities" class="card entries">
        <view class="between">
          <view class="heading">今日要事</view>
          <button class="link" @tap="openClaims('todo')">全部待办 ›</button>
        </view>
        <DeskEntry v-for="row in highlights" :key="row.kind + row.item.id" :row="row" :disabled="!ready" />
      </view>
      <view class="card shortcuts">
        <view class="between">
          <view class="heading">常用服务</view>
          <view class="row">
            <navigator v-if="ready" id="desk-edit" class="link customize" url="/pages/apps/index?edit=1" hover-class="pressed">自定义</navigator>
            <navigator id="desk-apps" class="link" url="/pages/apps/index" hover-class="pressed">全部应用 ›</navigator>
          </view>
        </view>
        <DeskServices v-if="catalog && (ready || busy)" :catalog="catalog" :pending="!ready" />
        <button v-if="recent" id="desk-resume" :data-id="recent.id" class="row" @tap="resumeDraft" hover-class="pressed">
          <image src="/static/desk-doc.png" mode="aspectFit" />
          <view class="resume-body"><view class="resume-title">{{ recent.title }}</view>
            <view class="hint">{{ recent.stamp }}</view>
          </view>
          <text>{{ recent.label }} ›</text>
        </button>
        <view v-if="desk && reviewer && (reviewStage || view === 'all' && rolePending.length)" class="role-note between">
          <text>{{ reviewStage ? viewTitle + ' · ' : '' }}{{ reviewCount }} 笔报账待审</text>
          <button v-if="rolePending.length" id="desk-review-next" class="link" hover-class="pressed"
            :disabled="busy || !ready" @tap="reviewNext">{{ reviewCount > 1 ? '审核最早一笔' : '去审核' }} ›</button>
        </view>
        <view v-if="reviewer && stats && (reviewStage || view==='all')" class="handling">
          <view class="between">
            <text>本人报账审批 · 全部岗位</text>
            <button class="link" :aria-label="period==='week'?'切到本月':'切到本周'" @tap="period=period==='week'?'month':'week'">{{period==='week'?'本周':'本月'}} ⇄</button>
          </view>
          <view>已办 {{stats.count}} 次 · 退回 {{stats.rejected}} 次</view>
          <view class="hint">提交至本人办理平均用时 {{stats.elapsed}}</view>
        </view>
        <view v-if="repairs === 'dispatcher'" class="hint note">从「通知发布」跟进回执和催办，在「会议管理」创建会议、出示签到码。名册维护和报表导出请使用电脑端。</view>
        <view v-if="repairs === 'worker'" class="hint note">仅显示派给你的工单。收费项目须先获批准再施工。<text v-if="user.roles.includes('vendor')">请在「维修工单」绑定微信服务号，接收派单和催办。</text></view>
        <navigator v-if="saved && teacherView" url="/pages/precheck/index?draft=1" class="between note link" hover-class="pressed">继续填写旧版草稿<view class="chevron" /></navigator>
      </view>
      <view class="card entries">
        <view class="between">
          <view class="row">
            <button id="desk-todo" class="tab" :aria-pressed="tab === 'todo'" :class="{ active: tab === 'todo' }" hover-class="pressed" @tap="tab = 'todo'">
              {{ highlights.length ? '其他待办' : '我的待办' }}<text v-if="desk" class="num">{{ todoCount-highlights.length }}</text>
            </button>
            <button v-if="hasApplications" id="desk-mine" class="tab" :aria-pressed="tab === 'mine'" :class="{ active: tab === 'mine' }" hover-class="pressed" @tap="tab = 'mine'">我的申请</button>
          </view>
          <button id="desk-all" class="link" @tap="openClaims(tab)">查看全部 ›</button>
        </view>
        <view v-if="!entries.length" class="empty hint">
          <template v-if="busy">正在更新…</template>
          <button v-else-if="error" class="link" @tap="refresh">重新加载</button>
          <template v-else>{{ tab === 'mine' ? '暂无申请，提交后可在这里跟进进度' : highlights.length ? '其余待办已处理完毕' : '暂无待办事项' }}</template>
        </view>
        <DeskEntry v-for="row in entries" :key="row.kind + row.item.id" :row="row" :disabled="!ready" />
      </view>
      <SchedulePanel v-if="desk" ref="schedules" :day="day" compact />
      <view v-if="teacherView" class="card">
        <view class="between">
          <view class="heading">按类别填报</view>
          <navigator :id="tileKeys.includes('drafts') ? 'desk-category-drafts' : 'desk-drafts'" class="link" url="/pages/drafts/index" hover-class="pressed">报账草稿 ›</navigator>
        </view>
        <view class="row categories">
          <navigator v-for="item in categories" :key="item.code" class="category" :url="'/pages/precheck/index?category=' + item.code" hover-class="pressed">
            <image :src="'/static/' + item.code + '.png'" /><view>{{ item.label }}</view>
          </navigator>
        </view>
      </view>
    </view>
  </view>
</template>

<style scoped>
.desk { --brand: #086aba; --ink: #15354c; --muted: #546c7e; --mist: #e7f3ff; --line: #e2ebf3; background: #f3f7fb; color:var(--ink); min-height:100vh; }
.top { background: white; padding: 0 26rpx; box-sizing: content-box; height: 95rpx; border-bottom: 1px solid var(--line); }
.brand { font-size: 32rpx; font-weight: 700; }
#desk-resume { margin-top:20rpx; background:#eff8f6; border-radius:20rpx; padding:18rpx; gap:14rpx; color:var(--brand); font-size:26rpx; line-height:1.45; }
#desk-resume image { width:38rpx; height:38rpx; }
.resume-body { flex:1; min-width:0; text-align:left; }
.resume-title { color:var(--ink); white-space:nowrap; text-overflow:ellipsis; overflow:hidden; font-weight:600; }
.mark, .avatar, .controls button, .inbox { display: flex; align-items: center; justify-content: center; }
.mark { width: 58rpx; height: 58rpx; border-radius: 16rpx; margin-right: 14rpx; background: var(--brand); }
.mark image { width: 50rpx; height: 50rpx; }
.controls button, .inbox { position: relative; width: 82rpx; height: 82rpx; }
.controls image { width: 41rpx; height: 41rpx; }
.badge { position: absolute; top: 4rpx; right: 4rpx; min-width: 30rpx; padding: 0 5rpx; border: 2rpx solid white; background: #de592c; color: #fff; font-size: 19rpx; text-align: center; font-weight: 600; border-radius: 25rpx; }
.avatar { width: 58rpx; height: 58rpx; border-radius: 50%; color: var(--brand); margin-left: 8rpx; background: #d1ede3; font-weight: 650; }
/* #ifdef MP-WEIXIN */
.top { padding-right: 102px; height: 44px; }
.brand { font-size: 30rpx; }
.avatar { display: none; }
.controls button, .inbox { width: 62rpx; }
/* #endif */
.content { padding-top: 20rpx; }
.summary { overflow: hidden; background: #fff; border-radius: 30rpx; margin-bottom: 22rpx; box-shadow: 0 6rpx 18rpx #2a60840a; }
.welcome { position: relative; overflow: hidden; background: linear-gradient(115deg, #deefff, #cef1ff 54%, #d9f8e4); color: #11416a; }
.landscape { position: absolute; width: 100%; right: -8%; bottom: -1rpx; opacity: .78; }
.partners { position: absolute; width: 44%; height: 94%; bottom: 0; right: 1%; }
.greet { position: relative; width: 58%; padding: 31rpx 4rpx 33rpx 28rpx; background:linear-gradient(90deg,#e1f1ffec,#e1f1ff82 65%,transparent); }
.date { font-size: 23rpx; white-space: nowrap; }
.date image { width: 28rpx; height: 28rpx; margin-right: 10rpx; flex-shrink: 0; }
.unit, .title, .identity { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.unit { margin-left: 14rpx; padding-left: 14rpx; line-height: 1.1; border-left: 1px solid #80afa8; }
.title { font-size: 40rpx; line-height: 1.4; font-weight: 700; margin: 12rpx 0 9rpx; }
.identity { display: inline-block; vertical-align: middle; font-size: 24rpx; color: var(--brand); font-weight: 600; padding: 5rpx 16rpx; border-radius: 32rpx; background: #fffffff0; max-width: 100%; }
.identity.switch { padding: 11rpx 17rpx; }
.view-picker { padding: 26rpx; border-bottom:1px solid var(--line); }
.view-picker .hint { font-size: 24rpx; margin-top: 6rpx; }
.options { display:flex; flex-wrap:wrap; gap: 14rpx; margin-top: 18rpx; }
.options button { padding: 14rpx 22rpx; font-size:26rpx; background:#f2f6fb; border-radius:16rpx; }
.options .chosen { background: var(--brand); color:white; }
.handling{padding:14rpx 18rpx;background:#f3f8fd;border-radius:12rpx;margin-top:12rpx;color:#284f6d;font-size:25rpx}
.handling button{min-width:100rpx;min-height:60rpx;color:#075c9e}
.quiet{--tap-time:0ms;--panel-time:0ms;--tap-scale:1}
.role-note { border-radius:12rpx; padding:12rpx 18rpx; font-size:24rpx; background:var(--mist); color:#1d537e; margin-top:22rpx; }
.role-note button { flex-shrink:0; font-weight:600; }
.stats { height: 122rpx; }
#desk-stat-progress .number { color: var(--ink); }
.agent-balance .number, #desk-stat-day .number { color: #087d67; font-size: 38rpx; line-height: 53rpx; overflow-wrap: anywhere; }
#home-scan image { display:block; box-sizing:border-box; width:46rpx; height:46rpx; padding:6rpx; margin:4rpx auto; background:#007d70; border-radius:12rpx; }
.agent-balance image { display: block; margin: auto; width: 64rpx; height: 54rpx; }
.stats button { position: relative; flex: 1; text-align: center; color: var(--muted); font-size: 24rpx; }
.stats button + button::before { content: ''; position: absolute; height: 48rpx; left: 0; top: 50%; transform: translateY(-50%); border-left: 1px solid var(--line); }
.number { font-size: 41rpx; font-weight: 700; color: var(--brand); line-height: 1.3; }
.number.more { animation: count-up var(--panel-time) var(--ease-out); }
.number.less { animation: count-down var(--panel-time) var(--ease-out); }
@keyframes count-up { from { transform: translateY(8rpx); opacity:.55; } to { transform:translateY(0); opacity:1; } }
@keyframes count-down { from { transform: translateY(-8rpx); opacity:.55; } to { transform:translateY(0); opacity:1; } }
@media (prefers-reduced-motion:reduce) { .number.more, .number.less { animation:none; } }
.stats.empty { display: flex; align-items: center; justify-content: center; padding: 0; }
.error { margin: 0; padding: 26rpx; }
.error .link { margin-left: 16rpx; flex-shrink: 0; }
.shortcuts { padding-top: 18rpx; padding-bottom: 24rpx; }
.shortcuts .link { font-size: 25rpx; padding: 10rpx 0; }
.shortcuts .customize { color: var(--muted); margin-right: 26rpx; }
.note { margin-top: 20rpx; padding-top: 18rpx; border-top: 1px solid var(--line); }
.entries { padding-top: 6rpx; padding-bottom: 10rpx; }
#desk-priorities { padding-top:20rpx; }
.snapshot { padding:14rpx 10rpx 0; }
.tab { position: relative; padding: 20rpx 0 24rpx; margin-right: 32rpx; font-weight: 600; color: var(--muted); font-size: 28rpx; border-radius: 0; }
.tab.active { color: var(--brand); }
.tab::before {
  content: ''; position: absolute; bottom: 0; left: 0; right: 0; height: 4rpx; background: var(--brand);
  opacity: 0; transform: scaleX(.5);
  transition: transform var(--panel-time) var(--ease-out), opacity var(--tap-time) var(--ease-out);
}
.tab.active::before { opacity: 1; transform: scaleX(1); }
.num { background: var(--mist); color: var(--brand); padding: 3rpx 12rpx; border-radius: 25rpx; margin-left: 12rpx; font-size: 23rpx; }
.entries .link { font-size: 25rpx; }
.entries .empty { padding: 45rpx 0; }
.categories { margin-top: 30rpx; }
.category { width: 20%; font-size: 24rpx; text-align: center; }
.category image { width: 70rpx; height: 70rpx; }
</style>
