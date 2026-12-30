<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue'
import { onHide, onPullDownRefresh, onShow } from '@dcloudio/uni-app'
import { errorText, getPurchases, requireUser } from '@/api'
import { formatCents } from '@/domain'
import { openPurchase } from '@/routing'
import { localTime } from '@/office'
import { purchaseStates, type PurchaseBoard } from '../../../../shared/purchases'

const board = shallowRef<PurchaseBoard>()
const query = ref('')
const mode = ref<'all' | 'todo' | 'mine' | 'hall'>('all')
const error = ref('')
let generation = 0
const list = computed(() => board.value?.rows ?? [])
const tabs = computed(() => [
  { key: 'all' as const, name: '全部', n: list.value.length },
  { key: 'todo' as const, name: '待办', n: list.value.filter(r => r.todo).length },
  { key: 'mine' as const, name: '我的', n: list.value.filter(r => r.mine).length },
  { key: 'hall' as const, name: '食堂', n: list.value.filter(r => r.hallId).length },
])
const rows = computed(() => list.value.filter(r => {
  if (mode.value === 'hall' ? !r.hallId : mode.value !== 'all' && !r[mode.value]) return false
  const term = query.value.trim().toLowerCase()
  return [r.title,r.no,r.supplier,r.hall,r.person,r.projectName,purchaseStates[r.state],r.task].some(t => t?.toLowerCase().includes(term))
}))
async function refresh() {
  if (!requireUser()) return
  const current = ++generation
  board.value = undefined
  error.value = ''
  try {
    const next = await getPurchases()
    if (current === generation) board.value = next
  } catch (e) {
    if (current === generation) error.value = errorText(e)
  }
}
onShow(refresh)
onHide(() => { generation++ })
onPullDownRefresh(() => { void refresh().finally(() => uni.stopPullDownRefresh()) })
</script>

<template>
  <view class="sheet">
    <view v-if="error" class="card error">{{ error }} <button class="link" @tap="refresh">重新读取</button></view>
    <view v-else-if="!board" class="empty hint">正在读取采购单…</view>
    <template v-else>
      <view class="header">
        <view class="between">
          <view class="row"><image src="/static/desk-he.png" mode="aspectFit" /><view class="heading">采购与对账</view></view>
          <navigator v-if="board.canApply" id="purchase-new" class="launch" url="/pages/purchase-create/index">＋ 采购申请</navigator>
        </view>
        <view class="hint">按采购单查看预算、验收批次和核销进度</view>
        <navigator id="purchase-stock" class="between stock" url="/pages/stock/index">
          <text class="link">物资库存</text><text class="hint">领用 · 盘点 · 查流水 ›</text>
        </navigator>
        <view class="modes">
          <button v-for="t in tabs" :key="t.key" :id="'purchase-filter-' + t.key" :class="{active:mode === t.key}" @tap="mode=t.key">
            {{ t.name }} <text>{{ t.n }}</text>
          </button>
        </view>
      </view>
      <view class="search row"><image src="/static/desk-search.png" />
        <input id="purchase-search" v-model="query" placeholder="搜采购单、供应商、食堂或项目" confirm-type="search" maxlength="100" />
        <button v-if="query" class="link" @tap="query=''">清空</button>
      </view>
      <view v-if="!rows.length" class="empty hint">{{ query ? '未找到匹配的采购单' : '暂无采购记录' }}</view>
      <button v-for="r in rows" :key="r.id" :id="'purchase-row-'+r.id" class="card ticket" hover-class="pressed" @tap="openPurchase(r.id)">
        <view class="between">
          <text class="address">{{ r.no }}</text>
          <text class="state" :class="{archived:r.state==='closed', rejected:r.state==='rejected'}">{{ purchaseStates[r.state] }}</text>
        </view>
        <view class="row">
          <view class="summary">
            <view class="heading">{{ r.title }}</view>
            <view class="address">{{ r.hall || '普通采购' }} · {{ r.supplier }}</view>
            <view class="address">{{ r.person }} · {{ localTime(r.createdAt) }}</view>
          </view>
          <view class="chevron" />
        </view>
        <view class="between foot">
          <text class="link">¥{{ formatCents(r.amountCents) }}</text>
          <text v-if="r.task && r.todo" class="link">{{ r.task }}</text>
          <text v-else class="hint">已核销 ¥{{ formatCents(r.spentCents) }}</text>
        </view>
      </button>
    </template>
  </view>
</template>

<style scoped>
@import '../../components/request-list.css';
.header image { width: 78rpx; height: 78rpx; }
.header .hint { margin-top: 10rpx; }
.stock { margin-top: 20rpx; background: #ffffffca; padding: 14rpx 20rpx; border-radius: 16rpx; }
.header .stock .hint { margin-top: 0; }
</style>
