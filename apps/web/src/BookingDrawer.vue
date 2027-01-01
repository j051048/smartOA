<script setup lang="ts">
import FieldGuide from './FieldGuide.vue'
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { ElButton, ElDrawer, ElMessage, ElMessageBox } from 'element-plus'
import { CalendarClock, Landmark, RefreshCw, Users } from '@lucide/vue'
import { ApiError, errorText, request } from './api'
import { createReadGuard } from './scoped-read'
import { localTime } from './office'
import { interval } from './leaves'
import { actions, states, events, validSlot, toSlot, type SlotCheck, type Booking, type BookingInput, type Action, type VenueCatalog } from './venues'
import VenueAvailability from './VenueAvailability.vue'
import SentenceFill from './SentenceFill.vue'

const props = defineProps<{admin:boolean}>()
const emit = defineEmits<{changed:[]}>()
const guard = createReadGuard()
const open = ref(false), loading = ref(false), busy = ref(false), editing = ref(false), conflict = ref(false)
const detail = shallowRef<Booking>()
const catalog = shallowRef<VenueCatalog>()
const initial = (): BookingInput => ({ venueId:0,start:'',end:'',people:1,purpose:'' })
const draft = ref(initial())
const note = ref(''), replacement = ref(''), error = ref('')
const check = ref<SlotCheck>()
const venue = computed(()=>catalog.value?.venues.find(v => v.id===draft.value.venueId))
const choices = computed(()=>catalog.value?.venues.filter(v=>v.enabled) ?? [])
const allowed = computed(()=>detail.value?.actions ?? [])
const mustMove = computed(()=>detail.value?.meetingId && allowed.value.includes('cancel'))
let snapshot='', requestId='', currentId:number|undefined, preferred:number|undefined

function dirty() {
  return note.value.trim() || replacement.value.trim() ||
    (editing.value && !props.admin && snapshot && snapshot!==JSON.stringify(draft.value))
}
async function canLeave() {
  if (busy.value) return false
  if (!open.value || !dirty()) return true
  return !!await ElMessageBox.confirm('关闭后未提交的内容将丢失。','放弃填写？',{
    confirmButtonText:'放弃填写',cancelButtonText:'继续填写'
  }).catch(()=>false)
}
async function close(done:()=>void) { if(await canLeave()) done() }
function view(result:Booking) {
  detail.value = result
  currentId = result.id
  editing.value = false
  check.value = undefined
  error.value = note.value = replacement.value = snapshot = ''
  conflict.value = false
}
async function load(edit=false) {
  const ticket=guard.begin()
  loading.value=true
  error.value=''
  try {
    if (currentId && !edit) {
      const result=await request<Booking>('bookings/'+currentId,undefined,undefined,ticket.signal)
      if (!guard.accepts(ticket)) return
      view(result)
      if(props.admin && result.actions.includes('approve')) await verify(result)
      return
    }
    const data=await request<VenueCatalog>('venues',undefined,undefined,ticket.signal)
    if (!guard.accepts(ticket)) return
    catalog.value=data
    const current=detail.value
    const selected=current?.venueId ?? preferred
    const venueId=choices.value.find(v=>v.id===selected)?.id ?? (current?0:choices.value[0]?.id ?? 0)
    draft.value=current ? {...toSlot(current),purpose:current.purpose,venueId} : {...initial(),venueId}
    snapshot=JSON.stringify(draft.value)
    editing.value=true
    conflict.value=false
    check.value=undefined
  } catch(e) { if(guard.accepts(ticket))error.value=errorText(e) }
  finally { if(guard.accepts(ticket))loading.value=false }
}
async function show(id?:number,venueId?:number) {
  if(!await canLeave())return
  detail.value=undefined
  check.value=undefined
  catalog.value=undefined
  currentId=id
  preferred=venueId
  editing.value=conflict.value=false
  note.value=replacement.value=snapshot=''
  requestId=crypto.randomUUID()
  open.value=true
  await load()
}
watch(()=>JSON.stringify(toSlot(draft.value)),()=>{ check.value=undefined })
async function verify(slot:BookingInput) {
  const before=toSlot(slot)
  const result=await request<SlotCheck>('bookings/check',before)
  if(!guard.released() && (!editing.value || JSON.stringify(before)===JSON.stringify(toSlot(draft.value)))) check.value=result
  return result
}
async function submit(test=false) {
  if(busy.value || !catalog.value || !editing.value)return
  const form={...draft.value,purpose:draft.value.purpose.trim()}
  error.value=validSlot(form,venue.value,catalog.value.now)
  if (!error.value && !test && !props.admin && !form.purpose) error.value='请填写使用事由。'
  if(error.value)return
  busy.value=true
  try {
    if(!(await verify(form)).available || test || props.admin || guard.released())return
    const row=detail.value
    const result=row ? await request<Booking>('bookings/'+row.id+'/actions',{...form,version:row.version,action:'resubmit',note:''})
      : await request<Booking>('bookings',{...form, requestId})
    finish(result,'预约已提交，请等待审批')
  } catch(e) { failed(e) }
  finally { busy.value=false }
}
function failed(e:unknown) {
  if(guard.released())return
  error.value=errorText(e)
  if(e instanceof ApiError && e.status===409) { conflict.value=true; emit('changed') }
}
function finish(result:Booking,message:string) {
  if(guard.released())return
  view(result)
  ElMessage.success(message)
  emit('changed')
}
async function act(action:Action) {
  const row=detail.value
  if(busy.value || !row || !row.actions.includes(action))return
  if(action==='resubmit') { await load(true); return }
  const text=note.value.trim()
  if(action==='return' && !text) { error.value='请填写退回原因。'; return }
  const replacementPlace=action==='cancel' && mustMove.value?replacement.value.trim():undefined
  if(replacementPlace==='') { error.value='请输入会议替代地点后再取消。'; return }
  const verb=action==='cancel'?'取消':actions[action]
  const effect=replacementPlace?'将释放场馆，并将关联会议地点改为「'+replacementPlace+'」。':action==='approve'?'批准后将占用该时段。':
    action==='return'?'申请人可修改后重新提交。':'取消不可撤销，已占用的场馆会立即释放。'
  busy.value=true
  error.value=''
  try {
    const ok=await ElMessageBox.confirm(row.venueName+' · '+interval(row.start,row.end)+'。'+effect,'确认'+verb+'此预约？',
      {confirmButtonText:'确认'+verb,cancelButtonText:'返回'}).catch(()=>false)
    if(!ok || guard.released())return
    const result=await request<Booking>('bookings/'+row.id+'/actions',{version:row.version,action,note:text,replacementPlace})
    finish(result,'预约'+states[result.state])
  } catch(e) { failed(e) }
  finally { busy.value=false }
}
async function reload() {
  if(await canLeave()){ await load(); emit('changed') }
}
onBeforeUnmount(()=>guard.cancel())
defineExpose({ show,canLeave })
</script>
<template>
  <ElDrawer v-model="open" :title="editing ? admin?'空闲查询':detail?'修改预约':'预约场馆' : '预约详情'" size="min(665px,100%)" destroy-on-close
    :before-close="close" :close-on-click-modal="false" :close-on-press-escape="!busy" :show-close="!busy" @close="guard.cancel()">
    <div class="contents">
      <p v-if="loading">正在读取预约信息…</p>
      <form v-else-if="editing && catalog" id="booking-form" class="editor" @submit.prevent="submit()">
          <FieldGuide :fields="[['booking-venue','场馆',draft.venueId], ['booking-start','开始时间',draft.start], ['booking-end','结束时间',draft.end], ['booking-people','使用人数',draft.people]]"
            hint="核对开放时间和容纳人数，查询空闲后再确认。" />
        <p v-if="!choices.length" class="hint">暂无开放场馆，请联系行政人员维护。</p>
        <template v-else>
          <SentenceFill v-if="!admin" mode="booking" :current="draft" :venues="catalog.venues"
            :disabled="busy" @apply="Object.assign(draft,$event)" />
          <label>选择场馆<select v-model="draft.venueId" id="booking-venue" :disabled="busy">
            <option :value="0" disabled>请选择开放场馆</option>
            <option v-for="v in choices" :key="v.id" :value="v.id">{{ v.name }} · {{ v.location }} · {{ v.capacity }} 人</option>
          </select></label>
          <VenueAvailability v-if="venue" :venue="venue" :today="catalog.now.slice(0,10)" mode="booking" :start="draft.start" :choose="!busy" @pick="Object.assign(draft,$event)" />
          <div class="times">
            <label>开始时间<input id="booking-start" type="datetime-local" v-model="draft.start" :min="catalog.now" :disabled="busy" required /></label>
            <label>结束时间<input id="booking-end" type="datetime-local" v-model="draft.end" :disabled="busy" required /></label>
          </div>
          <label>使用人数<input id="booking-people" type="number" min="1" :max="venue?.capacity" v-model.number="draft.people" :disabled="busy" required /></label>
          <label v-if="!admin">使用事由<textarea id="booking-purpose" rows="3" v-model="draft.purpose" maxlength="300" placeholder="说明活动内容与用途" :disabled="busy" required /></label>
          <p class="hint">按北京时间填写，可跨日且不超过 7 天，须在连续开放时段内。待审批的申请不锁定场馆。</p>
        </template>
      </form>
      <template v-else-if="detail">
        <header><strong id="booking-no">{{ detail.no }}</strong>
          <span class="tag" :class="{rejected:detail.state==='returned',in_review:detail.state==='pending'}">{{ states[detail.state] }}</span>
          <button class="text-link" id="booking-refresh" :disabled="busy" @click="reload"><RefreshCw :size="15"/>刷新</button>
        </header>
        <div class="facts">
          <Landmark :size="17"/><strong>{{ detail.venueName }} · {{ detail.location }}</strong>
          <CalendarClock :size="17"/><span>{{ interval(detail.start,detail.end) }}（北京时间）</span>
          <Users :size="17"/><span>{{ detail.people }} 人 · {{ detail.applicant }} · {{ detail.unitName }}</span>
        </div>
        <div><h3>使用事由</h3><p class="multiline">{{ detail.purpose }}</p></div>
        <div v-if="detail.meetingId" class="policy-summary" id="booking-meeting">
          <strong>{{ detail.direct?'会议直接占用':'关联会议' }} · {{ detail.meetingTitle }}</strong><p>{{ detail.meetingNo }}</p>
          <p v-if="detail.state==='cancelled'">此处保留历史关联，场馆已释放。</p>
          <p v-else-if="detail.state==='approved'">已关联的场馆仅行政人员可在开始前取消，并须同步修改会议地点。</p>
        </div>
        <section v-if="allowed.some(a=>a!=='resubmit')" class="editor">
          <label v-if="mustMove">会议替代地点<input id="booking-replacement" v-model="replacement" maxlength="120" placeholder="如线上会议或外部会场，取消后将同步更新会议" :disabled="busy"/></label>
          <label>{{ admin?'处理意见':'取消说明' }}{{ allowed.includes('return')?'（退回必填）':'（选填）' }}
            <textarea id="booking-note" rows="2" maxlength="300" v-model="note" :disabled="busy" /></label>
        </section>
        <section class="history"><h3>处理记录</h3>
          <ol><li v-for="event in [...detail.events].reverse()" :key="event.version">
            <div><strong>{{ events[event.action] }}</strong>{{ event.actor }}<time>{{ localTime(event.createdAt) }}</time></div>
            <p v-if="event.note">{{ event.note }}</p>
          </li></ol>
        </section>
      </template>
    </div>
    <template #footer>
      <div v-if="check && !loading" class="result" :class="{alert:!check.available}" id="booking-check-result">
        <strong>{{ check.available?'时段可用':check.reason || '时段不可用' }}</strong>
        <span v-if="check.pending"> · 同时段待审批 {{ check.pending }} 笔，批准时将再次核对</span>
        <p v-for="r in check.conflicts" :key="r.start">已占用 {{ interval(r.start,r.end) }}</p>
      </div>
      <p v-if="error" role="alert" class="error">{{ error }}<button class="text-link" v-if="conflict || !detail && !editing" :disabled="busy" @click="reload">重新读取</button></p>
      <div v-if="!loading" class="operations">
        <template v-if="editing && choices.length">
          <ElButton id="booking-check" :loading="busy" @click="submit(true)">检查时段</ElButton>
          <ElButton v-if="!admin" id="booking-submit" :loading="busy" native-type="submit" form="booking-form" type="primary">{{ detail?'重新提交':'提交预约' }}</ElButton>
        </template>
        <template v-else-if="!editing && detail && allowed.length">
          <ElButton v-for="action in allowed" :key="action" :id="'booking-'+action" :disabled="busy"
            :type="action==='cancel'?'danger':action==='return'?'default':'primary'" :plain="action==='cancel'" @click="act(action)">{{ actions[action] }}</ElButton>
        </template>
        <ElButton v-else @click="open=false">关闭</ElButton>
      </div>
    </template>
  </ElDrawer>
</template>
<style scoped src="./case-history.css"></style>
<style scoped>
.contents { display:grid; grid-template-columns:minmax(0,1fr); gap:18px; overflow-wrap:anywhere; }
.times { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(215px,100%),1fr)); gap:12px; }
.times label { display:grid; gap:9px; font-weight:600; }
header,.text-link { display:flex; align-items:center; gap:10px; }
header .text-link { margin-left:auto; }
.facts { display:grid; grid-template-columns:auto 1fr; gap:12px; padding:16px; background:#eff8f7; border-radius:12px; line-height:1.55; }
.facts svg { color:var(--teal); margin-top:2px; }
.multiline { margin-top:8px; white-space:pre-wrap; line-height:1.7; }
textarea { width:100%; font:inherit; font-weight:400; line-height:1.6; border-radius:8px; resize:vertical; border:1px solid var(--line); padding:9px; }
.result,.error { margin-bottom:12px; text-align:left; font-size:13px; line-height:1.6; }
.result { background:#eff8f7; padding:9px 12px; color:#08715c; max-height:110px; overflow:auto; border-radius:10px; }
.alert { background:#fff1e7; color:#a54f16; }
</style>
