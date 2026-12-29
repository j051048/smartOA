<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, reactive, ref, shallowRef } from 'vue'
import { ElButton, ElDrawer, ElMessage, ElMessageBox } from 'element-plus'
import { ArrowRight, Camera, MapPin, RefreshCw, Wrench, X } from '@lucide/vue'
import { ApiError, errorText, request } from './api'
import { createReadGuard } from './scoped-read'
import { localTime, notificationScope, permissions, type Claim, type Scope, type User } from './office'
import { formatAmount, toCents } from './reimbursement'
import { actionInput, actionLabel, actionNames, invalidPhotos, newFields, reasonRequired, repairLabel, stateNames,
  type Action, type Provider, type Repair, type RepairFile } from './repairs'
import RepairFiles from './RepairFiles.vue'
import SentenceFill from './SentenceFill.vue'
import { deliveryIssue, deliveryLabels } from '../../shared/repair-service'

const props = defineProps<{ user: User }>()
const emit = defineEmits<{ changed: []; claim: [scope: Scope, item: Claim]; draft: [id: number] }>()
const guard = createReadGuard()
const providerGuard = createReadGuard()
const open = ref(false)
const detail = shallowRef<Repair>()
const selected = ref<Action | 'create'>()
const fields = reactive(newFields())
const providers = ref<Provider[]>([])
const photos = shallowRef<File[]>([])
const fileIds = new WeakMap<File, RepairFile>()
const error = ref('')
const loading = ref(false)
const saving = ref(false)
const stale = ref(false)
const holder = ref<HTMLElement>()
const panel = ref<HTMLFormElement>()
const currentId = ref<number>()
const requestId = ref('')
const events = computed(() => [...(detail.value?.events ?? [])].reverse())
const admin = computed(() => permissions(props.user).admin)
const followup = computed(() => detail.value?.followup)
const stageName = (key: string) => stateNames[key as keyof typeof stateNames] ?? key
const quote = computed(() => !detail.value?.amountCents ? undefined : events.value.find(
  e => e.action === 'quote' && e.quoteVersion === detail.value?.quoteVersion))
const needsPhotos = computed(() => ['create','quote','finish','progress'].includes(selected.value ?? ''))
const showReason = computed(() => selected.value && selected.value !== 'create' && reasonRequired.includes(selected.value))
const editing = computed(() => Object.values(fields).some(Boolean) || photos.value.length > 0)
const label = computed(() => selected.value === 'create' ? '提交报修' : selected.value && detail.value ? actionLabel(detail.value, selected.value) : '')
const negative = (key: string) => ['decline', 'terminate', 'reject'].includes(key)
const noteTitle = computed(() => selected.value === 'progress' ? '当前进度' : selected.value === 'quote' ? '费用明细' : selected.value === 'finish' ? '维修记录'
  : showReason.value ? '处理原因' : '处理意见（选填）')
const progress = ref('')
const heading = computed(() => selected.value === 'create' ? '新建报修' : '报修服务详情')

async function canLeave() {
  if (saving.value) return false
  if (!open.value || !editing.value) return true
  return !!await ElMessageBox.confirm('当前填写的内容尚未提交。要放弃修改吗？', '离开工单', {
    confirmButtonText:'放弃修改', cancelButtonText:'继续编辑',
  }).catch(() => false)
}
async function close(done: () => void) { if (await canLeave()) done() }
function reset() {
  providerGuard.cancel()
  selected.value = undefined
  error.value = ''
  progress.value = ''
  photos.value = []
  providers.value = []
  Object.assign(fields, newFields())
}
function closed() {
  guard.cancel()
  reset()
  detail.value = undefined
}
async function show(id?: number) {
  if (!await canLeave()) return
  const ticket = guard.begin()
  reset()
  open.value = true
  stale.value = false
  currentId.value = id
  detail.value = undefined
  loading.value = !!id
  if (!id) {
    requestId.value = crypto.randomUUID()
    selected.value = 'create'
    return
  }
  try {
    const result = await request<Repair>('repairs/' + id, undefined, undefined, ticket.signal)
    if (guard.accepts(ticket) && result.id === id) detail.value = result
  } catch (e) {
    if (guard.accepts(ticket)) { error.value = errorText(e); emit('changed') }
  } finally { if (guard.accepts(ticket)) loading.value = false }
}
async function start(action: Action) {
  if (saving.value || !detail.value?.actions.includes(action)) return
  reset()
  selected.value = action
  if (action === 'assign') {
    const ticket = providerGuard.begin()
    try {
      const list = await request<Provider[]>('repairs/providers', undefined, undefined, ticket.signal)
      if (providerGuard.accepts(ticket)) {
        providers.value = list.filter(p => p.available && (p.id !== detail.value?.providerId || detail.value?.followup?.needsReassign))
        if (!providers.value.length) error.value = '暂无可派单人员，请先在维保名册核对启用状态和合约。'
      }
    } catch (e) { if (providerGuard.accepts(ticket)) error.value = errorText(e) }
  }
  await nextTick()
  panel.value?.scrollIntoView({ block:'nearest' })
}
async function abandon() { if (await canLeave()) reset() }
function choose(e: Event) {
  const input = e.target as HTMLInputElement
  const files = [...photos.value, ...Array.from(input.files ?? [])]
  input.value = ''
  error.value = invalidPhotos(files)
  if (!error.value) photos.value = files
}
async function upload() {
  const out: RepairFile[] = []
  if (!needsPhotos.value) return out
  for (const file of photos.value) {
    progress.value = '正在上传 ' + (out.length + 1) + '/' + photos.value.length
    let uploaded = fileIds.get(file)
    if (!uploaded) {
      const form = new FormData()
      form.append('file', file)
      uploaded = await request<RepairFile>('attachments', form)
      fileIds.set(file, uploaded)
    }
    out.push(uploaded)
  }
  return out
}
function issue() {
  if (selected.value === 'create' && (!fields.title.trim() || !fields.place.trim() || !fields.description.trim())) return '请填写报修事项、地点和故障描述。'
  if (selected.value === 'assign' && !providers.value.some(p => p.id === fields.providerId)) return '请选择可派单的维修方。'
  if (selected.value === 'quote' && !toCents(fields.amount)) return '请输入大于零的金额，最多保留两位小数。'
  if (selected.value === 'quote' && !fields.basis.trim()) return '请填写费用依据。'
  if ((showReason.value || selected.value === 'quote' || selected.value === 'finish' || selected.value === 'progress') && !fields.note.trim())
    return '请填写' + noteTitle.value + '。'
  if (selected.value === 'progress' && !photos.value.length) return ''
  return needsPhotos.value ? invalidPhotos(photos.value) : ''
}
async function remind() {
  const row = detail.value
  if (!row?.followup.canRemind || !admin.value || saving.value || selected.value) return
  if (!await ElMessageBox.confirm(row.no + ' · ' + repairLabel(row) + '。将通知本环节办理人，每个环节限手动催办一次。',
    '确认催办', { confirmButtonText: '催办', cancelButtonText: '取消' }).catch(() => false)) return
  if (!open.value || row !== detail.value || saving.value || selected.value) return
  saving.value = true
  error.value = ''
  try {
    detail.value = await request<Repair>('repairs/' + row.id + '/remind', { version: row.version })
    ElMessage.success('催办已登记，请查看通知状态。')
  } catch (e) {
    error.value = errorText(e)
    if (e instanceof ApiError && [403,409].includes(e.status)) detail.value = undefined
  } finally { saving.value = false; emit('changed') }
}
async function save() {
  const action = selected.value
  if (!action || saving.value || stale.value) return
  error.value = issue()
  if (error.value) return
  saving.value = true
  try {
    const files = await upload()
    progress.value = '正在提交'
    const item = detail.value
    const payload = action === 'create' ? {
      requestId: requestId.value, title: fields.title.trim(), place: fields.place.trim(),
      description: fields.description.trim(), attachmentIds: files.map(f => f.id),
    } : item && actionInput(item, action, fields, files)
    if (!payload) { error.value = '请核对当前工单和提交内容。'; return }
    const result = await request<Repair>(action === 'create' ? 'repairs' : 'repairs/' + item!.id + '/actions', payload)
    if (!open.value) return
    reset()
    emit('changed')
    if (action === 'decline') {
      open.value = false
      ElMessage.success('已拒接，待行政重新派单')
      return
    }
    detail.value = result
    currentId.value = result.id
    ElMessage.success(action === 'create' ? '报修已提交，受理编号 ' + result.no : action === 'convert'
      ? '已生成报账草稿，请在本页继续填写维修报账' : '工单已更新')
    await nextTick()
    holder.value?.scrollIntoView({block:'start'})
  } catch (e) {
    error.value = errorText(e)
    if (e instanceof ApiError && e.status === 403 && currentId.value) {
      detail.value = undefined
      selected.value = undefined
      emit('changed')
    } else if (e instanceof ApiError && e.status === 409 && currentId.value) {
      stale.value = true
      emit('changed')
    }
  } finally { saving.value = false; progress.value = '' }
}
async function openClaim() {
  if (!detail.value?.claimId || saving.value) return
  const id = detail.value.claimId
  saving.value = true
  try {
    const claim = await request<Claim>('claims/' + id)
    const scope = notificationScope(props.user, claim)
    if (!scope || claim.id !== id || !open.value) { ElMessage.warning('请刷新后查看最新报账进度。'); return }
    saving.value = false
    emit('claim', scope, claim)
  } catch (e) { ElMessage.error(errorText(e)) }
  finally { saving.value = false }
}
defineExpose({ show, canLeave })
onBeforeUnmount(() => { open.value = false; guard.cancel(); providerGuard.cancel() })
</script>

<template>
  <ElDrawer v-model="open" :title="heading" size="min(585px, 100%)" destroy-on-close :before-close="close"
    :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving" @closed="closed">
    <div ref="holder" class="repair-details">
      <p v-if="loading" role="status">正在读取工单…</p>
      <template v-if="detail">
        <header>
          <span class="tool"><Wrench :size="20" /></span>
          <div><h2>{{ detail.title }}</h2><p><span id="repair-no">{{ detail.no }}</span>　{{ detail.applicant }} · {{ detail.unitName }}</p></div>
          <span id="repair-state" class="tag" :class="{ amber:detail.todo, rejected:detail.overdue }">{{ repairLabel(detail) }}</span>
        </header>
        <section class="facts">
          <div><span><MapPin :size="14" /> 地点</span>{{ detail.place }}</div>
          <div><span>故障描述</span>{{ detail.description }}</div>
          <div><span>维修方</span>{{ detail.worker || '待安排' }}</div>
          <div v-if="detail.approver && detail.state === 'pricing'"><span>费用审批</span>{{ detail.approver }}</div>
          <template v-if="quote">
            <div><span>报价 V{{ quote.quoteVersion }}</span><strong>¥ {{ formatAmount(quote.amountCents) }}</strong></div>
            <div><span>费用明细</span>{{ quote.note }}</div>
            <div><span>费用依据</span>{{ quote.basis }}</div>
            <RepairFiles :files="quote.files" />
          </template>
          <div v-else-if="['working','accepting','closed'].includes(detail.state)"><span>维修费用</span>免费维修</div>
        </section>
        <section v-if="followup && (followup.dueAt || detail.reminders?.length || admin && (followup.needsReassign || deliveryLabels[followup.delivery]))" id="repair-followup" class="followup">
          <div>
            <b>{{ detail.overdue ? '本环节已超时' : '办理跟进' }}</b>
            <ElButton v-if="admin && followup.canRemind && !selected" id="repair-remind" type="primary" plain size="small" :disabled="saving" @click="remind">催办</ElButton>
          </div>
          <p v-if="followup.dueAt">办理截止　{{ localTime(followup.dueAt) }}　已提醒 {{ followup.count }} 次</p>
          <p v-if="admin && followup.declined" class="attention">维修方已拒接，请查看拒接原因并重新派单。</p>
          <p v-if="admin && followup.needsReassign" class="attention">原派单授权已失效，请核实维保资格并重新派单。</p>
          <p v-if="admin && deliveryLabels[followup.delivery]" :class="{ attention: deliveryIssue(followup) }">
            {{ deliveryLabels[followup.delivery] }}{{ followup.reason ? ' · ' + followup.reason : '' }}
          </p>
          <p v-if="admin && followup.delivery === 'unknown'">请先联系维修方核实收件情况。</p>
          <p v-for="r in detail.reminders" :key="r.version + '-' + r.automatic" :data-repair-reminder="r.version">
            {{ localTime(r.createdAt) }}　{{ stageName(r.stage) }} · {{ r.automatic ? '系统超时提醒' : r.actor + ' 催办' }}
          </p>
        </section>
        <p v-if="detail.budgetHint" class="hint">{{ detail.budgetHint }}</p>
        <button v-if="detail.state === 'draft' && detail.mine" id="repair-draft" class="claim-link" :disabled="saving"
          @click="emit('draft', detail.id)">继续填写维修报账 · 补交发票等材料</button>
        <button v-if="detail.claimId && !selected" class="claim-link" id="repair-claim" :disabled="saving" @click="openClaim">
          关联报账　{{ detail.claimNo }}　{{ detail.claimState === 'archived' ? '已归档' : detail.claimState === 'rejected' ? '待补件' : '审批中' }}
          <ArrowRight :size="16" />
        </button>
      </template>
      <form v-if="selected" id="repair-form" ref="panel" @submit.prevent="save">
        <fieldset class="editor" :disabled="saving || stale">
          <template v-if="selected === 'create'">
            <SentenceFill mode="repair" :current="fields" :disabled="saving || stale" @apply="Object.assign(fields,$event)" />
            <label>报修事项<input id="repair-title" v-model="fields.title" maxlength="80" placeholder="例如 投影仪散热故障" required /></label>
            <label>报修地点<input id="repair-place" v-model="fields.place" maxlength="120" placeholder="楼栋、楼层和房间号" required /></label>
            <label>故障描述<textarea id="repair-description" v-model="fields.description" maxlength="1000" rows="5" placeholder="说明故障现象、发生时间和影响范围" required /></label>
          </template>
          <template v-else>
            <h3>{{ label }}</h3>
            <label v-if="selected === 'assign'">维修方
              <select id="repair-provider" v-model="fields.providerId" required>
                <option disabled :value="0">选择校内维修员或签约维保方</option>
                <option v-for="person in providers" :key="person.id" :value="person.id">
                  {{ person.kind === 'external' ? person.company : '校内维修' }} · {{ person.name }}　{{ person.phone }}
                </option>
              </select>
            </label>
            <template v-if="selected === 'quote'">
              <p class="warn">提交报价后，请暂停施工。使用部门负责人批准本次报价后方可继续收费维修。</p>
              <label>费用合计（元）<input id="repair-amount" v-model="fields.amount" inputmode="decimal" maxlength="12" placeholder="0.00" required /></label>
              <label>费用依据<textarea id="repair-basis" v-model="fields.basis" maxlength="500" rows="2" placeholder="现场检测结果或合约计费依据" required /></label>
            </template>
            <p v-if="selected === 'approve' && detail" class="hint">确认批准报价 V{{ detail.quoteVersion }}，金额 ¥ {{ formatAmount(detail.amountCents) }}。实际经费以报账提交时的余额为准。</p>
            <p v-if="selected === 'convert'" class="hint">维修金额按最终批复锁定。核对完工凭据后，可在 Web 或小程序继续办理报账。</p>
            <p v-if="selected === 'progress'" class="hint">进度将记入工单，不改变报价、办理环节和截止时间。</p>
            <label>{{ noteTitle }}<textarea id="repair-note" v-model="fields.note" maxlength="500" rows="3"
              :required="!!showReason || selected === 'quote' || selected === 'finish' || selected === 'progress'"
              :placeholder="selected === 'progress' ? '已完成的工作、待处理事项和预计完工时间' : selected === 'quote' ? '填写材料、配件、人工等费用明细' : '最多 500 字'" /></label>
          </template>
          <div v-if="needsPhotos">
            <label class="picker" for="repair-files"><Camera :size="20"/>{{ selected === 'progress' ? '进度照片（选填）' : selected === 'finish' ? '完工照片' : '现场照片' }}
              <input id="repair-files" type="file" multiple accept=".jpg,.jpeg,.png" @change="choose" />
            </label>
            <p>{{ selected === 'progress' ? '可附最多 4 张' : '上传 1 至 4 张' }} JPG 或 PNG 照片，单张不超过 5 MB。</p>
            <div v-for="(file, i) in photos" :key="i" class="selected-photo">
              <span>{{ file.name }}</span><button type="button" aria-label="移除照片" @click="photos = photos.filter(x => x !== file)"><X :size="16" /></button>
            </div>
          </div>
        </fieldset>
      </form>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <button v-if="stale || (!detail && !selected && error)" class="action-link" @click="show(currentId)"><RefreshCw :size="15" />重新加载</button>
      <section v-if="detail" class="history">
        <h3>流转记录</h3>
        <ol>
          <li v-for="e in events" :key="e.version" :data-event="e.version">
            <div><b>{{ e.actor }}</b><time>{{ localTime(e.createdAt) }}</time></div>
            <p>{{ e.action === 'create' ? '提交报修' : e.action === 'submit' ? '关联报账' : actionNames[e.action] }}
              <template v-if="e.amountCents && ['quote','approve','return','terminate'].includes(e.action)">
                V{{ e.quoteVersion }} · ¥ {{ formatAmount(e.amountCents) }}
              </template>
            </p>
            <p v-if="e.note">{{ e.note }}</p>
            <p v-if="e.basis">依据　{{ e.basis }}</p>
            <RepairFiles v-if="e.files.length && e.version !== quote?.version" :files="e.files" />
          </li>
        </ol>
      </section>
    </div>
    <template #footer>
      <div class="operations">
        <template v-if="selected">
          <ElButton :disabled="saving" @click="selected === 'create' ? close(() => open = false) : abandon()">取消</ElButton>
          <ElButton id="repair-save" :type="negative(selected) ? 'danger' : 'primary'" native-type="submit" form="repair-form" :loading="saving" :disabled="stale">
            {{ progress || label }}
          </ElButton>
        </template>
        <template v-else-if="detail?.actions.length">
          <ElButton v-for="(key, i) in detail.actions" :key="key" :id="'repair-action-' + key"
            :type="negative(key) ? 'danger' : i === 0 ? 'primary' : undefined" :plain="negative(key)" :disabled="saving" @click="start(key)">
            {{ actionLabel(detail, key) }}
          </ElButton>
        </template>
        <ElButton v-else :disabled="saving" @click="open = false">关闭</ElButton>
      </div>
    </template>
  </ElDrawer>
</template>

<style scoped src="./case-history.css"></style>
<style scoped>
.repair-details { display:grid; gap:17px; overflow-wrap:anywhere; grid-template-columns:minmax(0,1fr); }
header,.claim-link,.selected-photo,.picker { display:flex; align-items:center; gap:10px; }
header div { flex:1; min-width:0; }
header p { font-size:12px; color:var(--muted); margin-top:4px; }
.tool { display:grid; width:42px; height:42px; place-items:center; color:#bf651c; background:#fff1dd; border-radius:13px; flex:none; }
.facts { border-radius:12px; border:1px solid var(--line); padding:16px; display:grid; grid-template-columns:minmax(0,1fr); gap:11px; }
.facts>div:not(.repair-file) { display:grid; gap:16px; grid-template-columns:6em 1fr; text-align:right; white-space:pre-wrap; line-height:1.6; font-size:13px; }
.facts span { color:var(--muted); text-align:left; }
.facts svg { vertical-align:middle; }
.facts strong { color:var(--teal); font-size:16px; }
.followup { display:grid; gap:6px; padding:12px 16px; border-radius:10px; background:#f4f8f7; color:var(--muted); font-size:13px; line-height:1.6; }
.followup div { display:flex; align-items:center; justify-content:space-between; color:var(--teal); }
.attention { color:#a24321; }
.hint,.claim-link { color:var(--teal); background:#eaf7f2; padding:12px 16px; border-radius:10px; font-size:13px; }
.claim-link { justify-content:space-between; text-align:left; font-weight:600; }
.editor { min-width:0; gap:15px; border:0; }
textarea { font-weight:400; resize:vertical; padding:10px 12px; border:1px solid #d6e1e5; width:100%; border-radius:8px; line-height:1.5; }
textarea:focus { outline:2px solid #85c4bb; }
.picker { position:relative; justify-content:center; border:1px dashed #7ab8aa; border-radius:12px; color:var(--teal); background:#f2faf7;
  font-weight:600; padding:22px 0; margin-bottom:7px; cursor:pointer; }
.picker:focus-within { outline:2px solid #85c4bb; }
.picker input { position:absolute; inset:0; opacity:0; cursor:pointer; }
.selected-photo { justify-content:space-between; padding:8px 12px; background:#f6f8f9; margin-top:5px; border-radius:8px; font-size:13px; }
</style>
