<script setup lang="ts">
import FieldGuide from './FieldGuide.vue'
import { computed, nextTick, onBeforeUnmount, reactive, ref, shallowRef } from 'vue'
import { ElButton, ElDrawer, ElMessage, ElMessageBox } from 'element-plus'
import { CircleCheck, RefreshCw } from '@lucide/vue'
import { ApiError, errorText, request } from './api'
import { createReadGuard } from './scoped-read'
import { localTime } from './office'
import { targets, validate, type Audience, type Draft, type InboxDetail, type SentDetail } from './announcements'
import AudiencePicker from './AudiencePicker.vue'
import ReceiptRoster from './ReceiptRoster.vue'
import OfficeFiles from './OfficeFiles.vue'
import type { OfficeFile } from '../../shared/meeting-tasks'

const props = defineProps<{ admin: boolean }>()
const emit = defineEmits<{ changed: [] }>()
const open = ref(false), loading = ref(false), busy = ref(false), preview = ref(false)
const error = ref('')
const holder = ref<HTMLElement>()
const audience = shallowRef<Audience>()
const detail = shallowRef<InboxDetail | SentDetail>()
const guard = createReadGuard()
let requestId = '', currentId: number | undefined
const emptyDraft = (): Draft => ({ title: '', body: '', due: '', unitIds: [], userIds: [] })
const draft = reactive(emptyDraft())
const files = ref<OfficeFile[]>([])
const users = computed(() => audience.value?.users ?? [])
const selected = computed(() => targets(users.value, draft))

async function canLeave() {
  if (busy.value) return false
  if (!open.value || currentId || (!files.value.length && JSON.stringify(draft) === JSON.stringify(emptyDraft()))) return true
  return !!await ElMessageBox.confirm('关闭后将丢失尚未发布的内容。', '放弃这条通知？', {
    confirmButtonText: '放弃修改', cancelButtonText: '继续填写', type: 'warning',
  }).catch(() => false)
}
async function close(done: () => void) { if (await canLeave()) done() }
async function load() {
  if (busy.value) return
  const ticket = guard.begin()
  const id = currentId
  loading.value = true
  error.value = ''
  try {
    if (!id && props.admin) {
      const data = await request<Audience>('announcements/audience', undefined, undefined, ticket.signal)
      if (guard.accepts(ticket)) audience.value = data
    } else if (id) {
      const data = props.admin
        ? await request<SentDetail>('announcements/' + id, undefined, undefined, ticket.signal)
        : await request<InboxDetail>('announcements/' + id + '/open', {}, undefined, ticket.signal)
      if (guard.accepts(ticket)) {
        detail.value = data
        emit('changed')
      }
    }
  } catch (e) {
    if (guard.accepts(ticket)) { detail.value = undefined; error.value = errorText(e) }
  } finally { if (guard.accepts(ticket)) loading.value = false }
}
async function show(id?: number) {
  if ((!props.admin && !id) || !await canLeave()) return
  currentId = id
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
function review(value: boolean) {
  if (!audience.value || busy.value) return
  error.value = value ? validate(draft, audience.value.today, selected.value.length) : ''
  if (error.value) return
  preview.value = value
  toTop()
}
function update(data: SentDetail | InboxDetail) {
  currentId = data.id
  detail.value = data
  emit('changed')
}
async function save() {
  if (busy.value || loading.value) return
  const item = detail.value
  if (props.admin ? !preview.value : !item || 'recipients' in item || !item.readAt || item.ackAt) return
  busy.value = true
  error.value = ''
  try {
    const result = props.admin
      ? await request<SentDetail>('announcements', {
        ...draft, title: draft.title.trim(), body: draft.body.trim(), requestId, recipientIds: selected.value.map(u => u.id),
        attachmentIds: files.value.map(f => f.id),
      })
      : await request<InboxDetail>('announcements/' + currentId + '/ack', {})
    if (guard.released()) return
    preview.value = false
    audience.value = undefined
    update(result)
    ElMessage.success(props.admin ? '通知已发布' : '已确认收到')
    toTop()
  } catch (e) {
    if (guard.released()) return
    error.value = errorText(e)
    if (props.admin && e instanceof ApiError && e.status === 409) {
      preview.value = false
      audience.value = undefined
      draft.unitIds = []
      draft.userIds = []
      busy.value = false
      await load()
      if (audience.value) error.value = errorText(e) + ' 请重新选择收件人。'
    }
  } finally { busy.value = false }
}
onBeforeUnmount(() => guard.cancel())
defineExpose({ show, canLeave })
</script>

<template>
  <ElDrawer v-model="open" :title="detail ? admin ? '回执详情' : '行政通知' : preview ? '发布前预览' : currentId ? '通知详情' : '发起通知'"
    :size="admin ? 'min(755px, 100%)' : 'min(560px, 100%)'" destroy-on-close :before-close="close"
    :close-on-click-modal="false" :close-on-press-escape="!busy" :show-close="!busy" @close="guard.cancel()">
    <div ref="holder" class="notice-content">
      <p v-if="loading && !detail" role="status">正在加载…</p>
      <template v-else-if="detail">
        <header>
          <span class="tag" :class="{ rejected:detail.overdue }">{{ detail.overdue ? '已逾期' : '回执截止' }} {{ detail.due }}</span>
          <button v-if="admin" id="announcement-refresh" class="text-link" :disabled="loading || busy" @click="load">
            <RefreshCw :size="15" :class="{spin:loading}" />刷新
          </button>
        </header>
        <article>
          <h2>{{ detail.title }}</h2>
          <p class="hint">{{ detail.unitName }} · {{ detail.publisher }} · {{ localTime(detail.createdAt) }} · {{ detail.no }}</p>
          <p class="multiline">{{ detail.body }}</p>
        </article>
        <OfficeFiles label="通知附件" :model-value="detail.files" />
        <ReceiptRoster v-if="'recipients' in detail" :detail="detail" :loading="loading" v-model:busy="busy" @updated="update" />
        <div v-else class="policy-summary">
          <p v-if="detail.readAt">首次阅读 {{ localTime(detail.readAt) }}</p>
          <p v-if="detail.lastRemindAt">最近催办 {{ localTime(detail.lastRemindAt) }} · 累计 {{ detail.remindCount }} 次</p>
          <strong v-if="detail.ackAt" class="row-actions"><CircleCheck :size="16"/>已回执 {{ localTime(detail.ackAt) }}</strong>
          <p v-else>已读，尚未回执。{{ detail.overdue ? '已过截止日期，仍可确认收到。' : '请阅读正文后确认收到。' }}</p>
        </div>
      </template>
      <template v-else-if="audience && preview">
        <article>
          <span class="tag">回执截止 {{ draft.due }}（含当日）</span>
          <h2>{{ draft.title.trim() }}</h2>
          <p class="multiline">{{ draft.body.trim() }}</p>
        </article>
        <OfficeFiles label="通知附件" :model-value="files" />
        <div class="policy-summary">
          <h3 id="announcement-count">去重后共 {{ selected.length }} 名收件人</h3>
          <p>发布后收件名单固定，请核对姓名与部门。</p>
        </div>
        <div class="names">
          <span v-for="u in selected" :key="u.id" :data-preview-user="u.id">{{ u.name }} <small>{{ u.unitName }}</small></span>
        </div>
      </template>
      <form v-else-if="audience" class="editor" id="announcement-form" @submit.prevent="review(true)">
          <FieldGuide :fields="[['announcement-title','标题',draft.title], ['announcement-body','正文',draft.body], ['announcement-due','回执期限',draft.due]]"
            hint="选择接收范围，在预览中核对人数与附件。" />
        <label>通知标题<input id="announcement-title" v-model="draft.title" maxlength="100" placeholder="请输入通知标题" required /></label>
        <label>通知正文<textarea id="announcement-body" v-model="draft.body" placeholder="填写通知内容与办理要求" rows="5" maxlength="5000" required /></label>
        <label>回执截止日期（北京时间，含当日）
          <input id="announcement-due" v-model="draft.due" type="date" :min="audience.today" max="2099-12-31" required />
        </label>
        <OfficeFiles label="通知附件" picker="announcement-files" v-model="files" v-model:busy="busy" />
        <AudiencePicker :audience="audience" v-model:unit-ids="draft.unitIds" v-model:user-ids="draft.userIds" />
      </form>
      <button v-else class="text-link" @click="load"><RefreshCw :size="15"/>重新加载</button>
    </div>
    <template #footer>
      <p v-if="error" role="alert" class="error">{{ error }}</p>
      <div v-if="audience" class="foot">
        <strong aria-live="polite">去重后 {{ selected.length }} 人</strong>
        <ElButton v-if="preview" :disabled="busy" @click="review(false)">返回修改</ElButton>
        <ElButton v-if="preview" id="announcement-publish" type="primary" :loading="busy" @click="save">确认发布</ElButton>
        <ElButton v-else id="announcement-preview" :disabled="busy" type="primary" native-type="submit" form="announcement-form">预览通知</ElButton>
      </div>
      <ElButton v-else-if="detail && !('recipients' in detail) && detail.readAt && !detail.ackAt" id="announcement-ack" type="primary" :loading="busy" @click="save">确认收到</ElButton>
      <ElButton v-else :disabled="busy" @click="open = false">关闭</ElButton>
    </template>
  </ElDrawer>
</template>

<style scoped>
.notice-content,.names { display:grid; grid-template-columns:minmax(0,1fr); gap:17px; overflow-wrap:anywhere; }
header,.foot { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
.foot strong { color:var(--teal); margin-right:auto; }
.foot .el-button { margin:0; }
.error { margin-bottom:10px; text-align:left; }
article h2 { display:block; color:#173a38; font-size:20px; margin-top:8px; }
.multiline { margin-top:15px; font-size:15px; line-height:1.9; }
small { color:var(--muted); font-size:12px; }
.editor { grid-template-columns:minmax(0,1fr); gap:14px; }
textarea { font:inherit; font-weight:400; width:100%; line-height:1.65; padding:10px 12px; resize:vertical; border:1px solid #d6e1e5; border-radius:8px; }
textarea:focus { outline:2px solid #85c4bb; }
.names { grid-template-columns:repeat(2,minmax(0,1fr)); gap:12px; }
@media(max-width:540px) {
  .names { grid-template-columns:minmax(0,1fr); }
  .foot .el-button { padding-inline:9px; }
}
</style>
