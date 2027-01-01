<script setup lang="ts">
import FieldGuide from './FieldGuide.vue'
import { computed, nextTick, onBeforeUnmount, reactive, ref, shallowRef } from 'vue'
import { ElButton, ElDrawer, ElMessage, ElMessageBox } from 'element-plus'
import { Camera, Check, Clock, Soup, X } from '@lucide/vue'
import { ApiError, errorText, request } from './api'
import { createReadGuard } from './scoped-read'
import { localTime } from './office'
import { useCasePhotos } from './case-photos'
import RepairFiles from './RepairFiles.vue'
import { actionIssue, foodFields, foodInput } from './food'
import { foodActions, foodCategories, foodKinds, foodStates,
  type FoodAction, type FoodCreate, type FoodDetail, type FoodHall, type FoodKind, type FoodPublish } from '../../shared/food'

const props = defineProps<{ halls: FoodHall[] }>()
const emit = defineEmits<{ changed: [reset?: boolean] }>()
const guard = createReadGuard()
const open = ref(false)
const loading = ref(false)
const saving = ref(false)
const stale = ref(false)
const error = ref('')
const progress = ref('')
const panel = ref<HTMLFormElement>()
const top = ref<HTMLElement>()
const detail = shallowRef<FoodDetail>()
const itemId = ref(0)
const action = ref<FoodAction>()
const fields = reactive(foodFields())
const kind = ref<FoodKind>()
const hallId = ref(0)
const category = ref('')
const description = ref('')
const abnormal = ref('')
const requestId = ref('')
const publication = shallowRef<FoodHall>()
const bulletin = ref('')
const { photos, addPhotos, uploadPhotos } = useCasePhotos()
const canAttach = computed(() => !!kind.value || action.value === 'fix')
const choices = computed(() => props.halls.filter(h => kind.value !== 'inspection' || h.roles.includes('inspect')))
const hall = computed(() => props.halls.find(h => h.id === (detail.value?.hallId ?? hallId.value)))
const heading = computed(() => kind.value ? foodKinds[kind.value] : publication.value ? '今日公示' : '食安事项详情')
const noteLabels = { assign:'核实意见与整改要求', fix:'实际整改情况', reject:'退回原因与补充要求', pass:'复核验收意见', remind:'' }
const actionLabel = computed(() => {
  if (action.value) return foodActions[action.value]
  if (publication.value) return publication.value.bulletin ? '更新公示' : '发布公示'
  return kind.value === 'inspection' ? '提交自查' : '提交反馈'
})
const history = computed(() => [...(detail.value?.events ?? [])].reverse())
const steps = ['triage', 'rectify', 'verify', 'done']
const index = computed(() => steps.indexOf(detail.value?.state ?? ''))
const stageNames = ['核实', '整改', '复核', '办结']
const dirty = computed(() => description.value.trim() || abnormal.value || fields.note.trim() || fields.reply.trim()
  || fields.workerId || fields.hours !== 24 || photos.value.length || bulletin.value !== (publication.value?.bulletin ?? ''))

async function canLeave() {
  if (saving.value) return false
  if (!open.value || !dirty.value) return true
  return !!await ElMessageBox.confirm('当前内容尚未提交，确认放弃修改吗？', '离开食安事项', {
    confirmButtonText:'放弃修改', cancelButtonText:'继续编辑',
  }).catch(() => false)
}
async function close(done: () => void) {
  if (await canLeave()) { guard.cancel(); done() }
}
function resetForm() {
  action.value = undefined
  kind.value = undefined
  publication.value = undefined
  Object.assign(fields, foodFields())
  description.value = abnormal.value = bulletin.value = progress.value = error.value = ''
  photos.value = []
}
function reset() {
  guard.cancel()
  resetForm()
  loading.value = stale.value = false
  detail.value = undefined
  itemId.value = 0
}
async function show(id: number) {
  if (!await canLeave()) return
  reset()
  const ticket = guard.begin()
  itemId.value = id
  open.value = loading.value = true
  try {
    const data = await request<FoodDetail>('food/' + id, undefined, undefined, ticket.signal)
    if (guard.accepts(ticket) && data.id === id) detail.value = data
  } catch (e) {
    if (guard.accepts(ticket)) { error.value = errorText(e); emit('changed') }
  } finally { if (guard.accepts(ticket)) loading.value = false }
}
function create(type: FoodKind, selectedHall: number) {
  if (open.value) return
  reset()
  requestId.value = crypto.randomUUID()
  kind.value = type
  hallId.value = (choices.value.find(h => h.id === selectedHall) ?? choices.value[0])?.id ?? 0
  category.value = foodCategories[type][0]
  open.value = true
}
function publish(entry: FoodHall) {
  if (open.value || !entry.roles.includes('inspect')) return
  reset()
  publication.value = entry
  bulletin.value = entry.bulletin
  open.value = true
}
async function start(operation: FoodAction) {
  if (saving.value || !detail.value?.actions.includes(operation)) return
  resetForm()
  action.value = operation
  await nextTick()
  panel.value?.scrollIntoView({ block:'nearest' })
}
async function cancelEdit() {
  if (!await canLeave()) return
  if (detail.value) resetForm()
  else open.value = false
}
function issue() {
  if (publication.value) return bulletin.value.trim() ? '' : '请填写今日公示内容。'
  if (kind.value) {
    if (!choices.value.some(h => h.id === hallId.value)) return '请选择可办理的食堂。'
    if (kind.value === 'inspection' && !abnormal.value) return '请选择自查结果。'
    if (!description.value.trim()) return '请填写具体情况。'
    return ''
  }
  if (detail.value && action.value) return actionIssue(detail.value, hall.value, action.value, fields, photos.value.length)
  return '事项已更新，请重新打开。'
}
async function save() {
  if (saving.value || stale.value || loading.value || !open.value) return
  error.value = issue()
  if (error.value) return
  saving.value = true
  try {
    if (publication.value) {
      const entry = publication.value
      const payload: FoodPublish = { hallId:entry.id, version:entry.publicationVersion, bulletin:bulletin.value.trim() }
      await request('food/publish', payload)
      ElMessage.success('今日公示已更新')
      open.value = false
      emit('changed')
      return
    }
    const files = canAttach.value ? await uploadPhotos(value => { progress.value = value }) : []
    const attachmentIds = files.map(file => file.id)
    progress.value = '正在提交'
    let result: FoodDetail
    if (kind.value) {
      const body: FoodCreate = { requestId:requestId.value, kind:kind.value, hallId:hallId.value,
        category:category.value, description:description.value.trim(), attachmentIds }
      if (kind.value === 'inspection') body.abnormal = abnormal.value === 'true'
      result = await request<FoodDetail>('food', body)
    } else if (detail.value && action.value) {
      const body = foodInput(detail.value, action.value, fields, attachmentIds)
      result = await request<FoodDetail>('food/' + detail.value.id + '/actions', body)
    } else return
    if (!open.value) return
    emit('changed', !!kind.value)
    if (action.value === 'reject') {
      ElMessage.success('已退回负责人补充整改')
      open.value = false
      return
    }
    ElMessage.success(action.value === 'remind' ? '已发送催办提醒' : result.no + ' · ' + foodStates[result.state])
    resetForm()
    detail.value = result
    itemId.value = result.id
    await nextTick()
    top.value?.scrollIntoView({ block:'start' })
  } catch (e) {
    error.value = errorText(e)
    if (e instanceof ApiError && [403,409].includes(e.status)) {
      if (e.status === 403) detail.value = undefined
      stale.value = true
      emit('changed')
    }
  } finally { saving.value = false; progress.value = '' }
}
defineExpose({ show, create, publish, canLeave, busy: () => open.value })
onBeforeUnmount(() => { open.value = false; guard.cancel() })
</script>

<template>
  <ElDrawer v-model="open" :title="heading" size="min(590px,100%)" destroy-on-close :before-close="close"
    :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving" @closed="reset">
    <div class="food-details" ref="top">
      <p v-if="loading" role="status">正在读取食安事项…</p>
      <template v-if="detail">
        <header>
          <span class="crest"><Soup :size="22" /></span>
          <div><h2>{{ detail.title }}</h2><p>{{ detail.hall }} · <span id="food-no">{{ detail.no }}</span></p></div>
          <span id="food-state" class="tag" :class="{ amber:detail.todo, rejected:detail.overdue }">{{ foodStates[detail.state] }}</span>
        </header>
        <ol v-if="index >= 0" class="steps" aria-label="处理进度">
          <li v-for="(name, i) in stageNames" :key="name" :class="{ finished:i < index || index === 3, active:i === index }">
            <span><Check v-if="i < index || index === 3" :size="13" /><template v-else>{{ i+1 }}</template></span>{{ name }}
          </li>
        </ol>
        <section class="facts">
          <p>{{ foodKinds[detail.kind] }} · {{ localTime(detail.createdAt) }}</p>
          <p v-if="detail.description" class="multiline">{{ detail.description }}</p>
          <p v-if="detail.worker">整改负责人　{{ detail.worker }}</p>
          <p v-if="detail.dueAt" class="clock" :class="{ error:detail.overdue }">
            <Clock :size="15" />{{ detail.overdue ? '已超时' : '办理截止' }}　{{ localTime(detail.dueAt) }}
          </p>
          <p v-if="detail.reminders">累计催办 {{ detail.reminders }} 次</p>
          <p v-if="detail.reply" id="food-response" class="multiline response">办结回复　{{ detail.reply }}</p>
        </section>
      </template>

      <form v-if="kind || publication || action" id="food-form" ref="panel" @submit.prevent="save">
        <fieldset class="editor" :disabled="saving || stale">
          <template v-if="publication">
            <label>{{ publication.name }} · 今日公示
              <textarea v-model="bulletin" id="food-bulletin" rows="6" maxlength="300" placeholder="填写今日供餐安排或食安提示" />
            </label>
            <p class="tip">公示对校内食堂用户可见，当日有效。请勿填写个人信息或工单详情。</p>
          </template>
          <template v-if="kind">
          <FieldGuide :fields="[['food-hall','食堂',hallId], ['food-description','现场情况',description]]"
            hint="说明位置和具体情况，现场照片请避开学生面部。" />
            <label>食堂
              <select id="food-hall" v-model="hallId">
                <option v-for="h in choices" :key="h.id" :value="h.id">{{ h.name }}</option>
              </select>
            </label>
            <label>{{ kind === 'inspection' ? '自查项目' : '反馈类别' }}
              <select id="food-category" v-model="category">
                <option v-for="option in foodCategories[kind]" :key="option">{{ option }}</option>
              </select>
            </label>
            <label v-if="kind === 'inspection'">自查结果
              <select id="food-abnormal" v-model="abnormal">
                <option value="" disabled>请选择结果</option>
                <option value="false">未发现异常</option><option value="true">发现问题，转整改</option>
              </select>
            </label>
            <label>{{ kind === 'inspection' ? '现场记录' : '问题描述' }}
              <textarea v-model="description" id="food-description" rows="4" maxlength="500" placeholder="写明时间、位置和具体情况，最多 500 字" />
            </label>
            <p v-if="abnormal === 'true'" class="tip">提交后自动派给本食堂具备整改资格的负责人。</p>
          </template>
          <template v-if="action">
            <h3>{{ foodActions[action] }}</h3>
            <template v-if="action === 'assign'">
              <label>整改负责人
                <select id="food-worker" v-model="fields.workerId">
                  <option :value="0" disabled>请选择负责人</option>
                  <option v-for="worker in hall?.workers" :key="worker.id" :value="worker.id">{{ worker.name }}</option>
                </select>
              </label>
              <p v-if="!hall?.workers.length" class="error">暂无可派单的负责人，请联系管理员核对食堂授权。</p>
              <label>整改时限（小时）
                <input v-model.number="fields.hours" type="number" min="1" max="168" step="1" id="food-hours" />
              </label>
            </template>
            <p v-if="action === 'remind'" class="tip">确认向当前办理人发送超时催办提醒？</p>
            <label v-else>{{ noteLabels[action] }}
              <textarea v-model="fields.note" id="food-note" maxlength="500" rows="4" placeholder="填写实际情况或意见，最多 500 字" />
            </label>
            <label v-if="action === 'pass'">给提交人的回复
              <textarea v-model="fields.reply" id="food-reply" maxlength="200" rows="3" placeholder="向提交人说明办结结果，最多 200 字" />
            </label>
          </template>
          <div v-if="canAttach">
            <label class="picker"><Camera :size="20" />{{ action === 'fix' ? '添加整改佐证（必填）' : '添加现场照片（选填）' }}
              <input id="food-photos" type="file" multiple accept=".jpg,.jpeg,.png" @change="error = addPhotos($event)" />
            </label>
            <p>最多 4 张 JPG 或 PNG 照片，单张不超过 5 MB。</p>
            <div class="photo" v-for="(photo, i) in photos" :key="i">
              <span>{{ photo.name }}</span><button type="button" :aria-label="'移除' + photo.name"
                @click="photos = photos.filter((_, index) => index !== i); error = ''"><X :size="16" /></button>
            </div>
          </div>
        </fieldset>
      </form>
      <section v-if="detail && history.length" class="history">
        <h3>办理记录</h3>
        <ol>
          <li v-for="(event, i) in history" :key="i" :data-food-event="event.action">
            <div>
              <b>{{ event.action === 'create' ? foodKinds[detail.kind] : event.action === 'auto' ? '系统超时提醒' : foodActions[event.action] }}</b>
              <span>{{ event.actor }}</span><time>{{ localTime(event.createdAt) }}</time>
            </div>
            <p v-if="event.note && !(event.action === 'create' && event.note === detail.description)">{{ event.note }}</p>
            <RepairFiles v-if="event.files.length" :files="event.files" photo-title="食安现场照片" />
          </li>
        </ol>
      </section>
    </div>
    <template #footer>
      <div v-if="error" class="error error-box" role="alert">
        {{ error }}
        <button v-if="itemId && (!detail || stale)" class="text-link" @click="show(itemId)">重新读取</button>
        <p v-else-if="stale">请关闭窗口，刷新后再办理。</p>
      </div>
      <div class="operations">
        <template v-if="kind || publication || action">
          <ElButton :disabled="saving" @click="cancelEdit">取消</ElButton>
          <ElButton id="food-submit" native-type="submit" form="food-form" :type="action === 'reject' ? 'danger' : 'primary'"
            :loading="saving" :disabled="stale">{{ progress || actionLabel }}</ElButton>
        </template>
        <template v-else-if="detail?.actions.length">
          <ElButton v-for="op in detail.actions" :key="op" :id="'food-' + op" :plain="op === 'reject'"
            :type="op === 'reject' ? 'danger' : 'primary'" @click="start(op)">{{ foodActions[op] }}</ElButton>
        </template>
        <ElButton v-else id="food-close" @click="open = false">关闭</ElButton>
      </div>
    </template>
  </ElDrawer>
</template>

<style scoped src="./case-history.css"></style>
<style scoped>
.food-details { display:grid; gap:18px; grid-template-columns:minmax(0,1fr); overflow-wrap:anywhere; }
header, .picker, .photo, .clock, .steps li { display:flex; align-items:center; gap:10px; }
.crest { display:grid; place-items:center; width:44px; height:44px; border-radius:14px; background:#def5e7; color:#107455; }
header div { flex:1; }
header p,.facts p { font-size:13px; }
header p { margin-top:4px; }
.steps { display:grid; grid-template-columns:repeat(4,1fr); gap:6px; }
.steps li { flex-wrap:wrap; gap:6px; justify-content:center; padding:9px 3px; color:#617775; background:#f0f5f4; border-radius:9px; font-size:13px; }
.steps li span { border-radius:50%; width:18px; height:18px; display:grid; place-items:center; border:1px solid currentColor; font-size:11px; }
.steps .finished { background:#e4f7ef; color:var(--teal); }
.steps .active { color:white; background:var(--teal); }
.facts { display:grid; gap:6px; border-radius:12px; border:1px solid var(--line); padding:13px 16px; }
.facts .multiline { font-size:14px; }
.response,.tip { padding:10px 13px; border-radius:10px; background:#edf9f0; color:var(--teal); }
.editor { gap:14px; }
textarea { font:inherit; font-weight:400; padding:10px 12px; border:1px solid #d6e1e5; resize:vertical; width:100%; border-radius:8px; line-height:1.6; }
textarea:focus,.picker:focus-within { outline:2px solid #85c4bb; }
.picker { position:relative; justify-content:center; background:#f2faf7; border:1px dashed #7ab8aa; border-radius:12px; color:var(--teal); padding:19px 0; margin-bottom:7px; cursor:pointer; }
.editor .picker input { height:100%; position:absolute; inset:0; opacity:0; cursor:pointer; }
.photo { justify-content:space-between; background:#f6f8f9; padding:10px; margin-top:7px; border-radius:9px; font-size:13px; }
.error-box { margin-bottom:12px; text-align:left; }
.history li>div:first-child { flex-wrap:wrap; }
</style>
