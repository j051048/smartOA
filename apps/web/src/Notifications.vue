<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ElDrawer } from 'element-plus'
import { Bell, CheckCheck, ChevronRight, Megaphone, RefreshCw } from '@lucide/vue'
import type { InboxRow } from './announcements'
import { ApiError, errorText, request } from './api'
import { localTime, notificationScope, type Claim, type Scope, type User } from './office'
import { createReadGuard } from './scoped-read'

interface Notice {
  id: number
  claimId: number
  claimNo: string
  title: string
  body: string
  kind: 'pending' | 'progress' | 'rejected' | 'archived'
  createdAt: string
  read: boolean
}
const props = defineProps<{ user: User; pending?: InboxRow[] }>()
const emit = defineEmits<{ open: [scope: Scope, claim: Claim]; inbox: [id?: number]; refresh: []; messages: [] }>()
const kinds = { pending: '审批提醒', progress: '进度', rejected: '已退回', archived: '归档' }
const guard = createReadGuard()
const visible = ref(false)
const loading = ref(false)
const busy = ref(false)
const unread = ref<number>()
const alerts = computed(() => (props.pending ?? []).filter(x => x.unread))
const total = computed(() => unread.value == null ? undefined : unread.value + alerts.value.length)
const items = ref<Notice[]>([])
const error = ref('')
let interval: number

async function count() {
  if (visible.value || document.hidden) return
  const ticket = guard.begin()
  try {
    const data = await request<{ unread: number }>('notifications/unread', undefined, undefined, ticket.signal)
    if (guard.accepts(ticket)) unread.value = data.unread
  } catch {
    if (guard.accepts(ticket)) unread.value = undefined
  }
}

async function refresh(message = '') {
  emit('refresh')
  const ticket = guard.begin()
  visible.value = true
  loading.value = true
  items.value = []
  error.value = message
  try {
    const data = await request<{ unread: number; items: Notice[] }>('notifications', undefined, undefined, ticket.signal)
    if (!guard.accepts(ticket)) return
    unread.value = data.unread
    items.value = data.items
  } catch (err) {
    if (guard.accepts(ticket)) {
      unread.value = undefined
      error.value = errorText(err)
    }
  } finally { if (guard.accepts(ticket)) loading.value = false }
}

async function markRead(item?: Notice) {
  if (busy.value || loading.value) return
  const ticket = guard.begin()
  busy.value = true
  error.value = ''
  try {
    if (item) {
      const claim = await request<Claim>('notifications/' + item.id + '/open', {})
      if (!guard.accepts(ticket)) return
      const scope = notificationScope(props.user, claim)
      if (!scope || claim.id !== item.claimId) throw new ApiError('无法打开对应单据，请刷新后重试。')
      visible.value = false
      emit('open', scope, claim)
    } else {
      await request('notifications/read-all', {})
      if (guard.accepts(ticket)) void refresh()
    }
  } catch (err) {
    if (!guard.accepts(ticket)) return
    const expired = err instanceof ApiError && [403, 404, 409, 410].includes(err.status)
    void refresh(expired ? '该通知已失效或单据权限已变更，已刷新列表。' : errorText(err))
  } finally { busy.value = false }
}

function close() {
  guard.cancel()
  items.value = []
  void count()
}
function inbox(id?: number) {
  visible.value = false
  emit('inbox', id)
}
onMounted(() => {
  void count()
  interval = window.setInterval(count, 30_000)
  document.addEventListener('visibilitychange', count)
})
onBeforeUnmount(() => {
  window.clearInterval(interval)
  document.removeEventListener('visibilitychange', count)
  guard.cancel()
})
defineExpose({ count, refresh })
</script>

<template>
  <button id="notifications" class="text-link" title="站内通知" :aria-label="'站内通知，' + (total == null ? '未读数待更新' : total + ' 条未读')" @click="refresh()">
    <Bell :size="18" /><span>通知</span>
    <b id="notification-unread" :class="{ active: total }" aria-live="polite">{{ total ?? '–' }}</b>
  </button>
  <ElDrawer v-model="visible" title="站内通知" size="min(470px, 100%)" :close-on-click-modal="!busy"
    :close-on-press-escape="!busy" :show-close="!busy" @close="close">
    <button id="notification-business" class="text-link" :disabled="busy" @click="visible = false; emit('messages')">
      查看全部业务消息与微信推送状态<ChevronRight :size="15" />
    </button>
    <button id="announcement-inbox" class="row-actions" :disabled="busy" @click="inbox()">
      <Megaphone :size="18" /><strong>行政通知</strong>
      <span v-if="pending">未读 {{ alerts.length }} · 待回执 {{ pending.length }}</span><span v-else>查看收件箱</span>
      <ChevronRight :size="16" />
    </button>
    <button v-for="item in alerts.slice(0, 3)" :key="item.id" class="notice unread" :data-inbox-id="item.id"
      :disabled="busy" @click="inbox(item.id)">
      <strong>{{ item.title }}</strong>
      <span class="row-actions">{{ item.remindCount ? '催办提醒' : '待回执' }} · {{ item.due }} 截止<ChevronRight :size="15" /></span>
    </button>
    <div class="notice-tools row-actions">
      <strong>报账通知 · 未读 {{ unread ?? '–' }}</strong>
      <button id="notification-refresh" class="text-link" :disabled="busy || loading" @click="refresh()">
        <RefreshCw :size="15" :class="{ spin: loading }" />刷新
      </button>
      <button id="notification-read-all" class="text-link" :disabled="busy || loading || !unread" @click="markRead()">
        <CheckCheck :size="17" />报账全部已读
      </button>
    </div>
    <p v-if="error" class="error hint" role="alert">{{ error }}</p>
    <p v-if="loading || busy" class="hint" role="status">{{ loading ? '正在读取通知…' : '正在核对通知…' }}</p>
    <div v-else-if="!items.length && !error" class="empty"><Bell :size="36" /><h3>暂无报账通知</h3></div>
    <button v-for="item in items" :key="item.id" class="notice" :class="{ unread: !item.read }"
      :data-notice-id="item.id" :data-notice-claim="item.claimId" :disabled="busy" @click="markRead(item)">
      <span class="row-actions">
        <span class="tag" :class="item.kind">{{ kinds[item.kind] }}</span>
        <small>{{ item.read ? '已读' : '未读' }}</small>
        <time>{{ localTime(item.createdAt) }}</time>
      </span>
      <strong>{{ item.title }}</strong>
      <span>{{ item.body }}</span>
      <span class="row-actions">{{ item.claimNo }}<ChevronRight :size="15" /></span>
    </button>
  </ElDrawer>
</template>

<style scoped>
#notifications { padding-inline: 9px 0; }
#notification-unread { border-radius: 12px; padding: 2px 6px; color: #48636f; background: #edf2f6; font-size: 12px; }
#notification-unread.active { background: #c0392b; color: white; }
#announcement-inbox { width:100%; background:#f3f1fc; color:#6147a7; padding:13px 10px; border-radius:9px; flex-wrap:wrap; }
#announcement-inbox span { margin-left:auto; font-size:13px; }
.notice-tools { gap: 12px; padding: 20px 0 10px; flex-wrap:wrap; }
.notice-tools strong { margin-right: auto; }
#notification-business { margin-bottom: 12px; color: var(--teal); }
@media (max-width: 767px) {
  #notifications { padding: 0; gap: 4px; }
  #notifications span { display: none; }
}
</style>
