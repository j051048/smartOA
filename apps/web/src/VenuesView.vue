<script setup lang="ts">
import { computed, onBeforeUnmount, ref, onMounted, watch } from 'vue'
import { ElButton } from 'element-plus'
import { ArrowLeft, ArrowRight, CalendarSearch, ChevronRight, ClipboardCheck, Landmark, Plus, RefreshCw, Search } from '@lucide/vue'
import { useCaseList } from './use-case-list'
import { localTime } from './office'
import { interval } from './leaves'
import { states, keywords, hoursLabel, type BookingRow, type Venue, type VenueCatalog } from './venues'
import { errorText, request } from './api'
import { createReadGuard } from './scoped-read'
import BookingDrawer from './BookingDrawer.vue'
import VenueEditor from './VenueEditor.vue'

const props=defineProps<{admin:boolean;focusId?:number}>()
const emit=defineEmits<{opened:[];changed:[]}>()
const booking=ref<InstanceType<typeof BookingDrawer>>()
const editor=ref<InstanceType<typeof VenueEditor>>()
const { loading, failure, filter, keyword, state, page, scope, visible, pages, rows, read } =
  useCaseList<BookingRow>('bookings',()=>!props.admin,(row,text)=>keywords(row).toLowerCase().includes(text.trim().toLowerCase()))
const managing=ref(false), query=ref(''), catalogError=ref(''), catalogLoading=ref(false)
const venues=ref<Venue[]>([])
const guard=createReadGuard()
const rooms=computed(()=>venues.value.filter(v=>(v.name+' '+v.location).toLowerCase().includes(query.value.trim().toLowerCase())))
const tabs=computed(()=>[
  {key:'all',name:props.admin?'全部预约':'我的预约',count:scope.value.length,icon:Landmark},
  {key:'todo',name:props.admin?'待我审批':'待我处理',count:scope.value.filter(r=>r.todo).length,icon:ClipboardCheck},
] as const)
async function catalog() {
  const ticket=guard.begin()
  catalogLoading.value=true
  catalogError.value=''
  try {
    const data=await request<VenueCatalog>('venues',undefined,undefined,ticket.signal)
    if(guard.accepts(ticket))venues.value=data.venues
  } catch(e) { if(guard.accepts(ticket)){catalogError.value=errorText(e);venues.value=[]} }
  finally { if(guard.accepts(ticket))catalogLoading.value=false }
}
function manage() { managing.value=true; void catalog() }
function refresh() { void read(); emit('changed') }
function saved() { query.value='';void catalog();refresh() }
function focus(id?:number) {
  if(id && booking.value) { managing.value=false; void booking.value.show(id);emit('opened') }
}
async function canLeave() { return (await booking.value?.canLeave() ?? true) && (await editor.value?.canLeave() ?? true) }
watch(()=>props.focusId,focus)
onMounted(()=>focus(props.focusId))
onBeforeUnmount(()=>guard.cancel())
defineExpose({canLeave,sync:()=>{if(!loading.value)void read(true);if(managing.value && !catalogLoading.value)void catalog()}})
</script>

<template>
  <section class="panel data-panel">
    <div class="panel-title">
      <div class="case-tabs">
        <button v-for="t in tabs" :key="t.key" :data-booking-filter="t.key" :aria-pressed="!managing && filter===t.key"
          @click="managing=false;filter=t.key;state=''">
          <component :is="t.icon" :size="16" />{{ t.name }}<span>{{ t.count }}</span>
        </button>
        <button v-if="admin" id="venue-manage" :aria-pressed="managing" @click="manage">场馆维护</button>
      </div>
      <ElButton v-if="managing" id="venue-create" type="primary" @click="editor?.show()"><Plus :size="17"/>新增场馆</ElButton>
      <ElButton v-else-if="admin" id="venue-availability" type="primary" @click="booking?.show()"><CalendarSearch :size="17"/>空闲查询</ElButton>
      <ElButton v-else id="booking-create" type="primary" @click="booking?.show()"><Plus :size="17"/>查空闲并预约</ElButton>
    </div>
    <template v-if="managing">
      <div class="filters">
        <label class="search-box"><Search :size="16"/><input type="search" v-model="query" maxlength="100" placeholder="搜索名称或地点"/></label>
        <button class="text-link" :disabled="catalogLoading" @click="catalog"><RefreshCw :size="15"/>刷新</button>
      </div>
      <p v-if="catalogError" role="alert" class="error result-placeholder">{{ catalogError }}</p>
      <p v-else-if="catalogLoading && !venues.length" class="result-placeholder">正在读取场馆…</p>
      <div v-else-if="!rooms.length" class="empty">
        <span class="tool"><Landmark :size="26"/></span>
        <h3>{{ venues.length?'没有匹配的场馆':'暂无场馆' }}</h3>
        <p>点击「新增场馆」设置地点、容量和每周开放时段。</p>
      </div>
      <div v-for="v in rooms" :key="v.id" class="case-row" :data-venue-id="v.id">
        <span class="tool"><Landmark :size="19"/></span>
        <span class="summary"><strong>{{ v.name }}</strong><small>{{ v.location }} · {{ v.capacity }} 人</small></span>
        <span class="names">{{ hoursLabel(v.hours[0]) }}<small v-if="v.hours.length>1">共 {{ v.hours.length }} 段，每周重复</small></span>
        <span class="state"><span class="tag" :class="{neutral:!v.enabled}">{{ v.enabled?'开放预约':'已停用' }}</span></span>
        <div class="row-actions">
          <button class="text-link" v-if="v.enabled" :data-venue-free="v.id" @click="booking?.show(undefined,v.id)">查空闲</button>
          <button class="text-link" :data-venue-edit="v.id" @click="editor?.show(v)">编辑</button>
        </div>
      </div>
    </template>
    <template v-else>
      <div class="filters">
        <label class="search-box"><Search :size="16"/><input id="booking-search" v-model="keyword" type="search" maxlength="100" placeholder="搜索场馆、申请人、单号或会议"/></label>
        <select id="booking-status" v-model="state" aria-label="筛选预约状态">
          <option value="">全部状态</option><option v-for="(text,key) in states" :key="key" :value="key">{{ text }}</option>
        </select>
        <button class="text-link" id="booking-list-refresh" :disabled="loading" @click="refresh"><RefreshCw :size="15" :class="{spin:loading}"/>刷新</button>
      </div>
      <p v-if="failure" class="error result-placeholder" role="alert">{{ failure }}</p>
      <p v-else-if="loading" class="result-placeholder">正在读取预约记录…</p>
      <div v-else-if="!rows.length" class="empty">
        <span class="tool"><Landmark :size="26"/></span>
        <h3>{{ scope.length?'没有匹配的预约':'暂无预约记录' }}</h3>
        <p v-if="scope.length">试试切换筛选条件或修改关键词。</p>
        <p v-else>{{ admin?'在「场馆维护」添加场馆并配置开放时间。':'点击「查空闲并预约」选择场馆和时段。' }}</p>
      </div>
      <div v-else>
        <button v-for="r in rows" :key="r.id" class="case-row" :data-booking-id="r.id" @click="booking?.show(r.id)">
          <span class="tool"><Landmark :size="19"/></span>
          <span class="summary"><strong>{{ r.venueName }} · {{ r.people }} 人</strong>
            <small>{{ r.no }} · {{ r.applicant }}</small><small v-if="r.meetingNo">{{ r.meetingNo }} · {{ r.meetingTitle }}</small></span>
          <span class="names">{{ interval(r.start,r.end) }}<small class="purpose">{{ r.purpose }}</small></span>
          <span class="state">
            <span class="tag" :class="{in_review:r.state==='pending',neutral:['expired','completed','cancelled'].includes(r.state),rejected:r.state==='returned'}">{{ states[r.state] }}</span>
            <small>{{ localTime(r.updatedAt) }}</small>
          </span>
          <ChevronRight class="next" :size="17" />
        </button>
        <div class="table-footer">
          <span>共 {{ visible.length }} 项</span>
          <div class="row-actions">
            <button class="icon-link" :disabled="page === 1" aria-label="上一页" @click="page--"><ArrowLeft /></button>
            {{ page }} / {{ pages }}
            <button class="icon-link" :disabled="page === pages" aria-label="下一页" @click="page++"><ArrowRight /></button>
          </div>
        </div>
      </div>
    </template>
  </section>
  <BookingDrawer ref="booking" :admin="admin" @changed="refresh" />
  <VenueEditor v-if="admin" ref="editor" @saved="saved" @refresh="catalog"/>
</template>

<style scoped src="./case-list.css"></style>
<style scoped>
.tool { color:#008a96; background:#ddf5f4; }
.purpose { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden; }
@media(min-width:811px) { .case-row { grid-template-columns:auto minmax(0,1.2fr) minmax(0,1fr) auto auto; } }
@media(max-width:810px) { .names,.row-actions { grid-column:1 / -1; } }
</style>
