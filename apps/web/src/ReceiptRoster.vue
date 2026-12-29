<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ElButton, ElMessage, ElMessageBox } from 'element-plus'
import { Bell, Download, Search } from '@lucide/vue'
import { downloadReceipts, errorText, request } from './api'
import { localTime } from './office'
import { canRemind, filters, matches, type ReceiptFilter, type SentDetail } from './announcements'

const props = defineProps<{ detail: SentDetail; loading: boolean }>()
const emit = defineEmits<{ updated: [detail: SentDetail] }>()
const busy = defineModel<boolean>('busy', { required: true })
const filter = ref<ReceiptFilter>('all'), query = ref(''), error = ref('')
const checked = ref<number[]>([])
const disabled = computed(() => busy.value || props.loading)
const stats = computed(() => {
  const { total, readCount, ackCount } = props.detail
  return { all: total, read: readCount, unread: total - readCount, acknowledged: ackCount, pending: total - ackCount }
})
const rows = computed(() => {
  const term = query.value.trim().toLowerCase()
  return props.detail.recipients.filter(r => matches(r, filter.value) && (r.name + ' ' + r.unitName).toLowerCase().includes(term))
})
const eligible = computed(() => props.detail.recipients.filter(canRemind))
const selected = computed(() => {
  const ids = new Set(checked.value)
  return checked.value.length ? eligible.value.filter(r => ids.has(r.id)) : eligible.value
})
let active = true
let retry: { requestId: string; userIds: number[] } | undefined
watch(() => props.detail, () => { checked.value = []; error.value = '' })
onBeforeUnmount(() => { active = false })

async function remind() {
  const targets = selected.value
  if (disabled.value || !targets.length) return
  busy.value = true
  error.value = ''
  try {
    const sample = targets.slice(0, 3).map(r => r.name + '（' + r.unitName + '）').join('、')
    const scope = checked.value.length ? '已选的 ' : '全部可催办的 '
    const ok = await ElMessageBox.confirm('将向' + scope + targets.length + ' 人发送站内提醒，包括' + sample +
      (targets.length > 3 ? '等。' : '。') + '已回执和当前不可送达的人员将自动跳过。', '催办未回执人员', {
      confirmButtonText: '确认催办', cancelButtonText: '取消',
    }).catch(() => false)
    if (!active || !ok) return
    const userIds = targets.map(r => r.id)
    if (!retry || retry.userIds.join() !== userIds.join()) retry = { requestId: crypto.randomUUID(), userIds }
    const result = await request<{ sent: number; detail: SentDetail }>('announcements/' + props.detail.id + '/remind', retry)
    if (!active) return
    retry = undefined
    emit('updated', result.detail)
    ElMessage.success(result.sent ? '已催办 ' + result.sent + ' 人' : '无需催办，回执状态已刷新')
  } catch (e) { error.value = errorText(e) }
  finally { busy.value = false }
}
async function download(scope: 'all' | 'pending') {
  if (disabled.value) return
  busy.value = true
  error.value = ''
  try { await downloadReceipts(props.detail.id, props.detail.no, scope) }
  catch (e) { error.value = errorText(e) }
  finally { busy.value = false }
}
</script>

<template>
  <section>
    <div class="row-actions heading">
      <h3>回执明细</h3>
      <button id="announcement-export" class="text-link" :disabled="disabled" @click="download('all')"><Download :size="15"/>全部 Excel</button>
      <button id="announcement-export-pending" class="text-link" :disabled="disabled" @click="download('pending')"><Download :size="15"/>待回执 Excel</button>
    </div>
    <div id="announcement-stats">
      <button v-for="(n, key) in stats" :key="key" :data-receipt-filter="key" :aria-pressed="filter === key"
        @click="filter = key">
        {{ filters[key] }}<strong>{{ n }}</strong>
      </button>
    </div>
    <div class="filters">
      <label class="search-box"><Search :size="16" /><input type="search" id="receipt-search" v-model="query" maxlength="100" placeholder="搜索姓名或部门" /></label>
      <button v-if="checked.length" class="text-link" :disabled="disabled" @click="checked = []">清空选择</button>
      <ElButton id="announcement-remind" type="primary" :disabled="disabled || !selected.length" @click="remind">
        <Bell :size="15" />催办{{ checked.length ? '选中' : '全部' }} {{ selected.length }} 人
      </ElButton>
    </div>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p class="note">显示 {{ rows.length }} 人 · {{ detail.remindCount ? '已催办 ' + detail.remindCount + ' 批' : '暂未催办' }}
      <template v-if="detail.lastRemindAt"> · 最近 {{ localTime(detail.lastRemindAt) }}</template>
    </p>
    <p class="note" v-if="stats.pending">勾选人员可单独催办。催办全部和导出名单不受筛选条件影响。</p>
    <div class="roster">
      <label v-for="r in rows" :key="r.id" :data-recipient-id="r.id">
        <input v-model="checked" type="checkbox" :value="r.id" :disabled="disabled || !canRemind(r)" :data-remind-user="r.id" />
        <span><strong>{{ r.name }}</strong><small>{{ r.unitName }}</small></span>
        <span>{{ r.readAt ? '已读' : '未读' }}<small v-if="r.readAt">{{ localTime(r.readAt) }}</small></span>
        <span :class="r.ackAt ? 'done' : 'waiting'">{{ r.ackAt ? '已回执' : '待回执' }}<small v-if="r.ackAt">{{ localTime(r.ackAt) }}</small></span>
        <span>{{ r.remindCount ? '已催 ' + r.remindCount + ' 次' : '未催办' }}
          <small v-if="r.lastRemindAt">{{ localTime(r.lastRemindAt) }}</small>
          <small v-if="!r.available" class="waiting">当前不可送达</small>
        </span>
      </label>
      <p v-if="!rows.length" class="result-placeholder">没有匹配的收件人</p>
    </div>
  </section>
</template>

<style scoped>
section { border-top:1px solid var(--line); padding-top:19px; }
.heading { flex-wrap:wrap; gap:14px; }
.heading h3 { margin-right:auto; }
.text-link:disabled { opacity:.55; }
#announcement-stats { display:grid; grid-template-columns:repeat(5,minmax(0,1fr)); gap:8px; margin-top:15px; }
#announcement-stats button { background:#f4f7f7; color:#506962; font-size:13px; padding:10px 0; border-radius:10px; }
#announcement-stats button[aria-pressed=true] { background:#e6f7f1; color:var(--teal); box-shadow:inset 0 0 0 1px #75baaa; }
#announcement-stats strong { display:block; font-size:21px; margin-top:4px; }
.filters { padding:17px 0 10px; }
.note,small { font-size:12px; color:var(--muted); }
.roster { max-height:420px; overflow:auto; margin-top:12px; }
.roster label { display:grid; align-items:center; grid-template-columns:auto minmax(95px,1fr) repeat(3,minmax(115px,auto));
  padding:13px 6px; gap:12px; font-size:13px; border-top:1px solid var(--line); }
.roster label:has(:checked) { background:#f0faf6; }
.roster label:has(input:enabled) { cursor:pointer; }
.roster input { width:16px; height:16px; margin:0; accent-color:var(--teal); }
small { display:block; margin-top:4px; }
.done { color:var(--teal); }
.waiting { color:#a05217; }
@media(max-width:575px) {
  .roster label { grid-template-columns:auto 1fr 1fr; align-items:start; gap:8px; }
  .roster input { grid-row:span 2; }
  #announcement-stats { gap:4px; }
  #announcement-stats button { font-size:12px; }
}
</style>
