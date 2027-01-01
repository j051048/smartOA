<script setup lang="ts">
import FieldGuide from './FieldGuide.vue'
import { computed, nextTick, onBeforeUnmount, reactive, ref, shallowRef } from 'vue'
import { ElButton, ElDrawer, ElMessage, ElMessageBox } from 'element-plus'
import { CalendarClock, Download, MapPin, RefreshCw, ScanLine } from '@lucide/vue'
import { ApiError, downloadAttendance, errorText, request } from './api'
import { createReadGuard } from './scoped-read'
import { interval, validMoment } from './leaves'
import { targets } from './announcements'
import { phases, statuses, until, validate, type Detail, type Draft, type MeetingAudience } from './meetings'
import AudiencePicker from './AudiencePicker.vue'
import AttendanceRoster from './AttendanceRoster.vue'
import MeetingMinutes from './MeetingMinutes.vue'
import OfficeFiles from './OfficeFiles.vue'
import type { OfficeFile } from '../../shared/meeting-tasks'
import MeetingCode from './MeetingCode.vue'
import VenueAvailability from './VenueAvailability.vue'
import SentenceFill from './SentenceFill.vue'
import { meetingTimes, type SentenceFields } from '../../miniapp/src/sentence-fill'
import { canLink, validateLink, validSlot, type VenueCatalog, type BookingRow, type SlotCheck, type Range } from './venues'

const props = defineProps<{ admin: boolean }>()
const emit = defineEmits<{ changed: []; booking:[id:number]; task:[id:number] }>()
const minutes = ref<InstanceType<typeof MeetingMinutes>>()
const files = ref<OfficeFile[]>([])
const open = ref(false), loading = ref(false), busy = ref(false), preview = ref(false), showingCode = ref(false)
const error = ref(''), holder = ref<HTMLElement>()
const audience = shallowRef<MeetingAudience>()
const detail = shallowRef<Detail>()
const guard = createReadGuard()
let requestId = '', currentId: number | undefined, timer: number

const emptyDraft = (): Draft => ({ title: '', note: '', place: '', opens: '', closes: '', start: '', end: '', unitIds: [], userIds: [] })
const draft = reactive(emptyDraft())
const selected = computed(() => targets(audience.value?.users ?? [], draft))
const mode = ref<'text'|'venue'|'booking'>('text')
const roomId = ref(0), bookingId = ref(0)
const catalog = shallowRef<VenueCatalog>()
const bookings = shallowRef<BookingRow[]>([])
const rooms = computed(()=>catalog.value?.venues.filter(v=>v.enabled) ?? [])
const room = computed(()=>rooms.value.find(v=>v.id===roomId.value))
const linked = computed(()=>bookings.value.find(b=>b.id===bookingId.value))
const place = computed(()=>mode.value==='venue'?room.value?.name : mode.value==='booking'?linked.value?.venueName : draft.place)
const form = computed(()=>({...draft,place:place.value ?? ''}))
const item = computed(() => detail.value ?? form.value)
const venueGuard=createReadGuard()
const reading = ref(false), venueError = ref(''), overlap = ref('')
function useTimes(r:Range) {
  draft.start=r.start
  draft.end=r.end
  draft.opens=''
  draft.closes=''
  suggestTimes()
  if(draft.closes>r.end)draft.closes=r.end
}
function chooseBooking() {
  if(linked.value)useTimes(linked.value)
}
async function readChoices() {
  const ticket=venueGuard.begin()
  reading.value=true
  venueError.value=overlap.value=''
  try {
    if(mode.value==='venue') {
      const result=await request<VenueCatalog>('venues',undefined,undefined,ticket.signal)
      if(venueGuard.accepts(ticket)) {
        catalog.value=result
        if(!room.value)roomId.value=rooms.value[0]?.id ?? 0
      }
    } else if(mode.value==='booking') {
      const result=await request<BookingRow[]>('bookings',undefined,undefined,ticket.signal)
      if(venueGuard.accepts(ticket)) {
        bookings.value=result.filter(r=>canLink(r,audience.value?.now.slice(0,16) ?? ''))
        if(!linked.value)bookingId.value=0
      }
    }
  } catch(e){ if(venueGuard.accepts(ticket))venueError.value=errorText(e) }
  finally { if(venueGuard.accepts(ticket))reading.value=false }
}
function suggestTimes() {
  if (!validMoment(draft.start)) return
  const defaults = meetingTimes(draft.start)
  draft.end ||= defaults.end
  draft.opens ||= defaults.opens
  draft.closes ||= defaults.closes
}
function applySentence({ title, venueId, place, start, end, opens, closes }: SentenceFields) {
  if (busy.value || reading.value || preview.value) return
  if (title) draft.title = title
  if (mode.value === 'booking') return
  if (venueId && rooms.value.some(v => v.id === venueId)) {
    mode.value = 'venue'
    roomId.value = venueId
    venueError.value = ''
  } else if (place && mode.value === 'text') draft.place = place
  if (start) draft.start = start
  if (end) draft.end = end
  if (opens) draft.opens = opens
  if (closes) draft.closes = closes
  error.value = overlap.value = ''
}
async function canLeave() {
  if (busy.value) return false
  if (currentId) return minutes.value?.canLeave() ?? true
  if (!open.value || (!files.value.length && mode.value==='text' && JSON.stringify(draft) === JSON.stringify(emptyDraft()))) return true
  return !!await ElMessageBox.confirm('关闭后将丢失尚未发布的内容。', '放弃这场会议？', {
    confirmButtonText: '放弃修改', cancelButtonText: '继续填写', type: 'warning',
  }).catch(() => false)
}
async function close(done: () => void) { if (await canLeave()) done() }
function stop() {
  guard.cancel()
  venueGuard.cancel()
  clearTimeout(timer)
  showingCode.value = false
}
function scheduleUpdate() {
  const value = detail.value
  clearTimeout(timer)
  if (!open.value || !value || value.phase === 'closed') return
  const at = value.phase === 'upcoming' ? value.opens : value.closes
  const limit = value.phase === 'open' ? 15000 : 60000
  timer = window.setTimeout(() => {
    if (busy.value || loading.value || document.hidden || showingCode.value || minutes.value?.editing) scheduleUpdate()
    else void load(true)
  }, Math.min(limit, Math.max(1000, until(value.now, at) + 200)))
}
function update(data: Detail, notify: boolean) {
  const transition = data.phase !== detail.value?.phase ||
    ('status' in data && detail.value && 'status' in detail.value && data.status !== detail.value.status)
  currentId = data.id
  detail.value = data
  if (notify || transition) emit('changed')
  scheduleUpdate()
}
async function load(silent = false) {
  if (busy.value || !open.value || minutes.value?.editing) return
  const ticket = guard.begin()
  loading.value = !silent
  error.value = ''
  try {
    if (!currentId && props.admin) {
      const [data, venues] = await Promise.all([
        request<MeetingAudience>('meetings/audience', undefined, undefined, ticket.signal),
        request<VenueCatalog>('venues', undefined, undefined, ticket.signal).catch(() => undefined),
      ])
      if (guard.accepts(ticket)) { audience.value = data; catalog.value = venues }
    } else if (currentId) {
      const path = 'meetings/' + currentId + (props.admin ? '/attendance' : '')
      const data = await request<Detail>(path, undefined, undefined, ticket.signal)
      if (guard.accepts(ticket) && !minutes.value?.editing) update(data, !silent)
    }
  } catch (e) {
    if (guard.accepts(ticket) && !minutes.value?.editing) { detail.value = undefined; error.value = errorText(e) }
  } finally {
    if (guard.accepts(ticket)) {
      loading.value = false
      if (minutes.value?.editing) scheduleUpdate()
    }
  }
}
async function show(id?: number) {
  if ((!props.admin && !id) || !await canLeave()) return
  stop()
  currentId = id
  mode.value='text'
  roomId.value=bookingId.value=0
  bookings.value=[]
  catalog.value=undefined
  venueError.value=overlap.value=''
  reading.value=false
  Object.assign(draft, emptyDraft())
  files.value = []
  detail.value = undefined
  audience.value = undefined
  preview.value = false
  requestId = id ? '' : crypto.randomUUID()
  open.value = true
  await load()
}
function toTop() { void nextTick(() => holder.value?.scrollIntoView({ block: 'start' })) }
async function review(value: boolean) {
  if (!audience.value || busy.value || reading.value) return
  error.value = overlap.value = ''
  if (value) {
    error.value = validate(form.value, audience.value.now, selected.value.length)
    if (mode.value==='booking') {
      error.value = validateLink(linked.value,audience.value.now.slice(0,16),draft,selected.value.length) || error.value
    } else if (mode.value==='venue') {
      const slot={venueId:roomId.value,start:draft.start,end:draft.end,people:selected.value.length}
      if(!room.value)error.value='请选择场馆。'
      else error.value ||= validSlot(slot,room.value,catalog.value!.now)
      if(!error.value) {
        busy.value=true
        try {
          const result=await request<SlotCheck>('bookings/check',slot)
          if(guard.released())return
          if(!result.available)error.value=result.reason || '时段不可用，请另选时间或场馆。'
          if(result.pending)overlap.value='同时段有 '+result.pending+' 笔待审批预约，会议发布后将优先占用场馆。'
        } catch(e){ error.value=errorText(e) }
        finally {busy.value=false}
      }
    }
    if(error.value)return
  }
  preview.value = value
  toTop()
}
async function save() {
  if (!preview.value || !audience.value || !props.admin || busy.value || loading.value) return
  busy.value = true
  error.value = ''
  try {
    const result = await request<Detail>('meetings', {
      ...draft, title: draft.title.trim(), note: draft.note.trim(), place: form.value.place.trim(),
      ...(mode.value==='venue'?{venueId:roomId.value}:mode.value==='booking'?{bookingId:bookingId.value}:{}),
      requestId, recipientIds: selected.value.map(u => u.id),
      attachmentIds: files.value.map(f => f.id),
    })
    if (guard.released()) return
    preview.value = false
    audience.value = undefined
    update(result, true)
    ElMessage.success('会议已发布')
    toTop()
  } catch (e) {
    if (guard.released()) return
    error.value = errorText(e)
    if (e instanceof ApiError && e.status === 409) {
      preview.value = false
      audience.value = undefined
      const rosterChanged = mode.value==='text' || /人员|名册|收件/.test(error.value)
      if(rosterChanged) {
        draft.unitIds = []
        draft.userIds = []
      }
      const message = error.value
      busy.value = false
      await load()
      await readChoices()
      if (audience.value) error.value = message + (rosterChanged ? ' 请重新核对参会人员。' : ' 请重新核对会议场地与时间。')
    }
  } finally { busy.value = false }
}
async function download() {
  if (!detail.value || !props.admin || busy.value) return
  busy.value = true
  error.value = ''
  try { await downloadAttendance(detail.value.id, detail.value.no) }
  catch (e) { error.value = errorText(e) }
  finally { busy.value = false }
}
function dismissCode() {
  showingCode.value = false
  void load()
}
onBeforeUnmount(stop)
defineExpose({ show, canLeave })
</script>

<template>
  <ElDrawer v-model="open" :title="currentId ? '会议详情' : preview ? '发布前预览' : '创建会议'"
    :size="admin ? 'min(760px, 100%)' : 'min(560px, 100%)'" destroy-on-close :before-close="close"
    :close-on-click-modal="false" :close-on-press-escape="!busy && !showingCode" :show-close="!busy" @close="stop">
    <div ref="holder" class="meeting-content">
      <p v-if="loading && !detail" role="status">正在加载…</p>
      <template v-else-if="detail || preview">
        <header v-if="detail">
          <span class="tag" :class="{in_review:detail.phase === 'open'}">{{ phases[detail.phase] }}</span>
          <button id="meeting-refresh" class="text-link" :disabled="loading || busy || minutes?.editing" @click="load()">
            <RefreshCw :size="15" :class="{spin:loading}" />刷新
          </button>
        </header>
        <article>
          <h2>{{ item.title.trim() }}</h2>
          <p v-if="detail" class="hint">{{ detail.unitName }} · {{ detail.publisher }} · {{ detail.no }}</p>
          <div class="facts">
            <MapPin :size="16"/><b>地点</b><span>{{ item.place.trim() }}</span>
            <CalendarClock :size="16"/><b>会议</b><span>{{ interval(item.start,item.end) }}</span>
            <ScanLine :size="16"/><b>签到</b><span>{{ interval(item.opens,item.closes) }}</span>
          </div>
          <p class="hint">均为北京时间。会议开始当分钟内签到算准时，下一分钟起算迟到，截止时未签到算缺席。</p>
          <p v-if="item.note" class="multiline">{{ item.note.trim() }}</p>
        </article>
        <OfficeFiles label="会议材料" :model-value="detail ? detail.files : files" />
        <MeetingMinutes v-if="detail" :key="detail.id" ref="minutes" :detail="detail" :loading="loading" v-model:busy="busy"
          @task="emit('task',$event)" @updated="update($event,true)" />
        <template v-if="detail && 'attendees' in detail">
          <button v-if="detail.bookingId" id="meeting-linked-booking" class="text-link" @click="emit('booking',detail.bookingId)">
            查看关联场馆预约
          </button>
          <AttendanceRoster :detail="detail" />
          <MeetingCode v-if="showingCode" :item="detail" @close="dismissCode" />
        </template>
        <div v-else-if="detail && 'status' in detail" class="policy-summary">
          <strong>{{ statuses[detail.status] }}</strong>
          <p v-if="detail.signedAt">签到时间 {{ detail.signedAt.replace('T',' ') }}</p>
          <p v-else-if="detail.status === 'pending'">请在签到时段使用微信小程序「会议签到」扫描现场二维码。</p>
          <p v-else>签到已截止，若出勤记录有误，请联系会议发布人。</p>
        </div>
        <template v-else-if="preview">
          <p class="hint">{{ mode==='text'?'自定义地点，不占用校内场馆。': mode==='booking'?'关联已批准预约 '+linked?.no+'，沿用原预约时段。':'发布后直接占用 '+room?.location+' 的会议时段。' }}</p>
          <p v-if="overlap" class="error">{{ overlap }}</p>
          <div class="policy-summary">
            <h3>去重后共 {{ selected.length }} 名参会人</h3>
            <p>发布后参会名单固定，请核对姓名和部门。</p>
          </div>
          <div class="names">
            <span v-for="u in selected" :key="u.id" :data-meeting-preview-user="u.id">{{ u.name }} <small>{{ u.unitName }}</small></span>
          </div>
        </template>
      </template>
      <form v-else-if="audience" class="editor" id="meeting-form" @submit.prevent="review(true)">
          <FieldGuide :fields="[['meeting-title','主题',draft.title], ['meeting-start','开始时间',draft.start], ['meeting-end','结束时间',draft.end]]"
            hint="核对场地、签到时段和参会人员，发布前可预览。" />
        <SentenceFill mode="meeting" :meeting-mode="mode" :venues="catalog?.venues" :disabled="busy || reading"
          :current="{ ...form, venueId: mode === 'venue' ? roomId : undefined }" @apply="applySentence" />
        <label>会议主题<input id="meeting-title" v-model="draft.title" maxlength="100" placeholder="请输入会议主题" required /></label>
        <label>会议场地<select id="meeting-mode" v-model="mode" :disabled="busy" @change="readChoices">
          <option value="text">自定义地点 · 不占用场馆</option><option value="venue">直接占用校内场馆</option>
          <option value="booking">关联已批准预约</option>
        </select></label>
        <label v-if="mode==='text'">会议地点<input id="meeting-place" v-model="draft.place" maxlength="120" placeholder="线上或校外会场，不占用校内场馆" required /></label>
        <p v-else-if="reading">正在读取场馆和预约…</p>
        <p v-else-if="venueError" role="alert" class="error">{{ venueError }} <button type="button" class="text-link" @click="readChoices">重试</button></p>
        <template v-else-if="mode==='venue'">
          <label>选择场馆<select v-model="roomId" id="meeting-venue" :disabled="busy">
            <option :value="0" disabled>请选择场馆</option>
            <option v-for="v in rooms" :key="v.id" :value="v.id">{{ v.name }} · {{ v.location }} · {{ v.capacity }} 人</option>
          </select></label>
          <VenueAvailability v-if="room && catalog" mode="meeting" :venue="room" :today="catalog.now.slice(0,10)"
            :start="draft.start" :choose="!busy" @pick="useTimes"/>
          <p v-else class="hint">请先在「场馆管理」维护开放中的场馆。</p>
        </template>
        <template v-else-if="mode==='booking'">
          <label>选择预约<select v-model="bookingId" id="meeting-booking" @change="chooseBooking">
            <option :value="0" disabled>请选择已批准的场馆预约</option>
            <option v-for="b in bookings" :key="b.id" :value="b.id">{{ b.venueName }} · {{ interval(b.start,b.end) }} · {{ b.applicant }} · {{ b.no }}</option>
          </select></label>
          <div v-if="linked" class="policy-summary">
            <strong>{{ linked.venueName }} · {{ linked.location }} · {{ linked.people }} 人</strong>
            <p>{{ interval(linked.start,linked.end) }} · {{ linked.purpose }}</p>
            <p>会议必须在原预约时段内。发布后保留原预约时段，不重复占用。</p>
          </div>
          <p v-else class="hint">{{ bookings.length?'仅显示尚未开始且未关联会议的已批准预约。':'暂无可关联的预约。' }}</p>
        </template>
        <div class="times">
          <label>会议开始<input type="datetime-local" id="meeting-start" v-model="draft.start" @change="suggestTimes" required /></label>
          <label>会议结束<input type="datetime-local" id="meeting-end" v-model="draft.end" required /></label>
          <label>开放签到<input type="datetime-local" id="meeting-opens" v-model="draft.opens" required /></label>
          <label>签到截止<input type="datetime-local" id="meeting-closes" v-model="draft.closes" required /></label>
        </div>
        <p class="hint">按北京时间填写。签到应在会议开始前或开始时开放，在会议结束前或结束时截止。</p>
        <label>会议说明（选填）<textarea id="meeting-note" v-model="draft.note" rows="3" maxlength="2000" placeholder="填写议程、准备材料或参会提示" /></label>
        <OfficeFiles label="会议材料" picker="meeting-files" v-model="files" v-model:busy="busy" />
        <AudiencePicker meeting :audience="audience" v-model:unit-ids="draft.unitIds" v-model:user-ids="draft.userIds" />
      </form>
      <button v-else class="text-link" @click="load()"><RefreshCw :size="15"/>重新加载</button>
    </div>
    <template #footer>
      <p v-if="error" role="alert" class="error">{{ error }}</p>
      <div v-if="audience" class="foot">
        <strong>去重后 {{ selected.length }} 人</strong>
        <ElButton v-if="preview" :disabled="busy" @click="review(false)">返回修改</ElButton>
        <ElButton v-if="preview" id="meeting-publish" type="primary" :loading="busy" @click="save">确认发布</ElButton>
        <ElButton v-else id="meeting-preview" type="primary" :loading="busy || reading" :disabled="mode!=='text' && !!venueError" native-type="submit" form="meeting-form">预览会议</ElButton>
      </div>
      <div v-else-if="detail && 'attendees' in detail" class="foot">
        <strong>{{ detail.phase === 'upcoming' ? '开放后可出示签到码' : detail.phase === 'open' ? '签到中' : '签到已截止' }}</strong>
        <ElButton id="meeting-export" :loading="busy" :disabled="loading" @click="download"><Download :size="16"/>出勤 Excel</ElButton>
        <ElButton id="meeting-code" type="primary" :disabled="busy || loading || detail.phase !== 'open'" @click="showingCode = true">
          <ScanLine :size="16"/>出示签到码
        </ElButton>
      </div>
      <ElButton v-else :disabled="busy" @click="open = false">关闭</ElButton>
    </template>
  </ElDrawer>
</template>

<style scoped>
.meeting-content,.names,.times,.editor { display:grid; grid-template-columns:minmax(0,1fr); gap:16px; overflow-wrap:anywhere; }
header,.foot { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
.foot strong { color:var(--teal); margin-right:auto; }
.foot .el-button { margin:0; }
.foot svg { margin-right:6px; }
.error { margin-bottom:10px; text-align:left; }
article h2 { display:block; color:#173a38; font-size:20px; margin-top:6px; }
.facts { display:grid; grid-template-columns:auto auto 1fr; align-items:center; gap:12px; padding:16px; border-radius:12px; margin:16px 0 8px; background:#f6f4fc; color:#4a4269; }
.facts svg { color:#7359cc; }
.multiline { margin-top:15px; font-size:15px; line-height:1.8; }
small { color:var(--muted); font-size:12px; }
.times label { display:grid; gap:9px; font-weight:600; min-width:0; }
textarea { font:inherit; font-weight:400; width:100%; line-height:1.65; padding:10px 12px; resize:vertical; border:1px solid #d6e1e5; border-radius:8px; }
textarea:focus { outline:2px solid #85c4bb; }
.names,.times { grid-template-columns:repeat(2,minmax(0,1fr)); gap:12px; }
@media(max-width:540px) {
  .times,.names { grid-template-columns:minmax(0,1fr); }
  .foot .el-button { padding-inline:9px; }
  .foot strong { width:100%; text-align:left; }
}
</style>
