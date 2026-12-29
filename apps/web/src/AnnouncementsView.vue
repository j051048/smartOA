<script setup lang="ts">
import { computed, ref, onMounted, watch } from 'vue'
import { ElButton } from 'element-plus'
import { ArrowLeft, ArrowRight, ChevronRight, Clock3, Mail, Megaphone, Plus, RefreshCw, Search } from '@lucide/vue'
import { useCaseList } from './use-case-list'
import { localTime } from './office'
import { matches, pending, type ReceiptFilter, type InboxRow, type SentRow } from './announcements'
import AnnouncementDrawer from './AnnouncementDrawer.vue'

const props = defineProps<{ admin: boolean; focusId?: number }>()
const emit = defineEmits<{ opened: []; changed: [] }>()
const editor = ref<InstanceType<typeof AnnouncementDrawer>>()
const receipt = ref<ReceiptFilter>('all')
const { loading, failure, filter, keyword, page, scope, visible, pages, rows, read } =
  useCaseList<SentRow | InboxRow>(props.admin ? 'announcements/sent' : 'announcements/inbox', () => false, (row, text) =>
    ('total' in row || matches(row, receipt.value)) &&
    [row.no, row.title, row.unitName, row.publisher, row.due].join(' ').toLowerCase().includes(text.trim().toLowerCase()), pending)
const tabs = computed(() => [
  { key: 'all', label: props.admin ? '我发布的' : '收件箱', count: scope.value.length, icon: Megaphone },
  { key: 'todo', label: props.admin ? '未收齐' : '待回执', count: scope.value.filter(pending).length, icon: Mail },
  { key: 'overdue', label: '已逾期', count: scope.value.filter(a => a.overdue).length, icon: Clock3 },
] as const)
watch(receipt, () => { page.value = 1 })
function refresh() { void read(); emit('changed') }
function focus(id?: number) {
  if (id && editor.value) { void editor.value.show(id); emit('opened') }
}
watch(() => props.focusId, focus)
onMounted(() => focus(props.focusId))
defineExpose({
  canLeave: () => editor.value?.canLeave() ?? true,
  sync: () => { if (!loading.value) void read(true) },
})
</script>

<template>
  <section class="panel data-panel">
    <div class="panel-title">
      <div class="case-tabs">
        <button v-for="t in tabs" :key="t.key" :data-announcement-filter="t.key" :aria-pressed="filter === t.key"
          @click="filter = t.key; receipt = 'all'">
          <component :is="t.icon" :size="16" />{{ t.label }}<span>{{ t.count }}</span>
        </button>
      </div>
      <ElButton v-if="admin" id="announcement-create" type="primary" @click="editor?.show()"><Plus :size="17" />发起通知</ElButton>
    </div>
    <div class="filters">
      <label class="search-box"><Search :size="16"/><input id="announcement-search" v-model="keyword" type="search"
        maxlength="100" placeholder="搜索标题、编号、部门或截止日" /></label>
      <select v-if="!admin" id="announcement-status" v-model="receipt" aria-label="阅读与回执状态">
        <option value="all">全部状态</option><option value="unread">未读</option><option value="read">已读</option>
        <option v-if="filter === 'all'" value="acknowledged">已回执</option>
      </select>
      <button class="text-link" id="announcement-list-refresh" :disabled="loading" @click="refresh">
        <RefreshCw :size="15" :class="{spin: loading}"/>刷新
      </button>
    </div>
    <p v-if="failure" class="error result-placeholder" role="alert">{{ failure }}</p>
    <p v-else-if="loading" class="result-placeholder">正在读取通知…</p>
    <div v-else-if="!rows.length" class="empty">
      <span class="tool"><Megaphone :size="26"/></span>
      <h3>{{ scope.length ? '没有匹配的通知' : admin ? '还未发布通知' : '暂无行政通知' }}</h3>
      <p v-if="scope.length">可切换到全部通知或调整筛选条件。</p>
      <p v-else-if="admin">点击「发起通知」，选择部门或人员，预览收件名单后发布。</p>
      <p v-else>收到行政通知后，可在这里查看正文并确认收到。</p>
    </div>
    <div v-else>
      <button v-for="row in rows" :key="row.id" class="case-row" :data-announcement-id="row.id" @click="editor?.show(row.id)">
        <span class="tool"><Megaphone :size="19"/></span>
        <span class="summary">
          <strong>{{ row.title }}</strong>
          <small>{{ row.no }} · {{ localTime(row.createdAt) }}</small>
        </span>
        <span v-if="'total' in row" class="names">已读 {{ row.readCount }} / {{ row.total }} · 已回执 {{ row.ackCount }} / {{ row.total }}
          <progress :value="row.ackCount" :max="row.total" aria-label="回执进度" />
        </span>
        <span v-else class="names">{{ row.unitName }} · {{ row.publisher }}
          <small :class="{ late: row.unread }">{{ row.readAt ? '已读' : '未读' }}{{ row.unread && row.remindCount ? ' · 催办提醒' : '' }}</small>
        </span>
        <span class="state">
          <span class="tag" :class="{ in_review: pending(row), rejected:row.overdue }">
            {{ row.overdue ? '已逾期' : pending(row) ? admin ? '未收齐' : '待回执' : admin ? '已收齐' : '已回执' }}
          </span>
          <small>{{ row.due }} 截止</small>
        </span>
        <ChevronRight class="next" :size="17"/>
      </button>
      <div class="table-footer">
        <span>共 {{ visible.length }} 条</span>
        <div class="row-actions">
          <button class="icon-link" :disabled="page === 1" aria-label="上一页" @click="page--"><ArrowLeft /></button>
          {{ page }} / {{ pages }}
          <button class="icon-link" :disabled="page === pages" aria-label="下一页" @click="page++"><ArrowRight /></button>
        </div>
      </div>
    </div>
  </section>
  <AnnouncementDrawer ref="editor" :admin="admin" @changed="refresh" />
</template>

<style scoped src="./case-list.css"></style>
<style scoped>
.tool { color:#6c51ac; background:#f1eaff; }
progress { display:block; width: min(170px,100%); margin-top:6px; height:7px; accent-color:var(--teal); }
.tag.rejected { color:#af472d; background:#fff1ed; }
@media(min-width:811px) { .case-row { grid-template-columns:auto minmax(0,1.5fr) minmax(0,1fr) auto auto; } }
@media(max-width:810px) { .names { grid-column:1 / -1; } }
</style>
