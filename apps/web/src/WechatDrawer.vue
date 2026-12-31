<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { ElButton, ElDrawer, ElMessage, ElMessageBox } from 'element-plus'
import { Bell, ChevronRight, MessagesSquare, RefreshCw } from '@lucide/vue'
import { ApiError, errorText, request } from './api'
import { localTime } from './office'
import { createReadGuard } from './scoped-read'
import { applyRead, decisions, deliveries, kinds, modules, type Kind, type Messages, type RecordTarget,
  type WxMessage, type WxOverview, type WxStatus } from './wechat'

type Tab = 'settings' | 'messages' | 'delivery'
const props = defineProps<{ initial: 'settings' | 'messages'; root: boolean }>()
const emit = defineEmits<{ closed: []; unbound: []; open: [row: RecordTarget] }>()
const tab = ref<Tab>(props.initial)
const visible = ref(true)
const status = ref<WxStatus>()
const messages = ref<Messages>()
const overview = ref<WxOverview>()
const loading = ref(false)
const busy = ref(false)
const failure = ref('')
const password = ref('')
const unbinding = ref(false)
const guard = createReadGuard()

function reset() {
  guard.cancel()
  password.value = ''
  unbinding.value = false
  failure.value = ''
}

async function load(next: Tab) {
  if (busy.value || (next === 'delivery' && !props.root)) return
  reset()
  tab.value = next
  status.value = messages.value = overview.value = undefined
  loading.value = true
  const ticket = guard.begin()
  try {
    if (next === 'settings') {
      const data = await request<WxStatus>('auth/wechat', undefined, undefined, ticket.signal)
      if (guard.accepts(ticket)) status.value = data
    } else if (next === 'messages') {
      const data = await request<Messages>('messages', undefined, undefined, ticket.signal)
      if (guard.accepts(ticket)) messages.value = data
    } else {
      const data = await request<WxOverview>('admin/wechat/overview', undefined, undefined, ticket.signal)
      if (guard.accepts(ticket)) overview.value = data
    }
  } catch (err) {
    if (guard.accepts(ticket)) failure.value = errorText(err)
  } finally {
    if (guard.accepts(ticket)) loading.value = false
  }
}

async function run(action: () => Promise<void>) {
  if (busy.value || loading.value) return
  busy.value = true
  failure.value = ''
  try { await action() }
  catch (err) { failure.value = errorText(err) }
  finally { busy.value = false }
}

function unbind() {
  if (!password.value || !status.value?.bound) return
  void run(async () => {
    const confirmation = request<{ ok: boolean }>('auth/wechat/unbind', { password: password.value })
    password.value = ''
    if (!(await confirmation).ok) throw new ApiError('解绑未完成，请刷新后重试。')
    emit('unbound')
  })
}

function disable(kind: Kind) {
  void run(async () => {
    try {
      await ElMessageBox.confirm('关闭后将清空该类剩余授权。仍可查看站内消息，再次开启请前往小程序订阅。',
        '关闭「' + kinds[kind] + '」微信推送？', { confirmButtonText: '关闭推送', cancelButtonText: '取消', type: 'warning' })
    } catch { return }
    status.value = await request<WxStatus>('auth/wechat/disable', { kind })
    ElMessage.success('已关闭「' + kinds[kind] + '」微信推送')
  })
}

function read(item: WxMessage) {
  void run(async () => {
    const latest = await request<WxMessage>('messages/' + item.id + '/read', {})
    if (!messages.value) return
    const target = applyRead(messages.value, item, latest)
    if (target) {
      visible.value = false
      emit('open', target)
    } else ElMessage.info('已读。当前仅可查看消息记录。')
  })
}

onMounted(() => load(tab.value))
onBeforeUnmount(reset)
</script>

<template>
  <ElDrawer v-model="visible" title="微信与消息" size="min(510px, 100%)" :close-on-click-modal="!busy"
    :close-on-press-escape="!busy" :show-close="!busy" @close="reset" @closed="emit('closed')">
    <div class="toolbar row-actions">
      <div class="applications">
        <button id="wechat-settings" :aria-pressed="tab === 'settings'" :disabled="busy" @click="load('settings')">微信管理</button>
        <button id="wechat-messages" :aria-pressed="tab === 'messages'" :disabled="busy" @click="load('messages')">业务消息</button>
        <button v-if="root" id="wechat-delivery" :aria-pressed="tab === 'delivery'" :disabled="busy" @click="load('delivery')">投递统计</button>
      </div>
      <button id="wechat-refresh" class="text-link" :disabled="busy || loading" @click="load(tab)">
        <RefreshCw :size="15" :class="{ spin: loading }" />刷新
      </button>
    </div>
    <p v-if="loading" role="status">正在读取…</p>
    <p v-if="failure" class="error" role="alert">{{ failure }}</p>
    <template v-if="status">
      <div class="summary">
        <MessagesSquare :size="22" />
        <div>
          <strong id="wechat-binding">{{ status.bound ? '微信已绑定' : '微信未绑定' }}</strong>
          <p v-if="status.bound && status.boundAt">绑定于 {{ localTime(status.boundAt) }}</p>
          <p v-if="!status.enabled">本校暂未启用微信登录，业务消息仍可在站内查看。</p>
          <p v-else-if="!status.bound">请在微信小程序用校园账号登录，前往「我的」绑定微信。</p>
        </div>
        <button v-if="status.bound && !unbinding" id="wechat-unbind" class="text-link" :disabled="busy" @click="unbinding = true">解除绑定</button>
      </div>
      <form v-if="unbinding" class="editor" @submit.prevent="unbind">
        <p>解绑后将停止微信推送，并退出所有设备的登录。请先保存未提交的内容。</p>
        <label>当前校园账号密码<input id="wechat-password" v-model="password" type="password"
          autocomplete="current-password" :disabled="busy" required /></label>
        <div>
          <ElButton id="wechat-unbind-confirm" type="danger" native-type="submit" :disabled="!password" :loading="busy">确认解绑并退出</ElButton>
          <ElButton :disabled="busy" @click="reset">取消</ElButton>
        </div>
      </form>
      <template v-else>
        <h3>微信订阅消息</h3>
        <p>绑定后请在小程序「我的」中按需订阅。每次授权可接收一条新提醒，剩余次数为本站记录，实际投递以微信为准。</p>
        <div v-for="item in status.subscriptions" :key="item.kind" class="subscription">
          <div>
            <strong>{{ kinds[item.kind] }}</strong>
            <p>{{ decisions[item.decision] }} · 剩余 {{ item.remaining }} 次</p>
            <p v-if="status.enabled && !status.templates.some(t => t.kind === item.kind)">尚未配置此类模板</p>
          </div>
          <button v-if="status.bound && (item.decision === 'accept' || item.remaining > 0)" :id="'wechat-disable-' + item.kind"
            class="text-link" :disabled="busy" @click="disable(item.kind)">关闭推送</button>
        </div>
      </template>
    </template>
    <template v-if="messages">
      <p>未读 {{ messages.unread }} 条 · 显示最近 100 条业务消息</p>
      <div v-if="!messages.items.length" class="empty"><Bell :size="36" /><h3>暂无业务消息</h3></div>
      <button v-for="item in messages.items" :key="item.id" class="notice" :class="{ unread: !item.readAt }"
        :data-wechat-message="item.id" :disabled="busy || (!item.openable && !!item.readAt)" @click="read(item)">
        <span class="row-actions">
          <span class="tag" :class="{ in_review: item.kind === 'todo' }">{{ modules[item.module] }} · {{ kinds[item.kind] }}</span>
          <small>{{ item.readAt ? '已读' : '未读' }}</small>
          <time>{{ localTime(item.createdAt) }}</time>
        </span>
        <strong>{{ item.title }}</strong>
        <span>{{ item.summary }}</span>
        <span class="row-actions">{{ deliveries[item.delivery] }}
          <span class="row-actions" v-if="item.openable">{{ item.paymentBatchId ? '查看付款批次' : '查看详情' }}<ChevronRight :size="15" /></span>
          <span v-else>{{ item.readAt ? '仅历史记录' : '仅历史记录 · 标为已读' }}</span>
        </span>
      </button>
    </template>
    <template v-if="root && overview">
      <div class="summary">
        <MessagesSquare :size="22" />
        <strong>全校已绑定 {{ overview.bound }} 人</strong> 微信登录{{ overview.enabled ? '已启用' : '未启用' }}
      </div>
      <h3>全校消息投递</h3>
      <dl>
        <div v-for="(label, key) in deliveries" :key="key">
          <dt>{{ label }}</dt><dd :data-delivery="key">{{ overview.counts[key] ?? 0 }}</dd>
        </div>
      </dl>
      <table>
        <thead><tr><th>业务</th><th>消息总数</th><th>微信已受理</th><th>投递失败</th></tr></thead>
        <tbody>
          <tr v-for="row in overview.modules" :key="row.module">
            <th>{{ modules[row.module] }}</th><td>{{ row.total }}</td><td>{{ row.sent }}</td><td>{{ row.failed }}</td>
          </tr>
        </tbody>
      </table>
      <p>消息总数含仅站内消息。「微信已受理」表示微信接口接收成功，无法确认用户是否已读。</p>
    </template>
  </ElDrawer>
</template>

<style scoped>
.toolbar { justify-content: space-between; flex-wrap: wrap; margin-bottom: 16px; }
.applications { margin-bottom: 0; }
.applications button { padding-inline: 12px; }
p { font-size: 13px; line-height: 1.7; margin-block: 8px; }
h3 { font-size: 16px; margin: 24px 0 10px; }
.summary, .subscription { display: flex; align-items: center; gap: 12px; font-size: 14px; }
.summary { background: #ebf8f4; color: var(--teal); padding: 16px; border-radius: 10px; flex-wrap: wrap; }
.summary p, .subscription p { margin: 4px 0 0; }
.summary .text-link, .subscription .text-link { margin-left: auto; color: #af472d; }
.subscription { padding: 16px 0; border-bottom: 1px solid var(--line); }
.editor { margin-top: 12px; gap: 12px; }
.notice .row-actions { flex-wrap: wrap; }
dl { display: grid; grid-template-columns: repeat(2, 1fr); gap: 10px 20px; }
dl > div { display: flex; justify-content: space-between; font-size: 14px; color: var(--muted); }
dd { margin: 0; color: var(--teal); font-weight: 600; }
table { width: 100%; text-align: right; font-size: 13px; border-collapse: collapse; }
th, td { padding: 11px 0; border-bottom: 1px solid var(--line); }
th:first-child { text-align: left; }
</style>
