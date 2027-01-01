<script setup lang="ts">
import FieldGuide from './FieldGuide.vue'
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { ElButton, ElDrawer, ElMessage, ElMessageBox } from 'element-plus'
import { CalendarClock, CalendarDays, CircleAlert, CircleCheck, ChevronRight, Download, Paperclip } from '@lucide/vue'
import { ApiError, downloadAttachment, errorText, request } from './api'
import { checkUpload } from './claim-drafts'
import { leaveStages, workingTime, type LeaveFile } from '../../shared/leave-attendance'
import { createReadGuard } from './scoped-read'
import { beijingToday, shiftDay, validDate } from './schedule'
import SentenceFill from './SentenceFill.vue'
import { localTime } from './office'
import {
  actions, applicationPayload, calendarMinutes, duration, interval, kinds, label, rangeIssue, reportIssue, title,
  type Leave, type LeaveInput, type Action, type LeaveCheck,
} from './leaves'

const emit = defineEmits<{ changed: []; day: [date: string] }>()
const detail = ref<Leave>()
const selected = ref<'create' | Action>()
const open = ref(false), loading = ref(false), saving = ref(false), stale = ref(false)
const error = ref(''), note = ref(''), actualEnd = ref('')
const fields = reactive<LeaveInput>({ kind: '事假', start: '', end: '', reason: '' })
const history = computed(() => detail.value?.events.slice().reverse() ?? [])
const editing = computed(() => selected.value === 'create' || selected.value === 'resubmit')
const requiresNote = computed(() => selected.value === 'return' || selected.value === 'sendBack')
const inCalendar = computed(() => detail.value?.mine && ['approved','closing','closed'].includes(detail.value.state))
const holder = ref<HTMLElement>()
const guard = createReadGuard()
const checks = createReadGuard()
const review = ref<LeaveCheck>()
const checking = ref(false), acknowledge = ref(false), checkError = ref('')
const proofs = ref<LeaveFile[]>([])
const uploading = ref(false)
const estimate = computed(() => review.value?.estimate)
const needsProof = computed(() => estimate.value?.proofRequired && proofs.value.length === 0)
const nextSigner = computed(() => {
  const row = detail.value
  if (!row || row.state !== 'pending' || !row.route?.length) return
  const i = row.route.findIndex(step => step.stage === row.stage)
  return i < 0 ? undefined : row.route[i+1]
})
const issue = computed(() => editing.value ? rangeIssue(fields.start,fields.end) : '')
let timer: ReturnType<typeof setTimeout> | undefined
let original = '', requestId = '', currentId: number | undefined
let active = true
const snapshot = () => JSON.stringify([fields,note.value,actualEnd.value,proofs.value.map(file=>file.id)])
const hints: Record<Action,string> = {
  approve: '本次为最后一级审批。确认后假期将同步到申请人的个人日程。',
  return: '请说明需要修改的内容。退回后释放已占用的时段和额度。',
  resubmit: '修改后将沿用原单号，并保留之前的审批记录。',
  withdraw: '撤回后申请终止。如仍需请假，请重新申请。',
  report: '按实际返岗时间填写。提前返岗的剩余时段将在负责人确认后释放，晚返岗不会自动延长假期。',
  confirm: '确认后按实际返岗时间更新日程和额度，最晚计至原批准的结束时间。',
  sendBack: '请说明需要核实的返岗信息。原假期继续有效，申请人可重新申请销假。',
}

async function attach(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (uploading.value || !files.length || saving.value) return
  error.value = proofs.value.length + files.length > 5 ? '每张假单最多 5 份证明。' : checkUpload(files,0)
  if (error.value) return
  uploading.value = true
  try {
    for (const file of files) {
      const body = new FormData()
      body.append('file',file)
      const saved = await request<LeaveFile>('attachments',body)
      if (!active) return
      if (!Number.isSafeInteger(saved.id) || saved.id <= 0 || proofs.value.some(p=>p.id===saved.id))
        throw new ApiError('未能核对证明编号，请重新上传。')
      proofs.value.push(saved)
    }
  } catch (e) { if (active) error.value = errorText(e) }
  finally { uploading.value = false }
}
async function download(file: LeaveFile) {
  try { await downloadAttachment(file.id,file.name) }
  catch (e) { if (active) ElMessage.error(errorText(e)) }
}
function clearCheck() {
  clearTimeout(timer)
  checks.cancel()
  checking.value = false
  review.value = undefined
  checkError.value = ''
  acknowledge.value = false
}
async function checkRange() {
  clearCheck()
  if (!editing.value || issue.value) return
  const ticket = checks.begin()
  checking.value = true
  try {
    const id = detail.value?.id
    const result = await request<LeaveCheck>('leaves/check',
      { kind: fields.kind, start: fields.start, end: fields.end, ...(id ? { id } : {}) }, undefined, ticket.signal)
    if (checks.accepts(ticket)) review.value = result
  } catch (e) {
    if (checks.accepts(ticket)) checkError.value = errorText(e)
  } finally { if (checks.accepts(ticket)) checking.value = false }
}
watch([() => fields.start, () => fields.end, () => fields.kind, editing], () => {
  clearCheck()
  if (editing.value && !issue.value) timer = setTimeout(checkRange, 280)
})
async function canLeave() {
  if (saving.value || uploading.value) return false
  if (!open.value || !selected.value || snapshot() === original) return true
  return !!await ElMessageBox.confirm('关闭后将丢失尚未提交的修改。', '放弃修改？', {
    confirmButtonText:'放弃修改', cancelButtonText:'继续填写', type:'warning',
  }).catch(() => false)
}
async function close(done: () => void) { if (await canLeave()) done() }
async function cancel() {
  if (!await canLeave()) return
  if (!detail.value) open.value = false
  selected.value = undefined
  error.value = ''
}
function reset() {
  guard.cancel()
  clearCheck()
  selected.value = undefined
  detail.value = undefined
  error.value = ''
  note.value = ''
  actualEnd.value = ''
  fields.reason = ''
  proofs.value = []
  stale.value = false
}
function fillDay(from:string,to:string) {
  const date = fields.start.slice(0,10)
  if (!validDate(date)) return
  fields.start = date + 'T' + from
  fields.end = date + 'T' + to
  error.value = ''
}
function start(action: 'create' | Action) {
  const row = detail.value
  if (action === 'resubmit' && row && row.proofCount && row.proofs?.length !== row.proofCount) {
    error.value = '未能读取全部证明材料，请重新打开原单并核对后再提交。'
    return
  }
  const tomorrow = shiftDay(beijingToday(),1)
  selected.value = action
  error.value = ''
  note.value = ''
  fields.kind = row?.kind ?? '事假'
  fields.start = row?.start ?? tomorrow + 'T08:00'
  fields.end = row?.end ?? tomorrow + 'T18:00'
  fields.reason = row?.reason ?? ''
  proofs.value = row?.proofs ? [...row.proofs] : []
  actualEnd.value = row?.actualEnd ?? (row && row.end <= row.now ? row.end : '')
  original = snapshot()
  void nextTick(() => holder.value?.scrollIntoView({block:'start'}))
}
async function show(id?: number) {
  if (!await canLeave()) return
  reset()
  currentId = id
  open.value = true
  loading.value = !!id
  if (!id) {
    requestId = crypto.randomUUID()
    start('create')
    return
  }
  const ticket = guard.begin()
  try {
    const result = await request<Leave>('leaves/' + id, undefined, undefined, ticket.signal)
    if (guard.accepts(ticket)) detail.value = result
  } catch (e) {
    if (guard.accepts(ticket)) error.value = errorText(e)
  } finally { if (guard.accepts(ticket)) loading.value = false }
}
async function save() {
  const action = selected.value
  const item = detail.value
  if (!action || saving.value || uploading.value || stale.value) return
  saving.value = true
  error.value = ''
  try {
    let payload: object
    if (editing.value) {
      if (issue.value) { error.value = issue.value; return }
      if (!fields.reason.trim()) { error.value = '请填写请假事由。'; return }
      if (!review.value) await checkRange()
      const check = review.value
      if (!active || !check || check.conflicts.length) return
      if (check.schedules.length && !acknowledge.value) { error.value = '请先核对重叠的个人日程。'; return }
      if (!check.estimate) { error.value = '尚未取得计假规则，请重新检查。'; return }
      if (check.estimate.issue || needsProof.value) return
      payload = applicationPayload(fields,acknowledge.value,requestId,item,{proofs:proofs.value,policyVersion:check.estimate.policyVersion})
    } else {
      if (!item) return
      if (requiresNote.value && !note.value.trim()) { error.value = '请填写退回原因。'; return }
      if (action === 'report') {
        error.value = reportIssue(item,actualEnd.value)
        if (error.value) return
      }
      payload = { version: item.version, action, note: note.value.trim(),
        ...(action === 'report' ? { actualEnd: actualEnd.value } : {}) }
    }
    const result = await request<Leave>(item ? 'leaves/' + item.id + '/actions' : 'leaves', payload)
    if (!active) return
    currentId = result.id
    selected.value = undefined
    detail.value = result
    emit('changed')
    ElMessage.success(result.state === 'pending' ? '已提交给' + result.approver + '审批' : actions[action] + '成功')
    await nextTick()
    holder.value?.scrollIntoView({block:'start'})
  } catch (e) {
    if (!active) return
    error.value = errorText(e)
    if (e instanceof ApiError && [409,403].includes(e.status)) {
      emit('changed')
      if (editing.value) await checkRange()
      if (item && e.status === 409) {
        const live = await request<Leave>('leaves/' + item.id).catch(() => undefined)
        stale.value = !!live && live.version !== item.version
      }
      if (e.status === 403) { reset(); error.value = errorText(e) }
    }
  } finally { saving.value = false }
}
onBeforeUnmount(() => { active = false; guard.cancel(); clearCheck() })
defineExpose({ canLeave, show })
</script>

<template>
  <ElDrawer v-model="open" :title="selected === 'create' ? '发起请假' : '请假详情'" size="min(565px, 100%)"
    destroy-on-close :before-close="close" :close-on-click-modal="false" :close-on-press-escape="!saving && !uploading"
    :show-close="!saving && !uploading" @closed="reset">
    <div ref="holder" class="leave-details">
      <p v-if="loading" role="status">正在读取请假详情…</p>
      <template v-if="detail">
        <header>
          <span class="avatar"><CalendarClock :size="22"/></span>
          <div><h2>{{ title(detail) }}</h2><p><span id="leave-no">{{ detail.no }}</span> · 第 {{ detail.revision }} 版</p></div>
          <span id="leave-state" class="tag" :class="{ in_review:detail.todo,rejected:detail.state === 'returned' }">{{ label(detail) }}</span>
        </header>
        <section v-if="!editing" class="facts">
          <p class="period">{{ interval(detail.start,detail.end) }}<b>申请 {{ duration(detail.minutes) }}</b></p>
          <dl>
            <dt>申请人</dt><dd>{{ detail.applicant }} · {{ detail.unitName }}</dd>
            <dt>计假工时</dt><dd id="leave-work">{{ detail.workMinutes == null ? '待核算' : workingTime(detail.workMinutes) }}{{ detail.state === 'closed' ? '（已按返岗时间核算）' : '' }}</dd>
            <dt>{{ detail.state === 'closing' ? '销假确认人' : '审批人' }}</dt><dd>{{ detail.approver }}</dd>
            <template v-if="detail.route?.length">
              <dt>请假流程</dt><dd id="leave-flow">
                <span v-for="(step,index) in detail.route" :key="step.stage">
                  {{ index ? ' → ' : '' }}<span :class="{current:detail.state==='pending' && step.stage===detail.stage}">{{ leaveStages[step.stage] }} · {{ step.name }}</span>
                </span>
              </dd>
            </template>
            <dt>请假事由</dt><dd>{{ detail.reason }}</dd>
            <template v-if="detail.proofs?.length">
              <dt>证明材料</dt><dd>
                <button v-for="file in detail.proofs" :key="file.id" class="leave-download" @click="download(file)">
                  <Download :size="15" /> {{ file.name }}
                </button>
              </dd>
            </template>
            <template v-if="detail.actualEnd">
              <dt>实际返岗</dt><dd>{{ detail.actualEnd.replace('T',' ') }}</dd>
            </template>
            <template v-if="detail.state === 'closed'">
              <dt>有效时长</dt><dd>{{ duration(calendarMinutes(detail)) }}</dd>
            </template>
          </dl>
          <button v-if="inCalendar && !selected" id="leave-calendar" class="calendar-link" @click="emit('day',detail.start.slice(0,10))">
            <CalendarDays :size="16" /> 查看我的日程 <ChevronRight :size="15" />
          </button>
        </section>
        <p v-if="['return','sendBack'].includes(history[0]?.action)" class="hint warning">退回原因　{{ history[0].note }}</p>
        <p v-else-if="!selected && detail.mine && detail.state === 'approved' && !detail.actions.includes('report')" class="hint">
          假期已经批准，请假开始后可从本页申请销假。
        </p>
      </template>
      <form v-if="selected" id="leave-form" @submit.prevent="save" @input="error = ''">
        <fieldset class="editor" :disabled="saving || stale">
          <template v-if="editing">
          <FieldGuide :fields="[['leave-start','开始时间',fields.start], ['leave-end','结束时间',fields.end], ['leave-reason','事由',fields.reason]]"
            hint="选择起止时间后核对假期额度、冲突和证明材料。" />
            <SentenceFill mode="leave" :current="fields" :disabled="saving || stale" @apply="Object.assign(fields,$event)" />
            <label>请假类型
              <select id="leave-kind" v-model="fields.kind">
                <option v-for="kind in kinds" :key="kind" :value="kind">{{ kind }}</option>
              </select>
            </label>
            <div class="times">
              <label>开始时间<input id="leave-start" type="datetime-local" v-model="fields.start" required min="2000-01-01T00:00" max="2099-12-31T23:59" /></label>
              <label>结束时间<input id="leave-end" type="datetime-local" v-model="fields.end" required min="2000-01-01T00:00" max="2099-12-31T23:59" /></label>
            </div>
            <div v-if="validDate(fields.start.slice(0,10))" class="row-actions shortcuts">
              按开始日期填入
              <button type="button" @click="fillDay('08:00','18:00')">全天</button>
              <button type="button" @click="fillDay('08:00','12:00')">上午</button>
              <button type="button" @click="fillDay('14:00','18:00')">下午</button>
            </div>
            <div class="range-info">
              <small>北京时间 · 工作日 08–12 时、14–18 时，含调休安排</small>
              <button id="leave-check" class="text-link" type="button" :disabled="checking || !!issue" @click="checkRange">{{ checking ? '正在检查…' : '检查时间冲突' }}</button>
            </div>
            <p v-if="issue || checkError" role="alert" class="error">{{ issue || checkError }}</p>
            <div v-if="review" id="leave-review" class="hint" :class="{warning:review.conflicts.length || review.schedules.length}" aria-live="polite">
              <strong><CircleAlert v-if="review.conflicts.length || review.schedules.length" :size="16"/><CircleCheck v-else :size="16"/>
                共 {{ duration(review.minutes) }} · {{ review.conflicts.length ? '请假时段重叠，请重新选择' : review.schedules.length ? '与个人日程重叠' : '无时间冲突' }}
              </strong>
              <ul v-if="review.conflicts.length" id="leave-conflicts">
                <li v-for="item in review.conflicts" :key="item.id">{{ item.kind }} · {{ item.no }}<br />{{ interval(item.start,item.end) }}</li>
              </ul>
              <ul v-else-if="review.schedules.length" id="leave-schedules">
                <li v-for="item in review.schedules" :key="item.id">{{ item.date }} {{ item.start }}–{{ item.end }} · {{ item.title }}</li>
              </ul>
              <label v-if="!review.conflicts.length && review.schedules.length" class="check">
                <input id="leave-ack" v-model="acknowledge" type="checkbox" required />已核对，保留原日程并继续请假
              </label>
            </div>
            <section v-if="estimate" id="leave-estimate" class="estimate" aria-live="polite">
              <div><b>计假 {{ workingTime(estimate.workMinutes) }}</b> · 涉及 {{ estimate.workDays }} 个工作日，跳过 {{ estimate.skippedDays }} 天</div>
              <p v-for="b in estimate.balances" :key="b.year">
                {{ b.year }} 年{{ fields.kind }} · {{ b.remainingMinutes === null ? '不限额度' : '可用 ' + workingTime(b.remainingMinutes) }} · 本次占用 {{ workingTime(b.requestedMinutes) }}
              </p>
              <p>审批流程　{{ estimate.stages.map(stage => leaveStages[stage]).join(' → ') }}</p>
              <p v-if="estimate.issue" class="error">{{ estimate.issue }}</p>
            </section>
            <label>请假事由<textarea id="leave-reason" rows="3" v-model="fields.reason" maxlength="500" required placeholder="简述请假原因与工作交接情况" /></label>
            <div class="proofs">
              <label>证明材料{{ estimate?.proofRequired ? '（必传）' : '（选填）' }}
                <input id="leave-proof" type="file" multiple accept=".jpg,.jpeg,.png,.pdf" :disabled="uploading || proofs.length >= 5" @change="attach" />
              </label>
              <small>支持 JPG、PNG、PDF，单份不超过 5 MB，最多 5 份。请隐去无关个人信息。</small>
              <p v-if="uploading" role="status">正在上传…</p>
              <div v-for="(file,i) in proofs" :key="file.id">
                <span><Paperclip :size="14"/> {{ file.name }}</span>
                <button type="button" :disabled="uploading" class="text-link" @click="proofs.splice(i,1)">移除</button>
              </div>
              <p v-if="needsProof" class="error">本次请假请至少上传一份证明材料。</p>
            </div>
            <p v-if="detail" class="muted">{{ hints.resubmit }}</p>
          </template>
          <template v-else-if="detail && selected !== 'create'">
            <h3>{{ actions[selected] }}</h3>
            <p class="hint" :class="{ warning: requiresNote || selected === 'withdraw' }">{{ selected === 'approve' && nextSigner ? '同意后转交' + leaveStages[nextSigner.stage] + '（' + nextSigner.name + '）审批。' : hints[selected] }}</p>
            <label v-if="selected === 'report'">实际返岗时间（北京时间）
              <input id="leave-return-at" v-model="actualEnd" type="datetime-local" :min="detail.start" max="2099-12-31T23:59" required />
            </label>
            <label>{{ requiresNote ? '退回原因' : '处理说明（选填）' }}
              <textarea id="leave-note" rows="3" v-model="note" maxlength="500" :required="requiresNote" />
            </label>
          </template>
        </fieldset>
      </form>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <button v-if="stale || (!detail && !selected && error)" class="action-link" @click="show(currentId)">重新读取最新记录</button>
      <section v-if="detail" class="history">
        <h3>办理记录</h3>
        <ol>
          <li v-for="e in history" :key="e.version" :data-leave-event="e.version">
            <div><b>{{ e.actor }} · {{ e.action === 'resubmit' ? '重新提交' : actions[e.action] }}</b><time>{{ localTime(e.createdAt) }}</time></div>
            <p v-if="e.action === 'create' || e.action === 'resubmit'">第 {{ e.revision }} 版 · {{ e.kind }}<br />{{ interval(e.start,e.end) }}</p>
            <p v-if="e.action === 'report' && e.actualEnd">返岗时间　{{ e.actualEnd.replace('T',' ') }}</p>
            <p v-if="e.note">{{ e.note }}</p>
          </li>
        </ol>
      </section>
    </div>
    <template #footer>
      <div class="operations">
        <template v-if="selected">
          <ElButton :disabled="saving || uploading" @click="cancel">取消</ElButton>
          <ElButton id="leave-save" :type="requiresNote || selected === 'withdraw' ? 'danger' : 'primary'"
            native-type="submit" form="leave-form" :loading="saving" :disabled="stale || uploading || (editing && (!!issue || !!estimate?.issue || !!needsProof || !!review?.conflicts.length || (!!review?.schedules.length && !acknowledge)))">
            {{ editing && needsProof ? '请先上传证明' : editing && estimate?.issue ? '请核对计假规则' : selected === 'resubmit' ? '重新提交' : actions[selected] }}
          </ElButton>
        </template>
        <template v-else-if="detail?.actions.length">
          <ElButton v-for="(key,i) in detail.actions" :key="key" :id="'leave-action-' + key"
            :type="key === 'withdraw' || key === 'return' || key === 'sendBack' ? 'danger' : i === 0 ? 'primary' : undefined"
            :plain="key === 'withdraw' || key === 'return' || key === 'sendBack'" @click="start(key)">
            {{ actions[key] }}
          </ElButton>
        </template>
        <ElButton v-else @click="open=false">关闭</ElButton>
      </div>
    </template>
  </ElDrawer>
</template>

<style scoped src="./case-history.css"></style>
<style scoped>
.leave-details { display:grid; gap:18px; grid-template-columns:minmax(0,1fr); overflow-wrap:anywhere; }
header,.period,.calendar-link,.range-info,.hint strong { display:flex; align-items:center; gap:10px; }
header div { flex:1; min-width:0; }
header p,.range-info small { color:var(--muted); font-size:12px; }
header p { margin-top:4px; }
.avatar { width:44px; height:44px; border-radius:13px; display:grid; place-items:center; color:#346ccc; background:#e9f0ff; }
.facts { border:1px solid var(--line); border-radius:13px; overflow:hidden; font-size:14px; }
.period { background:#f2f7ff; color:#275599; padding:13px 16px; flex-wrap:wrap; font-weight:600; }
.period b { margin-left:auto; }
dl { padding:15px; display:grid; gap:11px; line-height:1.6; grid-template-columns:5em 1fr; }
dt,.muted { color:var(--muted); }
dd { margin:0; white-space:pre-wrap; }
.calendar-link { width:100%; padding:12px 16px; border-top:1px solid var(--line); color:var(--teal); font-weight:600; }
.calendar-link svg:last-child { margin-left:auto; }
.hint { font-size:13px; padding:12px 14px; background:#ebf8f4; border-radius:10px; color:#09665a; white-space:pre-wrap; }
.warning { background:#fff5e6; color:#924d11; }
.hint strong { gap:6px; }
.hint ul { margin:9px 0 0; list-style:none; max-height:145px; overflow:auto; }
.hint li { padding:4px 0; line-height:1.6; }
.hint .check { margin-top:10px; font-weight:600; }
.range-info { justify-content:space-between; flex-wrap:wrap; font-size:13px; }
.shortcuts { flex-wrap:wrap; font-size:13px; color:var(--muted); }
.shortcuts button { background:#edf6f4; color:var(--teal); border-radius:6px; padding:5px 11px; }
.shortcuts button:hover { background:#dcefeb; }
.current,.leave-download { color:var(--teal); font-weight:600; }
.leave-download { display:block; text-align:left; overflow-wrap:anywhere; max-width:100%; }
.leave-download svg,.proofs svg { vertical-align:middle; }
.estimate,.proofs { display:grid; min-width:0; gap:7px; font-size:13px; }
.estimate { border:1px solid #dbe7fb; background:#f3f7ff; color:#275599; padding:13px; border-radius:10px; }
.proofs input { display:block; margin-top:8px; width:100%; padding:5px; }
.proofs small { color:var(--muted); }
.proofs div { display:flex; gap:10px; justify-content:space-between; }
.proofs button { white-space:nowrap; }
.editor { border:0; padding:0; margin:0; min-width:0; gap:15px; grid-template-columns:minmax(0,1fr); }
.times { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,215px),1fr)); gap:13px; }
.times label { display:grid; gap:9px; font-weight:600; min-width:0; }
textarea { font-weight:400; resize:vertical; padding:10px 12px; border:1px solid #d6e1e5; width:100%; border-radius:8px; line-height:1.6; }
textarea:focus { outline:2px solid #85c4bb; }
</style>
