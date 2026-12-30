<script setup lang="ts">
import { computed, ref } from 'vue'
import type { StockMovement, StockRow } from '../../../shared/purchases'
import { actionLabels } from '@/purchases'
import { quantity, stockEntries } from '@/stock'
import { localTime } from '@/office'
import { formatCents } from '@/domain'
import { openPurchase } from '@/routing'

const props=defineProps<{stocks:StockRow[];movements:StockMovement[];standalone?:boolean}>()
const emit=defineEmits<{act:[action:'issue'|'count',row:StockRow]}>()
const query=ref(''), expanded=ref(0)
const mode=ref<'all'|'onHand'|'empty'>('all')
const entries=computed(()=>stockEntries(props.stocks,props.movements,query.value))
const modes=computed(()=>[
  {key:'all' as const,label:'全部',count:entries.value.length},
  {key:'onHand' as const,label:'有库存',count:entries.value.filter(r=>r.stock.balanceMilli>0).length},
  {key:'empty' as const,label:'已用完',count:entries.value.filter(r=>r.stock.balanceMilli===0).length},
])
const rows=computed(()=>entries.value.filter(r=>mode.value==='all'||(mode.value==='empty'?r.stock.balanceMilli===0:r.stock.balanceMilli>0)))
</script>

<template>
  <view class="ledger">
    <view v-if="standalone">
      <view class="header">
        <view class="heading">物资库存</view>
        <view class="address">按采购批次登记。新物资请从已验收批次办理入库。</view>
        <view class="modes">
          <button v-for="m in modes" :key="m.key" :class="{active:mode===m.key}" @tap="mode=m.key">
            {{m.label}} <text>{{m.count}}</text>
          </button>
        </view>
      </view>
      <view class="search row"><image src="/static/desk-search.png"/>
        <input id="stock-search" v-model="query" maxlength="100" placeholder="搜物资、采购单、批次或领用人" confirm-type="search" />
        <button v-if="query" class="link" @tap="query=''">清空</button>
      </view>
      <view v-if="!rows.length" class="empty hint">{{query || mode!=='all' ? '没有匹配的库存记录' : '暂无可见的物资入库记录'}}</view>
    </view>
    <view v-else class="between">
      <text class="heading">物资台账 · {{stocks.length}} 项</text>
      <navigator url="/pages/stock/index" class="link">全部库存 ›</navigator>
    </view>
    <view v-for="entry in rows" :key="entry.stock.id" :id="'stock-row-'+entry.stock.id" :class="standalone?'card':'bottom'">
      <view class="between">
        <text class="heading wrap">{{entry.stock.name}}</text>
        <text class="stock-total wrap">{{quantity(entry.stock.balanceMilli)}} {{entry.stock.unit}}</text>
      </view>
      <view class="address wrap">{{entry.stock.spec || '未填规格'}} · {{entry.stock.hall || entry.stock.unitName}}</view>
      <view class="address wrap">批次 {{entry.stock.batchNo}} · 入库 ¥{{formatCents(entry.stock.amountCents)}}</view>
      <view v-if="standalone" class="address wrap">{{entry.stock.supplier}} · <text class="link" @tap="openPurchase(entry.stock.purchaseId)">{{entry.stock.purchaseNo}} ›</text></view>
      <view class="metrics">
        <view>入库<view>{{quantity(entry.stock.quantityMilli)}}</view></view>
        <view>领用<view>{{quantity(entry.stock.issuedMilli)}}</view></view>
        <view>盘点调整<view>{{quantity(entry.stock.adjustmentMilli,true)}}</view></view>
      </view>
      <view v-if="entry.stock.canManage" class="row buttons">
        <button class="button secondary" :id="'purchase-count-'+entry.stock.id" @tap="emit('act','count',entry.stock)">库存盘点</button>
        <button class="button" :id="'purchase-issue-'+entry.stock.id" :disabled="!entry.stock.balanceMilli" @tap="emit('act','issue',entry.stock)">领用出库</button>
      </view>
      <button :id="'stock-history-'+entry.stock.id" class="link history" @tap="expanded=expanded===entry.stock.id?0:entry.stock.id">
        {{expanded===entry.stock.id ? '收起' : '查看'}}流水 · {{entry.events.length}} 条
      </button>
      <view v-if="expanded===entry.stock.id">
        <view v-for="e in entry.events" :key="e.id" :id="'stock-movement-'+e.id" class="event wrap">
          <view class="between"><text>{{actionLabels[e.action]}}</text><text class="link">{{quantity(e.deltaMilli,true)}} {{entry.stock.unit}}</text></view>
          <view class="address">{{quantity(e.beforeMilli)}} → {{quantity(e.afterMilli)}} · {{e.actor}} · {{localTime(e.createdAt)}}</view>
          <view v-if="e.recipient" class="hint">领用人 {{e.recipient}}</view>
          <view class="hint">{{e.note}}</view>
        </view>
      </view>
    </view>
  </view>
</template>

<style scoped>
@import './request-list.css';
@import './request-detail.css';
.stock-total { color:var(--brand); text-align:right; font-weight:700; font-size:32rpx; }
.between { gap:16rpx; }
.history { padding:20rpx 0; }
.metrics { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); padding:16rpx; background:#f4f8f7; border-radius:16rpx; margin-top:18rpx; gap:10rpx; font-size:25rpx; color:var(--muted); }
.metrics view view { font-size:29rpx; font-weight:650; color:var(--ink); overflow-wrap:anywhere; }
</style>
