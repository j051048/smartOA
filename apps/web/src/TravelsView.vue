<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { ElButton } from 'element-plus'
import { ArrowLeft, ArrowRight, ChevronRight, Luggage, Plus, RefreshCw, Search, SlidersHorizontal } from '@lucide/vue'
import { travelStates, type TravelBoard } from '../../shared/travel'
import { request, errorText } from './api'
import { createReadGuard } from './scoped-read'
import { yuan } from './travel'
import TravelDrawer from './TravelDrawer.vue'

const props=defineProps<{mine:boolean;focusId?:number}>()
const emit=defineEmits<{opened:[];changed:[];claim:[id:number]}>()
const drawer=ref<InstanceType<typeof TravelDrawer>>()
const board=shallowRef<TravelBoard>()
const guard=createReadGuard()
const busy=ref(false), failure=ref(''), scope=ref('all'), state=ref(''), query=ref(''), page=ref(1)
const all=computed(()=>(board.value?.rows??[]).filter(r=>!props.mine||r.mine))
const outstanding=(r:TravelBoard['rows'][number])=>Math.max(0,r.paidCents-r.offsetCents-r.returnedCents)
const tabs=computed(()=>[
  {key:'all',label:props.mine?'我的差旅':'全部差旅',rows:all.value},
  {key:'todo',label:'待我办理',rows:all.value.filter(r=>r.todo)},
  {key:'debt',label:'未清借款',rows:all.value.filter(r=>outstanding(r)>0)},
])
const filtered=computed(()=>{
  const items=tabs.value.find(t=>t.key===scope.value)?.rows??[]
  const words=query.value.trim().toLowerCase().split(/\s+/)
  return items.filter(r=>{
    if(state.value && state.value!==r.state)return false
    const text=[r.no,r.claimNo,r.archiveNo,r.person,r.unit,r.origin,r.destination,r.projectName,r.projectCode,r.reason].join(' ').toLowerCase()
    return words.every(w=>text.includes(w))
  })
})
const pages=computed(()=>Math.max(1,Math.ceil(filtered.value.length/12)))
const rows=computed(()=>filtered.value.slice((page.value-1)*12,page.value*12))
watch([scope,query,state],()=>{page.value=1})
watch(pages,n=>{page.value=Math.min(n,page.value)})
async function read(silent=false){
  const ticket=guard.begin()
  busy.value=!silent
  failure.value=''
  try{
    const result=await request<TravelBoard>('travels',undefined,undefined,ticket.signal)
    if(guard.accepts(ticket))board.value=result
  }catch(e){
    if(guard.accepts(ticket)){board.value=undefined;failure.value=errorText(e)}
  }finally{if(guard.accepts(ticket))busy.value=false}
}
function changed(){emit('changed');void read(true)}
function focus(id?:number){
  if(id&&drawer.value){void drawer.value.show(id);emit('opened')}
}
watch(()=>props.focusId,focus)
onMounted(()=>{void read();focus(props.focusId)})
onScopeDispose(guard.cancel)
defineExpose({sync:()=>{if(!drawer.value?.open)void read(true)},canLeave:()=>drawer.value?.canLeave()??true})
</script>

<template>
  <section v-if="board" class="policy">
    <span class="tool"><Luggage :size="22"/></span>
    <div v-if="board.policy.version">
      <strong>现行出差标准 · 第 {{ board.policy.version }} 版</strong>
      <p>住宿 {{yuan(board.policy.lodgingCents)}} / 晚　伙食 {{yuan(board.policy.mealCents)}} / 天　市内交通 {{yuan(board.policy.localCents)}} / 天</p>
      <p>最长 {{board.policy.maxDays}} 天 · 预借款不超过申请金额的 {{board.policy.advancePercent}}%</p>
    </div>
    <div v-else>
      <strong>出差标准尚未发布</strong>
      <p>{{board.canConfigure?'请先设置每日费用上限、最长天数和预借款比例。':'请联系财务发布标准后再申请。'}}</p>
    </div>
    <button v-if="board.canConfigure" id="travel-policy" class="text-link" @click="drawer?.show('policy')">
      <SlidersHorizontal :size="16"/>配置标准
    </button>
  </section>
  <section class="panel data-panel">
    <div class="panel-title">
      <div class="case-tabs">
        <button v-for="t in tabs" :key="t.key" :aria-pressed="scope===t.key" :id="'travel-tab-'+t.key" @click="scope=t.key;state=''">
          {{t.label}}<span>{{t.rows.length}}</span>
        </button>
      </div>
      <ElButton v-if="board?.canApply && board.policy.version" id="travel-create" type="primary" @click="drawer?.show('apply')">
        <Plus :size="17"/>新建差旅申请
      </ElButton>
    </div>
    <div class="filters">
      <label class="search-box"><Search :size="16"/><input v-model="query" id="travel-search" type="search" aria-label="搜索差旅" maxlength="100" placeholder="单号、地点、人员或项目"/></label>
      <select v-model="state" aria-label="办理状态">
        <option value="">全部状态</option>
        <option v-for="(label,k) in travelStates" :key="k" :value="k">{{label}}</option>
      </select>
      <button class="text-link" :disabled="busy" @click="read();emit('changed')"><RefreshCw :size="15"/>刷新</button>
    </div>
    <p class="error result-placeholder" role="alert" v-if="failure">{{failure}}</p>
    <p v-else-if="busy" class="result-placeholder">正在读取差旅单…</p>
    <div v-else-if="!rows.length" class="empty">
      <span class="tool"><Luggage :size="26"/></span>
      <template v-if="query.trim() || state">
        <h3>没有符合条件的差旅单</h3>
        <button class="text-link" @click="query='';state=''">清除筛选</button>
      </template>
      <h3 v-else-if="scope === 'todo'">暂无待你办理的差旅申请</h3>
      <h3 v-else-if="scope === 'debt'">暂无未清借款</h3>
      <template v-else>
        <h3>暂无差旅申请</h3>
        <p v-if="board?.canApply && board.policy.version">选择年度项目并填写出差计划，提交后预占预计费用。</p>
        <p v-else-if="mine">提交后的差旅申请和借款进度会显示在这里。</p>
        <p v-else>你有权限查看的差旅申请会显示在这里。</p>
      </template>
    </div>
    <div v-else>
      <button v-for="r in rows" :id="'travel-row-'+r.id" :key="r.id" class="case-row" @click="drawer?.show(r.id)">
        <span class="tool"><Luggage :size="18"/></span>
        <span class="summary"><strong>{{r.origin}} → {{r.destination}}</strong><small>{{r.no}} · {{r.start}} 至 {{r.end}}</small></span>
        <span class="names">{{r.person}} · {{r.unit}}<small>{{r.projectName}}</small></span>
        <span class="price">{{yuan(r.claimCents || r.amountCents)}}<small>{{r.claimCents?'报销':'预计'}}金额 · 借款 {{yuan(r.paidCents || r.advanceCents)}}</small></span>
        <span class="state"><span class="tag" :class="{amber:r.todo,rejected:r.state==='rejected',neutral:!r.todo&&r.state!=='closed'}">{{r.task||travelStates[r.state]}}</span>
          <small v-if="outstanding(r)>0" class="late">待冲还 {{yuan(outstanding(r))}}</small>
          <small v-else>{{r.archiveNo||r.claimNo}}</small>
        </span>
        <ChevronRight class="next" :size="17"/>
      </button>
      <div class="table-footer">
        <span>共 {{filtered.length}} 笔</span>
        <div class="row-actions">
          <button class="icon-link" :disabled="page===1" aria-label="上一页" @click="page--"><ArrowLeft/></button>
          <span>{{page}} / {{pages}}</span>
          <button class="icon-link" :disabled="page===pages" aria-label="下一页" @click="page++"><ArrowRight/></button>
        </div>
      </div>
    </div>
  </section>
  <TravelDrawer ref="drawer" :board="board" @changed="changed" @claim="emit('claim',$event)"/>
</template>

<style scoped src="./case-list.css"></style>
<style scoped>
.policy{display:flex;align-items:center;gap:18px;padding:18px 22px;background:linear-gradient(115deg,#e1f5ef,#edf5fc);color:#184c4d;border-radius:16px;margin:0 0 18px}
.policy .tool{width:48px;height:48px;background:white;color:var(--teal)}
.policy p{margin:6px 0 0;font-size:13px;color:#48696a;line-height:1.55}
.policy button{margin-left:auto;white-space:nowrap}
.search-box{flex:1;max-width:430px}
@media(min-width:811px){.case-row{grid-template-columns:auto 1.6fr 1fr 1fr 1fr auto}}
@media(max-width:810px){.policy{flex-wrap:wrap;gap:8px;padding:14px}.policy button{margin-left:0}.search-box{flex-basis:100%}}
</style>
