<script setup lang="ts">
import { computed, ref } from 'vue'
import { onHide, onPullDownRefresh, onShow } from '@dcloudio/uni-app'
import { categories } from '@/domain'
import { currentUser, errorText, getMe, getWorkbench, requireUser, unreadCount } from '@/api'
import { canReview, repairRole, roleNames } from '@/office'
import { agentAccess, foodAccess } from '@/desk-services'
import { announcementAlerts } from '@/announcements'
import { openClaims, openCalendar } from '@/routing'
import { readDraft } from '@/draft'
import { chinaDay, dayLabel, mine, minePreview, tasks, type Workbench } from '@/workbench'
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
const teacher = computed(() => user.value?.roles.includes('teacher'))
const reviewer = computed(() => user.value && canReview(user.value))
const business = computed(() => reviewer.value || teacher.value)
const hasApplications = computed(() => business.value || user.value && foodAccess(user.value))
const repairs = computed(() => user.value && repairRole(user.value))
const desk = ref<Workbench>()
const day = computed(() => desk.value?.today || chinaDay())
const todo = computed(() => tasks(desk.value))
const progress = computed(() => mine(desk.value).filter(row => isInProgress(row.kind, row.item)).length)
const roles = computed(() => user.value?.roles.map(role => roleNames[role] || role).join(' · '))
const tab = ref<'mine' | 'todo'>('todo')
const entries = computed(() => tab.value === 'mine' ? minePreview(desk.value) : todo.value.slice(0, 4))
const greeting = ref('')
const claimUnread = ref(0)
const unread = computed(() => claimUnread.value + announcementAlerts(desk.value?.announcements))
const saved = ref(false)
const busy = ref(true)
const error = ref('')
const schedules = ref<InstanceType<typeof SchedulePanel>>()
let sequence = 0
function openScan() {
  uni.navigateTo({ url: '/pages/precheck/index?scan=invoice' })
}
function openAgents() {
  uni.navigateTo({ url: '/pages/agents/index' })
}

async function refresh() {
  const id = ++sequence
  const active = requireUser()
  if (!active) return
  const hour = new Date(Date.now() + 8 * 3600000).getUTCHours()
  greeting.value = hour < 6 ? '夜深了' : hour < 12 ? '上午好' : hour < 18 ? '下午好' : '晚上好'
  busy.value = true
  error.value = ''
  claimUnread.value = 0
  desk.value = undefined
  saved.value = false
  try {
    const [me,config] = await Promise.all([getMe(),getModules()])
    if(id===sequence) modules.value=config
    if (id !== sequence) return
    user.value = me
    if (!hasApplications.value) tab.value = 'todo'
    if (teacher.value) saved.value = !!readDraft()
    if (business.value) {
      void unreadCount().then(r => { if (id === sequence) claimUnread.value = r.unread }).catch(() => {})
    }
    const data = await getWorkbench()
    if (id !== sequence) return
    desk.value = data
    updateBadge(data)
  } catch (e) {
    if (id === sequence) {
      updateBadge()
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
  <view v-if="user" class="desk">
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
            <view class="identity">{{ roles }}</view>
          </view>
        </view>
        <view v-if="desk" class="stats row">
          <button id="desk-stat-todo" hover-class="pressed" @tap="openClaims('todo')">
            <view class="number">{{ todo.length }}</view>待我处理
          </button>
          <button v-if="hasApplications" id="desk-stat-progress" hover-class="pressed" @tap="openClaims('progress')">
            <view class="number">{{ progress }}</view>申请进行中
          </button>
          <button id="desk-stat-day" hover-class="pressed" @tap="openCalendar(day)">
            <view class="number">{{ desk.todayCount }}</view>今日日程
          </button>
          <button v-if="teacher && !reviewer" id="home-scan" hover-class="pressed" @tap="openScan">
            <image src="/static/desk-scan.png" mode="aspectFit" />发票扫描
          </button>
          <button v-else-if="agentAccess(user)" id="desk-agents" hover-class="pressed" @tap="openAgents">
            <view v-if="desk.agentWallet" class="number">{{ desk.agentWallet.balance }}</view>
            <image v-else src="/static/desk-ke.png" mode="aspectFit" />
            {{ desk.agentWallet ? '可用积分' : '智能体中心' }}
          </button>
        </view>
        <view v-else-if="error" class="error between">
          <text class="wrap">{{ error }}</text>
          <button class="link" hover-class="pressed" @tap="refresh">重试</button>
        </view>
        <view v-else class="stats empty hint">正在更新工作台…</view>
      </view>
      <view class="card shortcuts">
        <view class="between">
          <view class="heading">常用服务</view>
          <navigator id="desk-apps" class="link row" url="/pages/apps/index" hover-class="pressed">
            全部应用 ›
          </navigator>
        </view>
        <DeskServices :user="user" :modules="modules" />
        <view v-if="repairs === 'dispatcher'" class="hint note">从「通知发布」跟进回执和催办，在「会议管理」创建会议、出示签到码。名册维护和报表导出请使用电脑端。</view>
        <view v-if="repairs === 'worker'" class="hint note">仅显示派给你的工单。收费项目须先获批准再施工。<text v-if="user.roles.includes('vendor')">请在「维修工单」绑定微信服务号，接收派单和催办。</text></view>
        <navigator v-if="saved" url="/pages/precheck/index?draft=1" class="between note link" hover-class="pressed">继续填写旧版草稿<view class="chevron" /></navigator>
      </view>
      <view class="card entries">
        <view class="between">
          <view class="row">
            <button id="desk-todo" class="tab" :class="{ active: tab === 'todo' }" @tap="tab = 'todo'">
              我的待办<text v-if="desk" class="num">{{ todo.length }}</text>
            </button>
            <button v-if="hasApplications" id="desk-mine" class="tab" :class="{ active: tab === 'mine' }" @tap="tab = 'mine'">我的申请</button>
          </view>
          <button id="desk-all" class="link" @tap="openClaims(tab)">查看全部 ›</button>
        </view>
        <view v-if="!entries.length" class="empty hint">
          <template v-if="busy">正在更新…</template>
          <button v-else-if="error" class="link" @tap="refresh">重新加载</button>
          <template v-else>{{ tab === 'mine' ? '暂无申请，提交后可在这里跟进进度' : '暂无待办事项' }}</template>
        </view>
        <DeskEntry v-for="row in entries" :key="row.kind + row.item.id" :row="row" />
      </view>
      <SchedulePanel ref="schedules" :day="day" compact />
      <view v-if="teacher" class="card">
        <view class="between">
          <view class="heading">按类别填报</view>
          <navigator id="desk-drafts" class="link" url="/pages/drafts/index" hover-class="pressed">报账草稿 ›</navigator>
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
.top { background: white; padding: 0 26rpx; box-sizing: content-box; height: 95rpx; border-bottom: 1px solid var(--line); }
.brand { font-size: 32rpx; font-weight: 700; }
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
.summary { overflow: hidden; background: #fff; border: 1px solid var(--line); border-radius: 28rpx; margin-bottom: 22rpx; }
.welcome { position: relative; overflow: hidden; background: linear-gradient(112deg, #e1f4ec, #cfedf0); color: #124b46; }
.landscape { position: absolute; width: 102%; right: -21%; bottom: -1rpx; opacity: .66; }
.partners { position: absolute; width: 42%; height: 98%; bottom: 0; right: 2%; }
.greet { position: relative; width: 59%; padding: 26rpx 4rpx 26rpx 28rpx; }
.date { font-size: 23rpx; white-space: nowrap; }
.date image { width: 28rpx; height: 28rpx; margin-right: 10rpx; flex-shrink: 0; }
.unit, .title, .identity { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.unit { margin-left: 14rpx; padding-left: 14rpx; line-height: 1.1; border-left: 1px solid #80afa8; }
.title { font-size: 40rpx; line-height: 1.4; font-weight: 700; margin: 12rpx 0 9rpx; }
.identity { display: inline-block; vertical-align: middle; font-size: 23rpx; color: #135950; font-weight: 600; padding: 4rpx 15rpx; border-radius: 18rpx; background: #ffffffc9; max-width: 100%; }
.stats { height: 122rpx; }
#desk-agents .number { color: #276ba5; font-size: 36rpx; line-height: 53rpx; overflow-wrap: anywhere; }
#home-scan image { display:block; box-sizing:border-box; width:46rpx; height:46rpx; padding:6rpx; margin:4rpx auto; background:var(--brand); border-radius:12rpx; }
#desk-agents image { display: block; margin: auto; width: 64rpx; height: 54rpx; }
.stats button { position: relative; flex: 1; text-align: center; color: var(--muted); font-size: 24rpx; }
.stats button + button::before { content: ''; position: absolute; height: 48rpx; left: 0; top: 50%; transform: translateY(-50%); border-left: 1px solid var(--line); }
.number { font-size: 41rpx; font-weight: 700; color: var(--brand); line-height: 1.3; }
.stats.empty { padding: 40rpx 0; }
.error { margin: 0; padding: 26rpx; }
.error .link { margin-left: 16rpx; flex-shrink: 0; }
.shortcuts { padding-top: 18rpx; padding-bottom: 24rpx; }
.shortcuts .link { font-size: 25rpx; padding: 8rpx 0; }
.note { margin-top: 20rpx; padding-top: 18rpx; border-top: 1px solid var(--line); }
.entries { padding-top: 6rpx; padding-bottom: 10rpx; }
.tab { padding: 20rpx 0; margin-right: 32rpx; font-weight: 600; color: var(--muted); font-size: 28rpx; border-radius: 0; border-bottom: 4rpx solid transparent; }
.tab.active { border-bottom-color: var(--brand); color: var(--brand); }
.num { background: var(--mist); color: var(--brand); padding: 3rpx 12rpx; border-radius: 25rpx; margin-left: 12rpx; font-size: 23rpx; }
.entries .link { font-size: 25rpx; color: #52726b; }
.entries .empty { padding: 45rpx 0; }
.categories { margin-top: 30rpx; }
.category { width: 20%; font-size: 24rpx; text-align: center; }
.category image { width: 70rpx; height: 70rpx; }
</style>
