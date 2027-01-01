<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue'
import { onLoad, onPullDownRefresh, onShow, onHide } from '@dcloudio/uni-app'
import { errorText, getAgentCenter, getAgentUsage, requireUser } from '@/api'
import { agentAccess } from '@/desk-services'
import { dateIssue, dimensions, runStates, usageTime } from '@/agents'
import type { AgentDimension, AgentUsage, AgentCall } from '../../../../shared/agents'

const report = shallowRef<AgentUsage>()
import { usagePoints } from '../../../../shared/activity'
const trend=computed(()=>{
  const data=report.value
  if(!data?.daily?.length) return []
  const points=usagePoints(data.from,data.to,data.daily)
  const max=Math.max(1,...points.map(p=>p.values[1]||0))
  return points.map(p=>({label:p.label,calls:p.values[0],net:p.values[1],width:(p.values[1]||0)*100/max+'%'}))
})
const showTrend=ref(false)
const mine = ref(false)
const canReport = ref(false)
const canSwitch = ref(false)
const today = ref('')
const from = ref('')
const to = ref('')
const group = ref<AgentDimension>('agent')
const key = ref('')
const owner = ref(0)
const busy = ref(false)
const error = ref('')
const personal = computed(() => !canReport.value || mine.value)
const selected = computed(() => report.value?.groups.find(row => row.key === key.value)?.label || '')
const pages = computed(() => Math.ceil((report.value?.total ?? 0) / 20))
let sequence = 0

async function refresh(page = 1) {
  const user = requireUser()
  if (!user) return
  const id = ++sequence
  owner.value = user.id
  report.value = undefined
  error.value = ''
  busy.value = true
  try {
    if (!agentAccess(user)) throw new Error('当前岗位不可访问智能体用量。')
    if (!today.value) {
      const center = await getAgentCenter()
      if (id !== sequence) return
      today.value = center.today
      from.value = center.today.slice(0, 8) + '01'
      to.value = center.today
      canReport.value = center.canReport
      canSwitch.value = !!center.wallet
      mine.value = !canReport.value || mine.value && !!center.wallet
      group.value = personal.value ? 'agent' : 'unit'
    }
    const issue = dateIssue(from.value, to.value)
    if (issue) throw new Error(issue)
    const value = await getAgentUsage({
      from: from.value, to: to.value, group: group.value, key: key.value, page,
      ...(personal.value ? { mine: true } : {}),
    })
    if (sequence !== id) return
    if (personal.value && value.rows.some(row => row.userId !== user.id)) throw new Error('请重新登录后查看个人用量。')
    report.value = value
  } catch (e) {
    if (id === sequence) error.value = errorText(e)
  } finally { if (id === sequence) busy.value = false }
}

function range(which: 'from' | 'to', event: { detail: { value: string } }) {
  if (which === 'from') from.value = event.detail.value
  else to.value = event.detail.value
  select()
}
function scope() {
  mine.value = !mine.value
  group.value = mine.value ? 'agent' : 'unit'
  select()
}
function select(value = '') {
  key.value = key.value === value ? '' : value
  void refresh()
}
function changeGroup(value: AgentDimension) {
  group.value = value
  select()
}
function details(row: AgentCall) {
  if (row.userId === owner.value) uni.navigateTo({ url: '/pages/agent-run/index?id=' + row.id })
}
function copy() {
  const result = report.value
  if (!result) return
  const rows = result.groups.map(g => [
    g.label.replace(/[\t\r\n]/g, ' ').replace(/^([=+@-])/, "'$1"), g.calls, g.success, g.running, g.charged, g.refunded, g.net,
  ].join('\t'))
  uni.setClipboardData({
    data: [result.from + ' 至 ' + result.to, dimensions[result.group] + '\t调用次数\t成功\t运行中\t扣分\t退回\t净消耗', ...rows].join('\n'),
    fail: () => uni.showToast({ icon: 'none', title: '复制失败，请检查权限' }),
  })
}
onLoad(query => { mine.value = query?.mine === '1' })
onShow(() => { void refresh() })
onHide(() => { sequence++ })
onPullDownRefresh(async () => {
  try { await refresh() } finally { uni.stopPullDownRefresh() }
})
</script>

<template>
  <view class="sheet">
    <view v-if="today" class="card overview">
      <view class="between">
        <view class="heading">{{ personal ? '我的用量' : '全校用量' }}</view>
        <button v-if="canReport && canSwitch" class="link" id="usage-scope" @tap="scope">{{ personal ? '查看全校' : '只看本人' }}</button>
        <button v-else class="link" :disabled="busy" @tap="refresh()">刷新</button>
      </view>
      <view class="row range">
        <picker id="usage-from" mode="date" :value="from" :end="to" @change="range('from', $event)">
          <view>{{ from }} ▾</view>
        </picker>
        <text>至</text>
        <picker id="usage-to" mode="date" :value="to" :start="from" :end="today" @change="range('to', $event)">
          <view>{{ to }} ▾</view>
        </picker>
      </view>
      <view v-if="!personal" class="modes">
        <button v-for="(label, code) in dimensions" :key="code" :id="'usage-' + code" :class="{ active: group === code }"
          @tap="changeGroup(code)">{{ label }}</button>
      </view>
      <view v-if="report" class="metrics row" id="usage-totals">
        <view><view>{{ report.totals.calls }}</view>调用次数</view>
        <view><view>{{ report.totals.success }}</view>成功次数</view>
        <view><view class="accent">{{ report.totals.net }}</view>净消耗</view>
      </view>
      <view v-if="report" class="address rule">扣分 {{ report.totals.charged }} · 已退 {{ report.totals.refunded }} · 运行中 {{ report.totals.running }} 次</view>
    </view>
    <view v-if="error" class="card error">{{ error }}<button class="link actions" @tap="refresh()">重新读取</button></view>
    <view v-else-if="busy" class="empty hint">正在统计用量…</view>
    <template v-else-if="report">
      <view v-if="report.groups.length" class="card list">
        <button v-for="g in report.groups" :key="g.key" :data-key="g.key" class="usage-group row"
          :class="{ selected: g.key === key }" @tap="select(g.key)">
          <view class="icon"><image :src="group === 'agent' ? '/static/desk-ke.png' : group === 'user' ? '/static/desk-user.png' : '/static/desk-doc.png'" mode="aspectFit" /></view>
          <view class="intro">
            <view class="name wrap">{{ g.label }}</view>
            <view class="address">{{ g.calls }} 次调用 · {{ g.success }} 次成功 · 退回 {{ g.refunded }} 分</view>
          </view>
          <text class="state">{{ g.net }} 分</text><view class="chevron" />
        </button>
      </view>
      <view class="hint rule">净消耗含运行中的预扣积分，失败后退还。点击分组筛选下方明细。</view>
      <button v-if="report.groups.length" class="copy" @tap="copy">复制统计表</button>
      <view class="between section">
        <view class="name">{{ selected || '全部调用' }} · {{ report.total }} 条</view>
        <button v-if="key" class="link" @tap="select()">清除筛选</button>
      </view>
      <view v-if="trend.length" class="card usage-trend">
        <button class="between" :aria-expanded="showTrend" @tap="showTrend=!showTrend">
          <text>调用与净积分趋势</text><text class="link">{{showTrend?'收起':'展开'}}</text>
        </button>
        <view v-if="showTrend">
          <view v-for="point in trend" :key="point.label" class="row trend-item">
            <text>{{point.label}}</text><view class="meter"><view :style="{width:point.width}"/></view>
            <text>{{point.calls}} 次 · {{point.net}} 分</text>
          </view>
        </view>
      </view>
      <view v-if="report.rows.length" class="card list">
        <button v-for="r in report.rows" :key="r.id" :id="'usage-row-' + r.id" class="row detail" hover-class="pressed"
          :disabled="r.userId !== owner" @tap="details(r)">
          <view class="intro">
            <view class="name wrap">{{ r.name }}</view>
            <view v-if="!personal" class="address">{{ r.unit }} · {{ r.person }}</view>
            <view class="address">#{{ r.id }} · {{ usageTime(r.createdAt) }}</view>
          </view>
          <view class="right">
            <view class="name">{{ runStates[r.state] }}</view>
            <view class="address">扣 {{ r.charged }} · 退 {{ r.refunded }}</view>
          </view>
          <view v-if="r.userId === owner" class="chevron" />
        </button>
      </view>
      <view v-else class="empty card hint">所选范围暂无运行记录。</view>
      <view v-if="pages > 1" class="between pager">
        <button class="link" :disabled="report.page <= 1" @tap="refresh(report.page - 1)">上一页</button>
        <text>{{ report.page }} / {{ pages }}</text>
        <button class="link" :disabled="report.page >= pages" @tap="refresh(report.page + 1)">下一页</button>
      </view>
    </template>
  </view>
</template>

<style scoped>
@import '../../components/request-list.css';
.range { margin-top: 22rpx; gap: 14rpx; }
.range picker { flex: 1; background: #f2f6f6; border-radius: 14rpx; padding: 16rpx 0; font-size: 26rpx; text-align: center; }
.modes { background: #eaf2ef; border-radius: 18rpx; padding: 7rpx; margin-top: 18rpx; }
.metrics { margin-top: 22rpx; }
.metrics > view { flex: 1; text-align: center; color: var(--muted); font-size: 25rpx; }
.metrics view view { font-size: 38rpx; font-weight: 650; color: var(--ink); overflow-wrap: anywhere; }
.metrics view .accent { color: var(--brand); }
.rule { margin-top: 20rpx; text-align: center; }
.list { padding-top: 0; padding-bottom: 0; }
.list button { padding: 24rpx 0; width: 100%; border-radius: 0; text-align: left; gap: 16rpx; }
.list button + button { border-top: 1px solid var(--line); }
.intro { flex: 1; min-width: 0; }
.name { color: var(--ink); font-size: 28rpx; font-weight: 650; }
.icon { background: #e6f4f5; padding: 10rpx; border-radius: 18rpx; }
.icon image { display: block; width: 50rpx; height: 50rpx; }
.selected .name, .selected .chevron { color: var(--brand); }
.selected .state { background: var(--brand); color: white; }
.chevron { margin-right: 4rpx; color: #8da09f; }
.right { text-align: right; }
.copy { margin-top: 20rpx; padding: 20rpx; text-align: center; background: white; border: 1px solid var(--line); border-radius: 18rpx; color: var(--brand); font-weight: 650; }
.section { margin: 32rpx 4rpx 18rpx; gap: 12rpx; }
.section button { flex-shrink: 0; }
.pager { margin: 25rpx 0; }
.pager button[disabled] { opacity: .45; }
.usage-trend button{width:100%;font-weight:600}
.trend-item{gap:14rpx;font-size:24rpx;padding:10rpx 0}
.meter{flex:1;background:#e2f1ec;height:12rpx;border-radius:8rpx;overflow:hidden}
.meter view{height:100%;background:#197365}
</style>
