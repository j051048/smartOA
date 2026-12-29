<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { ElButton, ElMessage, ElMessageBox } from 'element-plus'
import { Cloud, FilePenLine, FolderOpen, Plus, RefreshCw, Trash2 } from '@lucide/vue'
import { request, errorText } from './api'
import { createReadGuard } from './scoped-read'
import { categories, formatAmount } from './reimbursement'
import { localTime, type Claim, type User } from './office'
import type { StartDraft, CloudDraft } from './claim-drafts'
import DraftEditor from './DraftEditor.vue'

const props = defineProps<{ initial?: StartDraft; user: User }>()
const emit = defineEmits<{ submitted: [claim: Claim] }>()
const guard = createReadGuard()
const items = ref<CloudDraft[]>([])
const target = ref<StartDraft | { id: number; scan?: boolean }>()
const editor = ref<InstanceType<typeof DraftEditor>>()
const loading = ref(false)
const removing = ref(false)
const error = ref('')
async function read() {
  const ticket = guard.begin()
  loading.value = true
  error.value = ''
  try {
    const rows = await request<CloudDraft[]>('claim-drafts', undefined, undefined, ticket.signal)
    if (guard.accepts(ticket)) items.value = rows
  } catch (e) {
    if (guard.accepts(ticket)) error.value = errorText(e)
  } finally { if (guard.accepts(ticket)) loading.value = false }
}
function sync() { if (!target.value && !loading.value && !removing.value) void read() }
function create(start: StartDraft = { category: 'procurement', amountCents: 0 }) {
  if (!target.value && !removing.value) target.value = start
}
function close() { target.value = undefined; void read() }
async function discard(row: CloudDraft) {
  if (removing.value) return
  removing.value = true
  try {
    const confirmed = await ElMessageBox.confirm('此操作将从本人所有设备的草稿箱中移除「' + (row.title || '未命名报账') + '」。已提交的原单和附件不会改变。',
      '删除云草稿', { type: 'warning', confirmButtonText: '删除', cancelButtonText: '保留' }).catch(() => false)
    if (!confirmed || guard.released()) return
    await request('claim-drafts/' + row.id + '/discard', { version: row.version })
    ElMessage.success('已删除云草稿')
  } catch (e) { ElMessage.error(errorText(e)) }
  finally { removing.value = false; if (!guard.released()) void read() }
}
async function canLeave() { return !removing.value && (await editor.value?.canLeave() ?? true) }
defineExpose({ create, canLeave, sync })
onMounted(() => { void read(); if (props.initial) create(props.initial) })
onBeforeUnmount(() => guard.cancel())
</script>

<template>
  <section class="panel cloud-list">
    <div class="panel-title">
      <h2><Cloud />云草稿 <small>{{ items.length }} 条</small></h2>
      <div class="row-actions">
        <button id="draft-refresh" class="text-link" :disabled="loading || removing" @click="read">
          <RefreshCw :size="15" :class="{ spin: loading }" />刷新</button>
        <ElButton id="draft-new" type="primary" :disabled="removing" @click="create()"><Plus :size="16" />新建报账</ElButton>
      </div>
    </div>
    <p v-if="error" role="alert" class="result-placeholder error">{{ error }}</p>
    <p v-else-if="loading && !items.length" class="result-placeholder">正在读取云草稿…</p>
    <div v-else-if="!items.length" class="empty">
      <FolderOpen :size="42" :stroke-width="1.4" />
      <h3>暂无云草稿</h3>
      <p>新建报账，可先保存材料，稍后补充明细。</p>
    </div>
    <div v-for="item in items" :key="item.id" class="entry">
      <button class="body" :data-draft-open="item.id" :disabled="removing" @click="target = { id: item.id }">
        <span class="symbol"><FilePenLine :size="21" /></span>
        <span class="info">
          <strong>{{ item.title || '未命名报账' }}</strong>
          <span>{{ categories[item.category] }} · {{ item.attachments.length }} 份材料 · V{{ item.version }} · {{ localTime(item.updatedAt) }}</span>
        </span>
        <span v-if="item.previousId" class="tag amber">退回补件</span>
        <span v-else-if="item.repairId" class="tag">来源工单</span>
        <strong class="money">{{ item.amountCents ? '¥ ' + formatAmount(item.amountCents) : '待填金额' }}</strong>
        <span class="edit">继续填写</span>
      </button>
      <button class="icon-link" :data-draft-delete="item.id" :aria-label="'删除云草稿' + item.title" title="删除云草稿" :disabled="removing" @click="discard(item)"><Trash2 /></button>
    </div>
  </section>
  <DraftEditor v-if="target" :key="'id' in target ? target.id : 'new'" ref="editor" :target="target" :user="user"
    :drafts="items" :draft-error="error" @choose="target = { id: $event, scan: true }"
    @closed="close" @submitted="emit('submitted', $event)" />
</template>

<style scoped>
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
