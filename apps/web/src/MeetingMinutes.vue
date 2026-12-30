<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import { ElButton, ElMessage, ElMessageBox } from 'element-plus'
import { ChevronRight, FileText, Plus, Trash2 } from '@lucide/vue'
import { request, errorText } from './api'
import { localTime } from './office'
import { createReadGuard } from './scoped-read'
import { minutesIssue } from './meeting-tasks'
import type { Detail, MeetingAudience } from './meetings'
import { taskStatus, type MinuteTaskInput, type MinutesPublish, type OfficeFile } from '../../shared/meeting-tasks'
import OfficeFiles from './OfficeFiles.vue'
import MeetingAssignment from './MeetingAssignment.vue'

const props = defineProps<{ detail:Detail; loading:boolean }>()
const emit = defineEmits<{ updated:[data:Detail]; task:[id:number] }>()
const busy = defineModel<boolean>('busy',{required:true})
const editing = ref(false), appending = ref(false), fetching = ref(false)
const body = ref(''), issue = ref(''), loadError = ref('')
const audience = shallowRef<MeetingAudience>()
const files = ref<OfficeFile[]>([]), tasks = ref<MinuteTaskInput[]>([])
const guard = createReadGuard()
const published = computed(() => props.detail.minutes)
const host = computed(() => 'attendees' in props.detail)
const started = computed(() => props.detail.now >= props.detail.start)
const rows = computed(() => props.detail.tasks ?? [])
const finished = computed(() => rows.value.filter(t => t.state==='accepted').length)
let requestId = ''

async function canLeave() {
  if (busy.value) return false
  if (!editing.value || !body.value && !tasks.value.length && !files.value.length) return true
  return !!await ElMessageBox.confirm('离开后将丢失本次编写的内容。','放弃尚未发布的修改？',{
    confirmButtonText:'放弃修改',cancelButtonText:'继续填写',type:'warning',
  }).catch(() => false)
}
async function cancel() {
  if (await canLeave()) { editing.value = false; guard.cancel() }
}
async function loadPeople() {
  const ticket = guard.begin()
  fetching.value = true
  loadError.value = ''
  try {
    const people = await request<MeetingAudience>('meetings/audience',undefined,undefined,ticket.signal)
    if (guard.accepts(ticket)) audience.value = people
  } catch (e) { if (guard.accepts(ticket)) loadError.value = errorText(e) }
  finally { if (guard.accepts(ticket)) fetching.value = false }
}
function add() {
  if (tasks.value.length < 30) tasks.value.push({title:'',assigneeId:0,due:''})
}
function edit() {
  if (busy.value || props.loading || editing.value) return
  appending.value = !!published.value
  requestId = crypto.randomUUID()
  issue.value = body.value = ''
  files.value = []
  tasks.value = []
  audience.value = undefined
  editing.value = true
  if (appending.value) add()
  void loadPeople()
}
async function publish() {
  if (busy.value || props.loading || !editing.value || !host.value) return
  const draft: MinutesPublish = { requestId, body:body.value.trim(), attachmentIds:files.value.map(f=>f.id),
    tasks:tasks.value.map(t => ({...t,title:t.title.trim()})) }
  issue.value = minutesIssue(draft,appending.value,audience.value)
  if (issue.value) return
  busy.value = true
  try {
    const path = 'meetings/' + props.detail.id + (appending.value ? '/tasks' : '/minutes')
    const data = await request<Detail>(path,appending.value ? {requestId,tasks:draft.tasks} : draft)
    if (guard.released()) return
    editing.value = false
    emit('updated',data)
    ElMessage.success(appending.value ? '已分派待办' : '会议纪要已发布')
  } catch (e) { if (!guard.released()) issue.value = errorText(e) }
  finally { busy.value = false }
}
onBeforeUnmount(() => guard.cancel())
defineExpose({ canLeave, editing })
</script>

<template>
  <section v-if="host || published || rows.length" class="minutes">
    <header>
      <h3><FileText :size="17"/>会议纪要</h3>
      <ElButton v-if="host && !editing && started" id="minutes-edit" plain type="primary" :disabled="busy || loading" @click="edit">
        {{ published ? '追加待办' : '编写纪要' }}
      </ElButton>
      <span v-else-if="host && !started" class="muted">会议开始后可发布纪要</span>
    </header>
    <template v-if="published">
      <small class="muted">{{ localTime(published.publishedAt) }} 发布</small>
      <p class="multiline">{{ published.body }}</p>
      <OfficeFiles label="纪要附件" :model-value="published.files" />
    </template>
    <form v-if="editing" @submit.prevent="publish">
      <fieldset class="editor" :disabled="busy">
        <template v-if="!appending">
          <label>纪要正文<textarea id="minutes-body" v-model="body" rows="5" maxlength="5000" required placeholder="概括讨论结论、执行要求和后续安排" /></label>
          <OfficeFiles label="纪要附件" picker="minutes-files" v-model="files" v-model:busy="busy" />
        </template>
        <div>
          <h4>{{ appending ? '追加待办' : '纪要事项转待办（选填）' }}</h4>
          <p class="muted">每项指定一名责任人，按北京时间计算截止日。非参会人仅接收分派给本人的事项。</p>
        </div>
        <p v-if="fetching" role="status">正在读取人员…</p>
        <p v-else-if="loadError" role="alert" class="error">{{ loadError }} <button type="button" class="text-link" @click="loadPeople">重试</button></p>
        <template v-if="audience">
          <div v-for="(task,i) in tasks" :key="i" class="entry">
            <header>
              <strong>事项 {{ i+1 }}</strong>
              <button type="button" class="text-link red" @click="tasks.splice(i,1)"><Trash2 :size="14"/>移除</button>
            </header>
            <label>落实要求<input :id="'minutes-title-'+i" v-model="task.title" required maxlength="200" placeholder="请写明需要完成的事项及验收要求" /></label>
            <MeetingAssignment prefix="minutes-" :suffix="'-'+i" :audience="audience" v-model:owner="task.assigneeId" v-model:due="task.due" />
          </div>
          <button id="minutes-add" type="button" class="text-link" :disabled="tasks.length>=30" @click="add">
            <Plus :size="16"/>添加事项（{{ tasks.length }}/30）
          </button>
        </template>
        <p v-if="!appending" class="muted">纪要将发送给全体参会人。发布后正文和附件固定，可继续追加待办。</p>
        <p v-if="issue" class="error" role="alert">{{ issue }}</p>
      </fieldset>
      <div class="actions">
        <ElButton :disabled="busy" @click="cancel">取消</ElButton>
        <ElButton id="minutes-publish" type="primary" native-type="submit" :loading="busy" :disabled="loading || !audience && !!tasks.length">
          {{ appending ? '确认分派' : tasks.length ? '发布纪要并分派' : '发布纪要' }}
        </ElButton>
      </div>
    </form>
    <div v-if="rows.length" class="assigned">
      <strong>{{ host ? '落实进度' : '我的会议待办' }} · 已验收 {{ finished }} / {{ rows.length }}</strong>
      <button v-for="row in rows" :key="row.id" :data-meeting-task-id="row.id" :disabled="busy" @click="emit('task',row.id)">
        <span>{{ row.title }}<small class="muted">{{ row.assignee }} · {{ row.due }} 截止</small></span>
        <span class="tag" :class="{rejected:row.overdue,in_review:row.state==='submitted' && !row.overdue}">{{ taskStatus(row) }}</span>
        <ChevronRight :size="16"/>
      </button>
    </div>
  </section>
</template>

<style scoped src="./meal-editor.css"></style>
<style scoped>
.minutes,.entry,.assigned { display:grid; gap:12px; min-width:0; grid-template-columns:minmax(0,1fr); }
.minutes { border-block:1px solid var(--line); padding:16px 0; }
header,h3,.assigned button { display:flex; align-items:center; gap:8px; }
h3 { color:#4a4269; }
header { justify-content:space-between; flex-wrap:wrap; }
form,.assigned button { padding:14px; border-radius:12px; background:#f6f8fb; }
.entry { border:1px solid var(--line); background:white; padding:12px; border-radius:10px; }
.actions { text-align:right; margin-top:16px; }
.assigned button { text-align:left; }
.assigned button:hover { background:#eaf6f4; }
.assigned button span:first-child { flex:1; min-width:0; overflow-wrap:anywhere; }
small { display:block; }
</style>
