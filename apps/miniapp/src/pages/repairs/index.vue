<script setup lang="ts">
import { computed, ref } from 'vue'
import { onPullDownRefresh, onShow } from '@dcloudio/uni-app'
import { currentUser, errorText, listRepairs, requireUser } from '@/api'
import { repairRole, localTime } from '@/office'
import { repairMatches, repairStates, type RepairRow } from '@/repairs'
import { openRepair } from '@/routing'
import { formatCents } from '@/domain'
import OfficialBinding from '@/components/OfficialBinding.vue'
import { alertCounts, inAlert, deliveryIssue, deliveryLabels, type Alert } from '../../../../shared/repair-service'

const user = currentUser()
const role = user ? repairRole(user) : ''
const title = { dispatcher: '报修派单', worker: '维修工单', reviewer: '维修费用审批', reporter: '校园报修', '': '校园报修' }[role]
const busy = ref(false)
const error = ref('')
const rows = ref<RepairRow[]>([])
const query = ref('')
const mode = ref<'all' | 'todo' | 'overdue'>('all')
const alert = ref<Alert | ''>('')
const warnings = computed(() => alertCounts(rows.value))
function chooseAlert(key: Alert) {
  mode.value = 'all'
  alert.value = alert.value === key ? '' : key
}
const tabs = computed(() => [
  { key: 'all' as const, name: '全部', count: rows.value.length },
  { key: 'todo' as const, name: '待我处理', count: rows.value.filter(r => r.todo).length },
  { key: 'overdue' as const, name: '超时', count: rows.value.filter(r => r.overdue).length },
])
const visible = computed(() => rows.value.filter(r => (mode.value === 'all' || r[mode.value]) && inAlert(r, alert.value) && repairMatches(r, query.value)))
let generation = 0
async function refresh() {
  const me = requireUser()
  if (!me) return
  const id = ++generation
  error.value = ''
  rows.value = []
  if (!repairRole(me)) { error.value = '当前账号没有工单权限。'; return }
  busy.value = true
  try {
    const data = await listRepairs()
    if (id === generation) rows.value = data
  } catch (e) {
    if (id === generation) error.value = errorText(e)
  } finally {
    if (id === generation) busy.value = false
  }
}
onShow(refresh)
onPullDownRefresh(async () => {
  try { await refresh() } finally { uni.stopPullDownRefresh() }
})
</script>

<template>
  <view class="sheet">
    <view class="header">
      <view class="between">
        <view class="row">
          <image src="/static/repair.png" />
          <view class="heading">{{ title }}</view>
        </view>
        <navigator v-if="role === 'reporter'" id="repair-create" class="launch" url="/pages/repair/index?new=1" hover-class="pressed">＋ 发起报修</navigator>
        <button v-else class="link" hover-class="pressed" :disabled="busy" @tap="refresh">刷新</button>
      </view>
      <view class="modes">
        <button v-for="tab in tabs" :key="tab.key" :data-repair-filter="tab.key" :class="{ active: !alert && mode === tab.key }" hover-class="pressed" @tap="alert = ''; mode = tab.key">
          {{ tab.name }} <text>{{ tab.count }}</text>
        </button>
      </view>
      <view v-if="role === 'dispatcher'" class="modes alerts">
        <button v-for="w in warnings" :key="w.key" :data-repair-alert="w.key" :class="{ active: alert === w.key }" hover-class="pressed" @tap="chooseAlert(w.key)">
          {{ w.name }} <text>{{ w.count }}</text>
        </button>
      </view>
    </view>
    <OfficialBinding v-if="user?.roles.includes('vendor')" />
    <view class="row search">
      <image src="/static/desk-search.png" />
      <input id="repair-search" v-model="query" maxlength="120" placeholder="搜索工单号、地点、事项或人员" confirm-type="search" />
      <button v-if="query" class="link" @tap="query = ''">清空</button>
    </view>
    <view v-if="busy" class="empty hint">正在更新工单…</view>
    <view v-else-if="error" class="card">
      <view class="error">{{ error }}</view>
      <button class="link actions" @tap="refresh">重新加载</button>
    </view>
    <view v-else-if="!visible.length" class="card empty">
      <view class="heading">{{ query || alert ? '没有匹配的工单' : mode === 'all' ? '暂无工单' : mode === 'todo' ? '暂无待办工单' : '暂无超时工单' }}</view>
      <view v-if="!rows.length" class="hint">{{ role === 'reporter' ? '点击「发起报修」，填写地点并上传照片。' : '新工单将显示在这里，下拉可刷新。' }}</view>
      <button v-else class="link actions" @tap="alert = ''; mode = 'all'; query = ''">查看全部</button>
    </view>
    <button v-for="item in visible" :key="item.id" :data-repair-id="item.id" class="card ticket" hover-class="pressed" @tap="openRepair(item.id)">
      <view class="between">
        <view class="address">{{ item.no }}</view>
        <text class="state" :class="{ rejected: item.overdue, archived: item.todo }">{{ item.overdue ? '超时 · ' : '' }}{{ repairStates[item.state] }}</text>
      </view>
      <view class="row">
        <view class="summary">
          <view class="heading wrap">{{ item.title }}</view>
          <view class="address">{{ item.place }} · {{ item.applicant }}</view>
        </view>
        <view class="chevron" />
      </view>
      <view class="between foot">
        <text class="hint">{{ item.worker || '未派单' }} · {{ localTime(item.updatedAt).slice(5) }}</text>
        <text v-if="item.amountCents" class="link">¥{{ formatCents(item.amountCents) }}</text>
        <text v-else-if="item.todo" class="link">待我处理</text>
      </view>
      <view v-if="item.followup?.dueAt" class="address">办理截止 {{ localTime(item.followup.dueAt) }} · 已提醒 {{ item.followup.count }} 次</view>
      <view v-if="role === 'dispatcher' && item.followup?.declined" class="address orange">已拒接，请重新派单</view>
      <view v-if="role === 'dispatcher' && item.followup?.needsReassign" class="address orange">授权失效，请重新派单</view>
      <view v-if="role === 'dispatcher' && item.followup && deliveryLabels[item.followup.delivery]" class="address" :class="{ orange: deliveryIssue(item.followup) }">
        {{ deliveryLabels[item.followup.delivery] }}
      </view>
    </button>
  </view>
</template>

<style scoped>
@import '../../components/request-list.css';
.alerts { margin-top: 10rpx; }
.alerts button { font-size: 24rpx; }
.alerts text, .ticket .orange { color: #9b4019; }
</style>
