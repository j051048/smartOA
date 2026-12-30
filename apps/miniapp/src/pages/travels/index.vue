<script setup lang="ts">
import { computed,ref,shallowRef } from 'vue'
import { onHide,onPullDownRefresh,onShow } from '@dcloudio/uni-app'
import { errorText,getTravels,requireUser } from '@/api'
import { openTravel } from '@/routing'
import { formatCents } from '@/domain'
import { matches } from '@/workbench'
import { travelDays,travelStates,type TravelBoard } from '../../../../shared/travel'

const board=shallowRef<TravelBoard>()
const query=ref(''),error=ref(''),mode=ref<'all'|'mine'|'todo'>('all')
let generation=0
const list=computed(()=>board.value?.rows || [])
const tabs=computed(()=>[
  {key:'all' as const,name:'全部',n:list.value.length},
  {key:'mine' as const,name:'我的',n:list.value.filter(r=>r.mine).length},
  {key:'todo' as const,name:'待办理',n:list.value.filter(r=>r.todo).length},
])
const rows=computed(()=>list.value.filter(item=>(mode.value==='all'||item[mode.value]) && matches({kind:'travel',item},query.value)))
async function load(){
  if(!requireUser()) return
  const current=++generation
  error.value=''
  board.value=undefined
  try {
    const next=await getTravels()
    if(current===generation)board.value=next
  }catch(e){if(current===generation)error.value=errorText(e)}
}
onShow(load)
onHide(()=>{generation++})
onPullDownRefresh(()=>void load().finally(()=>uni.stopPullDownRefresh()))
</script>
<template>
  <view class="sheet">
    <view v-if="error" class="card error">{{error}} <button class="link" @tap="load">重新读取</button></view>
    <view v-else-if="!board" class="empty hint">正在读取差旅单…</view>
    <template v-else>
      <view class="header">
        <view class="between">
          <view class="heading">差旅与借款</view>
          <navigator v-if="board.canApply && board.policy.version" id="travel-new" class="launch" url="/pages/travel-create/index">＋ 出差申请</navigator>
        </view>
        <view v-if="!board.policy.version" class="hint">学校尚未发布出差标准，请联系财务。</view>
        <view v-else class="hint">出发前申请，返程后从原单报销并抵扣借款。</view>
        <view class="modes">
          <button v-for="t in tabs" :key="t.key" :id="'travel-filter-'+t.key" :class="{active:mode===t.key}" @tap="mode=t.key">{{t.name}} <text>{{t.n}}</text></button>
        </view>
      </view>
      <view class="search row"><image src="/static/desk-search.png" />
        <input id="travel-search" v-model="query" maxlength="100" placeholder="搜差旅单、目的地、项目或人员" confirm-type="search" />
        <button v-if="query" class="link" @tap="query=''">清空</button>
      </view>
      <view v-if="!rows.length" class="empty hint">{{query?'没有符合条件的差旅单':'暂无差旅单'}}</view>
      <button v-for="r in rows" :key="r.id" :id="'travel-row-'+r.id" class="ticket card" hover-class="pressed" @tap="openTravel(r.id)">
        <view class="between">
          <text class="address">{{r.no}}</text>
          <text class="state" :class="{archived:r.state==='closed',rejected:['returned','refund','rejected'].includes(r.state)}">{{travelStates[r.state]}}</text>
        </view>
        <view class="row">
          <view class="summary wrap">
            <view class="heading">{{r.origin}} → {{r.destination}}</view>
            <view class="address">{{r.start}} 至 {{r.end}} · {{travelDays(r.start,r.end)}} 天</view>
            <view class="address">{{r.person}} · {{r.projectName}}</view>
          </view>
          <view class="chevron" />
        </view>
        <view class="between foot">
          <text>{{r.claimCents?'报销':'申请'}} ¥{{formatCents(r.claimCents||r.amountCents)}}</text>
          <text v-if="r.todo && r.task" class="link">{{r.task}}</text>
          <text v-else-if="r.paidCents" class="hint">借款 ¥{{formatCents(r.paidCents)}}</text>
        </view>
      </button>
    </template>
  </view>
</template>
<style scoped>
@import '../../components/request-list.css';
.header .hint {margin-top:14rpx}
</style>
