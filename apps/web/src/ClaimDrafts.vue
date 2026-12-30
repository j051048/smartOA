<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { ElButton, ElMessage, ElMessageBox } from 'element-plus'
import { ArrowRight, FilePenLine, FolderOpen, ScanLine, RefreshCw, Trash2 } from '@lucide/vue'
import { request, errorText, sessionGeneration } from './api'
import { createReadGuard } from './scoped-read'
import { categories, formatAmount } from './reimbursement'
import { localTime, type Claim, type User } from './office'
import type { StartDraft, CloudDraft } from './claim-drafts'
import DraftEditor from './DraftEditor.vue'

const props = defineProps<{ initial?: StartDraft; user: User }>()
const emit = defineEmits<{ submitted: [claim: Claim] }>()
const guard = createReadGuard()
const userId = props.user.id
const session = sessionGeneration()
const active = () => !guard.released() && props.user.id === userId && sessionGeneration() === session
const items = ref<CloudDraft[]>([])
const target = ref<StartDraft>()
const editor = ref<InstanceType<typeof DraftEditor>>()
const loading = ref(false)
const removing = ref(false)
const error = ref('')
async function read() {
  if (!active()) return
  const ticket = guard.begin()
  loading.value = true
  error.value = ''
  try {
    const rows = await request<CloudDraft[]>('claim-drafts', undefined, undefined, ticket.signal)
    if (active() && guard.accepts(ticket)) items.value = rows
  } catch (e) {
    if (guard.accepts(ticket)) error.value = errorText(e)
  } finally { if (guard.accepts(ticket)) loading.value = false }
}
function sync() { if (!target.value && !loading.value && !removing.value) void read() }
function create(start: StartDraft = { category: 'procurement', amountCents: 0, scan: true }) {
  if (active() && !target.value && !removing.value) target.value = start
}
function close() { target.value = undefined; void read() }
async function discard(row: CloudDraft) {
  if (removing.value || !active()) return
  removing.value = true
  try {
    const confirmed = await ElMessageBox.confirm('这会从本人所有设备移除「' + (row.title || '未命名报账') + '」。已提交的原单和附件不会改变。',
      '删除草稿', { type: 'warning', confirmButtonText: '删除', cancelButtonText: '保留' }).catch(() => false)
    if (!confirmed || !active()) return
    await request('claim-drafts/' + row.id + '/discard', { version: row.version })
    if (active()) ElMessage.success('已删除草稿')
  } catch (e) { if (active()) ElMessage.error(errorText(e)) }
  finally { removing.value = false; if (active()) void read() }
}
async function canLeave() { return !removing.value && (await editor.value?.canLeave() ?? true) }
defineExpose({ create, canLeave, sync })
onMounted(() => {
  // A direct resume loads only the targeted revision. The list refreshes on close.
  if (!props.initial || 'category' in props.initial) void read()
  if (props.initial) create(props.initial)
})
onBeforeUnmount(() => guard.cancel())
</script>

<template>
  <button class="start-claim" id="draft-new" :disabled="removing" @click="create()">
    <span class="mark"><ScanLine :size="30" /></span>
    <span><strong>选票智能填单</strong><small>上传发票、签收单或合同，自动保存，手机和电脑都能接着填。</small></span>
    <ArrowRight :size="22" />
  </button>
  <section class="panel cloud-list">
    <div class="panel-title">
      <h2><FolderOpen />继续填写 <small>{{ items.length }} 条草稿</small></h2>
      <div class="row-actions">
        <button id="draft-refresh" class="text-link" :disabled="loading || removing" @click="read">
          <RefreshCw :size="15" :class="{ spin: loading }" />刷新</button>
      </div>
    </div>
    <p v-if="error" role="alert" class="result-placeholder error">{{ error }}</p>
    <p v-else-if="loading && !items.length" class="result-placeholder">正在读取草稿…</p>
    <div v-else-if="!items.length" class="empty">
      <FolderOpen :size="42" :stroke-width="1.4" />
      <h3>还没有待提交的报账</h3>
      <p>在手机或电脑上填写后，草稿会出现在这里。</p>
    </div>
    <div v-for="item in items" :key="item.id" class="entry">
      <button class="body" :data-draft-open="item.id" :disabled="removing" @click="target = { id: item.id }">
        <span class="symbol"><FilePenLine :size="21" /></span>
        <span class="info">
          <strong>{{ item.title || '未命名报账' }}</strong>
          <span>{{ categories[item.category] }} · {{ item.attachments.length }} 份材料 · {{ localTime(item.updatedAt) }}</span>
        </span>
        <span v-if="item.previousId" class="tag amber">退回补件</span>
        <span v-else-if="item.repairId" class="tag">来源工单</span>
        <strong class="money">{{ item.amountCents ? '¥ ' + formatAmount(item.amountCents) : '待填金额' }}</strong>
        <span class="edit">继续填写</span>
      </button>
      <button class="icon-link" :data-draft-delete="item.id" :aria-label="'删除草稿' + item.title" title="删除草稿" :disabled="removing" @click="discard(item)"><Trash2 /></button>
    </div>
  </section>
  <ElButton id="draft-manual" :disabled="removing" @click="create({ category:'procurement', amountCents:0, scan:false })">
    <FilePenLine :size="16" />直接手填
  </ElButton>
  <DraftEditor v-if="target" :key="'id' in target ? target.id : 'new'" ref="editor" :target="target" :user="user"
    :drafts="items" :draft-error="error" @choose="target = { id: $event, scan: true }"
    @closed="close" @submitted="emit('submitted', $event)" />
</template>

<style scoped>
.start-claim { display:flex; width:100%; align-items:center; gap:18px; padding:23px; margin:0 0 18px; border-radius:16px; text-align:left; background:linear-gradient(105deg,#096f66,#148274); color:white; }
.start-claim:hover { background:#076b63; }
.mark { display:flex; border-radius:15px; padding:13px; background:#ffffff27; }
.start-claim strong { font-size:20px; }
.start-claim small { display:block; color:#e2fbf4; font-size:14px; margin-top:6px; line-height:1.5; }
.start-claim > svg { flex:none; margin-left:auto; }
#draft-manual { min-height:44px; }
.cloud-list { margin-bottom: 18px; }
.panel-title,.entry,.body { display:flex; align-items:center; gap:16px; }
.panel-title { flex-wrap:wrap; padding-block:12px; }
.entry { padding:0 22px; border-bottom:1px solid var(--line); }
.entry:last-child { border:0; }
.entry:hover { background:#f6fbf9; }
.body { flex:1; min-width:0; text-align:left; padding:18px 0; }
.symbol { padding:10px; border-radius:12px; background:#e5f5ee; color:var(--teal); display:flex; }
.info { min-width:0; flex:1; display:grid; gap:7px; }
.info strong { font-size:15px; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.info span { color:var(--muted); font-size:13px; }
.money { text-align:right; min-width:120px; font-variant-numeric:tabular-nums; }
.edit { color:var(--teal); font-weight:600; }
@media(max-width:720px){
  .entry { padding:0 14px; gap:6px; }
  .body { flex-wrap:wrap; gap:10px; }
  .symbol { display:none; }
  .info { flex:1 1 100%; }
  .money { min-width:0; margin-right:auto; }
  .panel-title { gap:10px; }
}
</style>
