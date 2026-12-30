<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef } from 'vue'
import { ElButton, ElDrawer, ElMessage, ElMessageBox } from 'element-plus'
import { CalendarClock, RefreshCw } from '@lucide/vue'
import { taskActions, taskStates, type MeetingTaskDetail, type OfficeFile, type TaskAction, type TaskDecision } from '../../shared/meeting-tasks'
import { actionHints, decisionIssue } from './meeting-tasks'
import type { MeetingAudience } from './meetings'
import { ApiError, request, errorText } from './api'
import { localTime } from './office'
import { createReadGuard } from './scoped-read'
import MeetingAssignment from './MeetingAssignment.vue'
import OfficeFiles from './OfficeFiles.vue'

defineProps<{ admin:boolean }>()
const emit = defineEmits<{ changed:[]; meeting:[id:number] }>()
const open = ref(false), busy = ref(false), stale = ref(false), loading = ref(false)
const detail = shallowRef<MeetingTaskDetail>()
const audience = shallowRef<MeetingAudience>()
const history = computed(() => [...(detail.value?.events ?? [])].sort((a,b) => b.version-a.version))
const eventLabels = { ...taskActions, assign:'分派待办',auto:'自动催办' }
const action = ref<TaskAction>()
const holder = ref<HTMLElement>()
const note = ref(''), issue = ref(''), due = ref(''), owner = ref(0)
const files = ref<OfficeFile[]>([])
const guard = createReadGuard()
const required = computed(() => action.value && ['feedback','return','reassign'].includes(action.value))
let requestId = '', currentId = 0

async function canLeave() {
  if (busy.value) return false
  if (!open.value || !action.value || !(files.value.length || note.value.trim() || owner.value)) return true
  return !!await ElMessageBox.confirm('离开后将丢失尚未提交的内容。','放弃本次办理？',{
    type:'warning',confirmButtonText:'放弃',cancelButtonText:'继续填写',
  }).catch(() => false)
}
async function close(done:()=>void) { if (await canLeave()) done() }
function reset() {
  action.value = undefined
  files.value = []
  audience.value = undefined
  note.value = due.value = issue.value = ''
  owner.value = 0
}
async function show(id:number) {
  if (!await canLeave()) return
  const ticket = guard.begin()
  currentId = id
  open.value = loading.value = true
  detail.value = undefined
  stale.value = false
  reset()
  try {
    const data = await request<MeetingTaskDetail>('meetings/tasks/'+id,undefined,undefined,ticket.signal)
    if (guard.accepts(ticket)) detail.value = data
  } catch (e) { if (guard.accepts(ticket)) issue.value = errorText(e) }
  finally { if (guard.accepts(ticket)) loading.value = false }
}
async function choose(key:TaskAction) {
  if (busy.value || loading.value || stale.value || !detail.value?.actions.includes(key)) return
  action.value = key
  requestId = crypto.randomUUID()
  void nextTick(() => holder.value?.scrollIntoView({block:'start'}))
  if (key !== 'reassign') return
  const ticket = guard.begin()
  loading.value = true
  try {
    const data = await request<MeetingAudience>('meetings/audience',undefined,undefined,ticket.signal)
    if (!guard.accepts(ticket)) return
    audience.value = data
    due.value = detail.value.due >= data.today ? detail.value.due : data.today
  } catch (e) { if (guard.accepts(ticket)) issue.value = errorText(e) }
  finally { if (guard.accepts(ticket)) loading.value = false }
}
async function cancel() {
  if (!loading.value && await canLeave()) reset()
}
async function save() {
  const row = detail.value, key = action.value
  if (!row || !key || busy.value || loading.value || stale.value) return
  const input: TaskDecision = {requestId,action:key,version:row.version,note:note.value.trim()}
  if (key==='feedback') input.attachmentIds = files.value.map(f=>f.id)
  if (key==='reassign') Object.assign(input,{assigneeId:owner.value,due:due.value})
  issue.value = decisionIssue(row,input,audience.value)
  if (issue.value) return
  busy.value = true
  try {
    const result = await request<MeetingTaskDetail>('meetings/tasks/'+row.id+'/actions',input)
    if (guard.released()) return
    detail.value = result
    reset()
    emit('changed')
    ElMessage.success('办理成功 · '+taskStates[result.state])
    void nextTick(() => holder.value?.scrollIntoView({block:'start'}))
  } catch (e) {
    if (guard.released()) return
    issue.value = errorText(e)
    if (e instanceof ApiError && [403,404,409].includes(e.status)) {
      stale.value = true
      emit('changed')
    }
  } finally { busy.value = false }
}
onBeforeUnmount(() => guard.cancel())
defineExpose({ show, canLeave })
</script>

<template>
  <ElDrawer v-model="open" title="会议督办详情" size="min(600px,100%)" destroy-on-close :before-close="close"
    :show-close="!busy" :close-on-press-escape="!busy" :close-on-click-modal="false" @close="guard.cancel()">
    <div ref="holder" class="drawer-body">
      <p v-if="loading && !detail" role="status">正在读取督办事项…</p>
      <template v-if="detail">
        <div class="line">
          <span class="tag" :data-task-state="detail.state" :class="{in_review:detail.state==='submitted',rejected:detail.state==='returned'}">
            {{ taskStates[detail.state] }}
          </span>
          <button class="text-link" :disabled="busy || loading" @click="show(currentId)"><RefreshCw :size="15"/>刷新</button>
        </div>
        <div class="summary">
          <h2>{{ detail.title }}</h2>
          <p>{{ detail.meetingTitle }} · {{ detail.meetingNo }} · {{ detail.publisher }} 发布</p>
          <button v-if="admin" class="text-link" @click="emit('meeting',detail.meetingId)">查看会议与纪要</button>
        </div>
        <div class="policy-summary">
          <strong>{{ detail.assignee }} · {{ detail.unitName }}</strong>
          <p v-if="!detail.available && detail.state!=='accepted'" class="warn">责任人已离岗，请及时核对办理情况。</p>
          <p class="deadline" :class="{warn:detail.overdue}">
            <CalendarClock :size="15"/>{{ detail.due }} 截止（北京时间）{{ detail.overdue ? '已逾期' : '' }}
          </p>
          <p v-if="detail.lastRemindAt">已催办 {{ detail.remindCount }} 次 · 最近 {{ localTime(detail.lastRemindAt) }}</p>
        </div>
        <form v-if="action" id="task-form" @submit.prevent="save">
          <fieldset class="editor" :disabled="busy || stale || loading">
            <div>
              <h3>{{ taskActions[action] }}</h3>
              <p class="muted">{{ actionHints[action] }}</p>
            </div>
            <p v-if="loading">正在读取人员…</p>
            <MeetingAssignment v-if="action==='reassign' && audience" prefix="task-" :audience="audience"
              :except="detail.assigneeId" v-model:owner="owner" v-model:due="due" />
            <label>{{ action==='feedback' ? '落实情况' : '办理说明' }}{{ required ? '' : '（选填）' }}
              <textarea id="task-note" v-model="note" :required="required" rows="3" maxlength="1000" />
            </label>
            <OfficeFiles v-if="action==='feedback'" picker="task-files" label="落实材料" v-model="files" v-model:busy="busy" />
          </fieldset>
        </form>
        <section>
          <h3>办理记录</h3>
          <div v-for="event in history" :key="event.version" class="task-event" :data-action="event.action">
            <div class="line"><strong>{{ eventLabels[event.action] }} · {{ event.actor }}</strong><small class="muted">{{ localTime(event.createdAt) }}</small></div>
            <p v-if="event.action==='assign' || event.action==='reassign'" class="muted">{{ event.assignee }} · {{ event.due }} 截止</p>
            <p v-if="event.note" class="multiline">{{ event.note }}</p>
            <OfficeFiles label="落实材料" :model-value="event.files"/>
          </div>
        </section>
      </template>
    </div>
    <template #footer>
      <p v-if="issue" role="alert" class="error">{{ issue }}</p>
      <div class="actions">
        <ElButton v-if="stale || !detail" :disabled="busy || loading" @click="show(currentId)">重新读取</ElButton>
        <template v-else-if="action">
          <ElButton :disabled="busy || loading" @click="cancel">取消</ElButton>
          <ElButton id="task-confirm" type="primary" native-type="submit" form="task-form" :loading="busy"
            :disabled="loading || action==='reassign' && !audience">确认{{ taskActions[action] }}</ElButton>
        </template>
        <template v-else-if="detail.actions.length">
          <ElButton v-for="key in detail.actions" :key="key" :id="'task-act-'+key" :disabled="busy"
            :type="key==='feedback' || key==='accept' || key==='remind' ? 'primary' : 'default'" @click="choose(key)">
            {{ taskActions[key] }}
          </ElButton>
        </template>
        <ElButton v-else @click="open=false">关闭</ElButton>
      </div>
    </template>
  </ElDrawer>
</template>

<style scoped src="./meal-editor.css"></style>
<style scoped>
.drawer-body,.summary, .task-event { display:grid; grid-template-columns:minmax(0,1fr); gap:8px; overflow-wrap:anywhere; }
.drawer-body { gap:18px; }
.summary h2 { font-size:19px; line-height:1.45; }
.summary p { color:var(--muted); font-size:13px; }
.line,.deadline,.actions { display:flex; gap:8px; align-items:center; flex-wrap:wrap; justify-content:space-between; }
.deadline { justify-content:flex-start; margin-top:6px; }
.warn { color:#ad4827; }
.actions { justify-content:flex-end; }
.actions .el-button { margin:0; }
form { padding:16px; border-radius:10px; background:#f6f8fb; }
.task-event { font-size:14px; border-bottom:1px solid var(--line); padding:16px 0; }
.error { text-align:left; margin-bottom:10px; }
</style>
