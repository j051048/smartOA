<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue'
import { onHide, onPullDownRefresh, onShow } from '@dcloudio/uni-app'
import { errorText, getAgentCenter, requireUser } from '@/api'
import { agentAccess } from '@/desk-services'
import { agentBlock, agentIcons } from '@/agents'
import type { AgentCenter, AgentInfo } from '../../../../shared/agents'

const center = shallowRef<AgentCenter>()
const wallet = computed(() => center.value?.wallet)
const rules = ref(false)
const error = ref('')
const teacher = ref(false)
let sequence = 0
async function refresh() {
  const user = requireUser()
  if (!user) return
  const key = ++sequence
  center.value = undefined
  error.value = ''
  try {
    if (!agentAccess(user)) throw new Error('当前岗位不开放智能体服务。')
    const result = await getAgentCenter()
    if (sequence !== key) return
    center.value = result
    teacher.value = user.roles.includes('teacher')
  } catch (e) {
    if (sequence === key) error.value = errorText(e)
  }
}
onShow(refresh)
onHide(() => { sequence++ })
onPullDownRefresh(async () => {
  try { await refresh() } finally { uni.stopPullDownRefresh() }
})

function open(item: AgentInfo) {
  if (!center.value || agentBlock(item, center.value.wallet)) return
  uni.navigateTo({ url: '/pages/agent-run/index?code=' + item.code })
}
</script>

<template>
  <view class="sheet">
    <view v-if="error" class="card">
      <view class="error">{{ error }}</view>
      <button class="link actions" @tap="refresh">重新读取</button>
    </view>
    <view v-else-if="!center" class="empty hint">正在读取智能体服务…</view>
    <template v-else>
      <view class="panel">
        <view class="row">
          <view class="intro">
            <view class="heading">{{ wallet ? '我的智能体积分' : '全校智能体用量' }}</view>
            <view v-if="wallet" class="blurb">{{ wallet.month }} · 每月额度 {{ wallet.quota }} 分</view>
            <view v-else class="blurb">按部门、教师、智能体查看统计。额度与单价可在电脑端管理。</view>
          </view>
          <image src="/static/desk-ke.png" mode="aspectFit" />
        </view>
        <view v-if="wallet" class="row metrics">
          <view><view id="agent-balance">{{ wallet.balance }}</view>可用积分</view>
          <view><view>{{ wallet.charged - wallet.refunded }}</view>本月净消耗</view>
          <view><view>{{ wallet.bonus }}</view>本月补发</view>
        </view>
        <view class="between links">
          <button id="agent-rules" @tap="rules = !rules">计费规则 {{ rules ? '−' : '＋' }}</button>
          <navigator id="agent-usage" hover-class="pressed" url="/pages/agent-usage/index">{{ center.canReport ? '用量统计' : '用量与运行记录' }} ›</navigator>
        </view>
      </view>
      <view v-if="rules" class="notice">
        点击运行按当时单价扣分，调用失败自动退还。查看记录和刷新进度不重复扣分。每月按北京时间更新额度，积分与学校经费分开管理。
        <view v-if="wallet">本月已扣 {{ wallet.charged }} 分，已退 {{ wallet.refunded }} 分。</view>
      </view>
      <view class="between section">
        <text class="heading">{{ center.canManage ? '智能体与单价' : '我的智能体' }}</text>
        <button class="link" @tap="refresh">刷新</button>
      </view>
      <view class="card catalog">
        <button v-for="item in center.agents" :key="item.code" :id="'agent-' + item.code"
          class="row agent" hover-class="pressed" :disabled="!!agentBlock(item, center.wallet)" @tap="open(item)">
          <view class="icon" :class="item.code"><image :src="'/static/' + agentIcons[item.code] + '.png'" mode="aspectFit" /></view>
          <view class="intro">
            <view class="between"><text class="name">{{ item.name }}</text><text class="state">{{ item.price }} 分 / 次</text></view>
            <view class="address">{{ item.description }}</view>
            <view v-if="!center.canManage && agentBlock(item, center.wallet)" class="blocked">{{ agentBlock(item, center.wallet) }}</view>
            <view v-else-if="!item.enabled" class="blocked">已停用</view>
          </view>
          <view v-if="!agentBlock(item, center.wallet)" class="chevron" />
        </button>
        <view v-if="!center.agents.length" class="empty hint">当前岗位暂无智能体</view>
      </view>
      <navigator v-if="teacher" id="agent-manual" class="card manual" url="/pages/precheck/index">
        <view class="between">
        <view class="intro">
          <view class="name">直接填写报账单</view>
          <view class="address">手工填报、表内预审不消耗积分</view>
        </view>
        <view class="chevron" />
        </view>
      </navigator>
    </template>
  </view>
</template>

<style scoped>
.panel { background: linear-gradient(125deg, #07534c, #007965); color: #fff; padding: 23rpx 32rpx 0; border-radius: 28rpx; }
.panel image { width: 110rpx; height: 110rpx; margin-left: 14rpx; }
.intro { flex: 1; min-width: 0; }
.blurb { margin-top: 6rpx; font-size: 25rpx; color: #d4f4ec; }
.metrics { margin: 12rpx -18rpx 24rpx; text-align: center; color: #d4f4ec; font-size: 24rpx; }
.metrics > view { flex: 1; overflow-wrap: anywhere; }
.metrics view view { font-size: 40rpx; color: white; font-weight: 700; }
.links { font-size: 26rpx; border-top: 1px solid #ffffff45; }
.links button, .links navigator { padding: 20rpx 0; }
.section { margin: 32rpx 4rpx 18rpx; }
.catalog { padding-top: 0; padding-bottom: 0; }
.agent { padding: 28rpx 0; border-radius: 0; width: 100%; text-align: left; }
.agent + .agent { border-top: 1px solid var(--line); }
.icon { display: flex; align-items: center; justify-content: center; flex-shrink: 0; width: 78rpx; height: 78rpx; margin-right: 20rpx; border-radius: 20rpx; background: var(--mist); }
.icon image { width: 47rpx; height: 47rpx; }
.guide image { width: 71rpx; height: 71rpx; }
.guide { background: #e3f2fe; }
.contract { background: #e9eeff; }
.receipt { background: #fff3d9; }
.name { font-size: 29rpx; font-weight: 650; color: var(--ink); }
.address { margin-top: 8rpx; }
.blocked { font-size: 25rpx; color: #944722; margin-top: 8rpx; }
.chevron { margin-left: 20rpx; color: #8da09f; flex-shrink: 0; }
.manual .name, .manual .chevron { color: var(--brand); }
</style>
