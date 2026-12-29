<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { ElButton, ElMessage, ElMessageBox } from 'element-plus'
import { Search } from '@lucide/vue'
import { ApiError, errorText, request } from './api'
import { createReadGuard } from './scoped-read'

type Task = {
  revisionId: number; claimNo: string; revision: number; stage: number; state: string
  signer: string; ownerId: number; owner: string; available: boolean; needsReview: boolean
  version: string; excludedIds: number[]
}
type Person = { id: number; name: string; username: string; unitName: string }
type Board = { tasks: Task[]; candidates: Person[] }
const emit = defineEmits<{ changed: [] }>()
const path = 'admin/approval-center/finance-handover'
const reads = createReadGuard()
const board = shallowRef<Board>()
const busy = ref(false)
const error = ref('')
const stale = ref(false)
const query = ref('')
const lost = ref(false)
const version = ref('')
const toId = ref(0)
const reason = ref('')
const tasks = computed(() => board.value?.tasks ?? [])
const absent = computed(() => tasks.value.filter(t => !t.available).length)
const rows = computed(() => tasks.value.filter(t => (!lost.value || !t.available) &&
  [t.claimNo, t.owner, t.signer].some(s => s.toLowerCase().includes(query.value.trim().toLowerCase()))))
const selected = computed(() => rows.value.find(t => t.version === version.value))
const candidates = computed(() => board.value?.candidates.filter(u => selected.value && !selected.value.excludedIds.includes(u.id)) ?? [])
const receiver = computed(() => candidates.value.find(u => u.id === toId.value))
const dirty = computed(() => !!(version.value || reason.value.trim()))
function reset() { version.value = ''; toId.value = 0; reason.value = '' }
watch(version, () => { toId.value = 0; reason.value = '' })
watch(rows, () => { if (!selected.value) reset() })
async function refresh() {
  if (busy.value) return
  const read = reads.begin()
  busy.value = true
  try {
    const data = await request<Board>(path, undefined, undefined, read.signal)
    if (!reads.accepts(read)) return
    board.value = data
    stale.value = false
    error.value = version.value && !selected.value ? '该任务已变化，请重新选择。' : ''
    if (!receiver.value) toId.value = 0
  } catch (e) {
    if (reads.accepts(read)) { stale.value = true; error.value = errorText(e) + ' 请刷新。' }
  } finally { if (reads.accepts(read)) busy.value = false }
}
async function save() {
  const row = selected.value, to = receiver.value, note = reason.value.trim()
  if (!row || !to || !note || busy.value || stale.value) return
  busy.value = true
  try {
    const ok = await ElMessageBox.confirm(row.claimNo + ' 第 ' + row.revision + ' 版的财务跟进工作将从'
      + row.owner + '交给' + to.name + '（' + to.username + '）。原审批签字与预算流水保持不变。', '确认财务风险交接',
    { confirmButtonText: '确认交接', cancelButtonText: '再核对' }).catch(() => false)
    if (!ok || reads.released()) return
    const data = await request<Board>(path, { revisionId: row.revisionId, version: row.version, toId: to.id, reason: note })
    if (reads.released()) return
    reset()
    board.value = data
    error.value = ''
    ElMessage.success(row.needsReview ? '已移交财务跟进，接手人可查看新待办。' : '已移交跟进责任，识别结果更新后将提醒接手人。')
    emit('changed')
  } catch (e) {
    stale.value = !(e instanceof ApiError) || e.status !== 400
    error.value = errorText(e) + (stale.value ? ' 请刷新后核对当前负责人。' : '')
  } finally { busy.value = false }
}
defineExpose({ busy, dirty, refresh })
onMounted(refresh)
onBeforeUnmount(() => reads.cancel())
</script>

<template>
  <section class="handover">
    <div class="filters">
      <label class="search-box"><Search :size="16" /><input v-model="query" type="search" placeholder="单号、姓名或工号" aria-label="查询财务风险交接" /></label>
      <label class="row-actions"><input v-model="lost" type="checkbox" />仅看已离岗或失去权限（{{ absent }}）</label>
      <span class="timestamp">全校 {{ tasks.length }} 笔 · {{ tasks.filter(t => t.needsReview).length }} 笔待跟进</span>
    </div>
    <p class="hint">二审通过后可移交本版的延迟识别跟进工作。接手人负责核对新增风险，原审批签字、经费和归档记录保持不变。尚未通过二审的单据请在「在途交接」调整。</p>
    <p v-if="error" class="hint error" role="alert">{{ error }}</p>
    <div v-if="rows.length" class="grid-scroll">
      <table class="office-table">
        <thead><tr><th>选择</th><th>报账单号</th><th>进度</th><th>二审签字人</th><th>跟进负责人</th><th>识别状态</th></tr></thead>
        <tbody>
          <tr v-for="row in rows" :key="row.version" :class="{ selected: selected === row }">
            <td><input v-model="version" type="radio" name="finance-task" :value="row.version" :data-revision="row.revisionId"
              :disabled="busy || stale" :aria-label="row.claimNo + ' 第 ' + row.revision + ' 版'" /></td>
            <td><strong>{{ row.claimNo }}</strong><small>第 {{ row.revision }} 版</small></td>
            <td>{{ row.state === 'archived' ? '已归档' : row.state === 'rejected' ? '已退回' : '第 ' + row.stage + ' 级审批' }}</td>
            <td>{{ row.signer }}</td>
            <td>{{ row.owner }}<small v-if="!row.available" class="error">已停用或无财务权限</small></td>
            <td><span class="tag" :class="{ neutral: !row.needsReview }">{{ row.needsReview ? '待跟进' : '识别中' }}</span></td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-else-if="!error" class="result-placeholder">{{ !board ? '正在核对财务授权…' : tasks.length ? '当前筛选条件下没有任务。' : '全校暂无识别中或待跟进的二审单据。' }}</p>
    <div v-if="selected" class="form-body editor">
      <label>接手财务人员
        <select id="finance-transfer-to" v-model="toId" :disabled="busy || stale || !candidates.length">
          <option :value="0">请选择接手人</option>
          <option v-for="u in candidates" :key="u.id" :value="u.id">{{ u.name }}（{{ u.username }}） · {{ u.unitName }}</option>
        </select>
      </label>
      <label>交接原因<input id="finance-transfer-reason" v-model="reason" maxlength="200" placeholder="例如原负责人离岗，最多 200 字" :disabled="busy || stale" /></label>
      <ElButton id="finance-transfer-save" type="primary" :disabled="busy || stale || !receiver || !reason.trim()" @click="save">确认交接</ElButton>
      <p v-if="!candidates.length" class="error">排除申请人、当前负责人和其他审批人后暂无可选财务人员，请先核对岗位授权。</p>
    </div>
  </section>
</template>

<style scoped>
.hint { font-size: 13px; margin: 0; padding: 0 24px 14px; line-height: 1.65; }
.grid-scroll { max-height: 430px; }
th { position: sticky; top: 0; }
.office-table .selected { background: #edf9f7; }
input[type=radio], input[type=checkbox] { width: 16px; height: 16px; accent-color: var(--teal); margin: 0; padding: 0; }
.editor { display: grid; grid-template-columns: minmax(0,1fr) minmax(0,1.5fr) auto; align-items: end; border-top: 1px solid var(--line); }
.editor p { grid-column: 1 / -1; }
.editor .el-button { height: 42px; }
@media (max-width: 767px) {
  .hint { padding: 0 14px 14px; }
  .editor { grid-template-columns: 1fr; }
}
</style>
