<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue'
import { onHide, onLoad, onShow, onUnload } from '@dcloudio/uni-app'
import Attachments from '@/components/Attachments.vue'
import { currentUser, errorText, getAgentCenter, getAgentRun, requireUser, runAgent } from '@/api'
import { agentAccess } from '@/desk-services'
import { requestId, type Attachment } from '@/office'
import { agentBlock, agentInput, agentNames, runStates, stageAgentFile, takeAgentFile, usageTime } from '@/agents'
import type { AgentInfo, AgentInput, AgentRun, AgentWallet } from '../../../../shared/agents'

const user = currentUser()
const teacher = user?.roles.includes('teacher')
const item = shallowRef<AgentInfo>()
const wallet = shallowRef<AgentWallet | null>(null)
const run = shallowRef<AgentRun>()
const pending = shallowRef<AgentInput>()
const text = ref('')
const files = ref<Attachment[]>([])
const error = ref('')
const uploading = ref(false)
const busy = ref(false)
const loading = ref(true)
const blocked = computed(() => item.value ? agentBlock(item.value, wallet.value) : '')
const locked = computed(() => busy.value || !!pending.value || !!run.value)
const valid = computed(() => !!item.value && !blocked.value && !uploading.value && !locked.value &&
  !!agentInput(item.value, text.value, files.value[0], ''))
const name = computed(() => run.value?.call.name || item.value?.name || '智能体')
const example = '采购实验用品合计 1260 元'
const canUseFile = computed(() => teacher && run.value?.call.state === 'success' && !!files.value[0] && run.value.uploadId === files.value[0].id)
let code = ''
let recordId = 0
let active = false
let disposed = false
let timer: ReturnType<typeof setTimeout> | undefined

function accept(result: AgentRun) {
  if (disposed) return
  if (!user || result.call.userId !== user.id || (recordId && result.call.id !== recordId) ||
    (code && result.call.agent !== code)) throw new Error('运行记录与本次请求不匹配。')
  run.value = result
  wallet.value = result.wallet
  recordId = result.call.id
  pending.value = undefined
  if (active && result.call.state === 'running') timer = setTimeout(refresh, 1800)
}

async function refresh() {
  if (busy.value || disposed || !requireUser()) return
  clearTimeout(timer)
  error.value = ''
  busy.value = true
  try {
    if (!user || !agentAccess(user)) throw new Error('当前岗位不可使用智能体。')
    if (recordId) accept(await getAgentRun(recordId))
    else {
      const center = await getAgentCenter()
      const selected = center.agents.find(a => a.code === code)
      if (!selected || !center.wallet) throw new Error('请选择可用的智能体。')
      item.value = selected
      wallet.value = center.wallet
    }
    if (!disposed) uni.setNavigationBarTitle({ title: name.value })
  } catch (e) {
    if ([401,403,404].includes((e as {status?:number}).status || 0)) {
      item.value = run.value = undefined
      wallet.value = null
    }
    error.value = errorText(e)
  } finally {
    busy.value = loading.value = false
  }
}

async function submit() {
  if (busy.value || run.value || !item.value || (!pending.value && !valid.value)) return
  // 网络中断后只允许原请求号、原单价、原材料重试，避免重复扣分。
  const request = pending.value || agentInput(item.value, text.value, files.value[0], requestId())
  if (!request) return
  pending.value = request
  busy.value = true
  error.value = ''
  try {
    accept(await runAgent(request))
  } catch (e) {
    const status = (e as {status?:number}).status
    if (status && status >= 400 && status < 500) pending.value = undefined
    error.value = pending.value ? '暂未确认调用结果。请核对本次请求，或查看运行记录。' : errorText(e)
  } finally {
    busy.value = false
  }
}

function again() {
  if (!item.value || !run.value || run.value.call.state === 'running' || busy.value) return
  recordId = 0
  run.value = undefined
  if (item.value.code === 'guide') text.value = ''
  void refresh()
}
function manual() {
  if (!teacher || !user) return
  const current = run.value
  const transfer = canUseFile.value && current && stageAgentFile(current, files.value[0], user.id)
  uni.navigateTo({
    url: '/pages/precheck/index' + (transfer ? '?agentCall=' + current!.call.id : ''),
    fail: () => {
      if (transfer) takeAgentFile(user.id, current!.call.id)
      error.value = '暂时无法打开报账单，请稍后重试。'
    },
  })
}

onLoad(query => {
  code = query?.code || ''
  const id = Number(query?.id)
  if (Number.isSafeInteger(id) && id > 0) recordId = id
  void refresh()
})
onShow(() => {
  active = true
  if (run.value?.call.state === 'running') void refresh()
})
onHide(() => { active = false; clearTimeout(timer) })
onUnload(() => { disposed = true; clearTimeout(timer) })
</script>

<template>
  <view class="sheet">
    <view v-if="loading" class="empty hint">正在读取…</view>
    <template v-else>
      <view v-if="item || run" class="card header row">
        <image src="/static/desk-ke.png" mode="aspectFit" />
        <view class="intro">
          <view class="heading">众小科 · {{ name }}</view>
          <view v-if="item && !run" class="hint">{{ item.description }}</view>
          <view v-if="wallet" class="link">可用 <text id="agent-balance">{{ wallet.balance }}</text> 积分</view>
        </view>
      </view>
      <view v-if="run" id="agent-result" :data-state="run.call.state" :data-id="run.call.id" class="card">
        <view class="between">
          <text class="heading">{{ runStates[run.call.state] }}</text>
          <text v-if="run.call.state === 'refunded'" class="state archived">已退还 {{ run.call.refunded }} 分</text>
          <text v-else class="state">{{ run.call.state === 'running' ? '预扣' : '消耗' }} {{ run.call.charged }} 分</text>
        </view>
        <view class="address">调用 #{{ run.call.id }} · {{ usageTime(run.call.createdAt) }}</view>
        <view v-if="run.call.state === 'running'" class="notice">正在处理。离开本页后可在运行记录查看结果。</view>
        <view v-if="run.error" id="agent-error" class="notice warning">{{ run.error }}</view>
        <view id="agent-lines">
          <view v-for="(line, i) in run.lines" :key="i" class="wrap line">{{ line }}</view>
        </view>
        <view v-if="run.call.state === 'success'" class="hint tip">结果仅供参考，请核对原始材料后再办理。</view>
        <button v-if="item && run.call.state !== 'running'" class="link tip" id="agent-again" @tap="again">重新准备材料</button>
      </view>
      <template v-else-if="item">
        <view class="card">
          <view v-if="item.code === 'guide'">
            <view class="between">
              <text class="heading">报账事项</text>
              <button v-if="!text" id="agent-example" class="link" :disabled="locked" @tap="text = example">填入示例</button>
            </view>
            <view id="agent-input" class="field">
              <textarea v-model="text" maxlength="400" :disabled="locked" :placeholder="'写明用途和金额，例如“' + example + '”'" />
            </view>
          </view>
          <Attachments v-else single editable invoice-scan :heading="'上传' + agentNames[item.code]" :files="files"
            :disabled="locked" @busy="uploading = $event" @change="files = $event" />
          <view class="hint tip">本次预扣 {{ item.price }} 积分，失败自动退还。</view>
          <view v-if="blocked" class="notice warning">{{ blocked }}，可返回手动办理。</view>
          <button id="agent-run" class="primary" hover-class="pressed" :disabled="busy || (!pending && !valid)" @tap="submit">
            {{ busy ? '处理中…' : pending ? '核对本次调用' : '运行 · ' + item.price + ' 积分' }}
          </button>
        </view>
      </template>
      <view v-if="error" class="error wrap">
        {{ error }}
        <button v-if="!pending" class="link" :disabled="busy" @tap="refresh">刷新</button>
      </view>
      <view class="between foot">
        <navigator id="agent-history" class="link" url="/pages/agent-usage/index?mine=1" hover-class="pressed">运行记录 ›</navigator>
        <button v-if="teacher" id="agent-to-claim" class="link" :disabled="uploading" @tap="manual">
          {{ canUseFile ? '带入凭证并新建报账单' : '手动填写报账单' }} ›
        </button>
      </view>
    </template>
  </view>
</template>
<style scoped>
.header { background: linear-gradient(115deg, #def1ff, #e0f6f5); border: 0; }
.header image { width: 112rpx; height: 112rpx; margin-right: 16rpx; }
.header .heading { color: #1b537c; }
.header .hint { color: #446272; margin: 6rpx 0; }
.intro { flex: 1; min-width: 0; }
.field { margin-top: 18rpx; }
.primary { margin-top: 20rpx; padding: 22rpx; border-radius: 18rpx; text-align: center; color: white; background: var(--brand); font-weight: 650; }
.primary[disabled] { opacity: .48; }
.address { margin: 8rpx 0 22rpx; }
.line { padding: 18rpx 0; border-top: 1px solid var(--line); }
.tip { margin-top: 22rpx; }
.error button { margin-top: 12rpx; }
.foot { gap: 16rpx; padding: 32rpx 8rpx; flex-wrap: wrap; }
</style>
