<script setup lang="ts">
import { computed, ref } from 'vue'
import { onShow, onUnload } from '@dcloudio/uni-app'
import { bindWechat, currentUser, disableWechat, errorText, getWechatStatus, requireUser, subscribeWechat, unbindWechat } from '@/api'
import { localTime, requestId } from '@/office'
import { confirmAction } from '@/routing'
import { isWechat, kinds, requestSubscription, subscriptionLabels, wechatCode, type Kind, type WxStatus } from '@/wechat'

const user = currentUser()
const status = ref<WxStatus>()
const password = ref('')
const busy = ref(false)
const error = ref('')
const note = ref('')
const channels = computed(() => (Object.keys(kinds) as Kind[]).map(kind => {
  const row = status.value?.subscriptions.find(item => item.kind === kind)
  const id = status.value?.templates.find(item => item.kind === kind)?.templateId
  return {
    kind, title: kinds[kind], templateId: status.value?.enabled ? id : undefined,
    label: subscriptionLabels[row?.decision || 'none'], remaining: row?.remaining || 0,
    active: row?.decision === 'accept' || !!row?.remaining,
  }
}))

let closed = false
onUnload(() => { closed = true })
function stillHere() {
  return !closed && user && currentUser()?.id === user.id
}

async function run(action: () => Promise<void>) {
  if (busy.value || !requireUser()) return
  busy.value = true
  error.value = note.value = ''
  try {
    await action()
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}

function refresh() {
  return run(async () => {
    status.value = await getWechatStatus()
    password.value = ''
  })
}
onShow(refresh)

function changeBinding() {
  return run(async () => {
    if (!password.value) throw new Error('请先输入当前校园账号的密码。')
    if (status.value?.bound) {
      if (!await confirmAction('解除微信绑定', '将停用微信提醒，并退出所有设备。之后需使用校园账号登录。', '解除绑定', true)) return
      if (!stillHere()) return
      await unbindWechat(password.value)
      uni.reLaunch({ url: '/pages/login/index?unbound=1' })
    } else {
      const code = await wechatCode()
      if (!stillHere()) return
      status.value = await bindWechat(code, password.value)
      note.value = '绑定成功。现在可用微信登录，消息请按需订阅。'
    }
  }).finally(() => { password.value = '' })
}

function subscribe(kind: Kind, templateId?: string) {
  if (!templateId) return
  return run(async () => {
    const input = await requestSubscription(kind, templateId, requestId())
    if (!stillHere()) return
    status.value = await subscribeWechat(input)
    const choice = input.decisions[kind]
    if (choice) note.value = kinds[kind] + ' · ' + subscriptionLabels[choice]
  })
}

function disable(kind: Kind) {
  return run(async () => {
    if (!await confirmAction('停用' + kinds[kind], '将清空这类消息的剩余授权次数。站内消息仍可查看。', '确认停用', true)) return
    if (!stillHere()) return
    status.value = await disableWechat(kind)
    note.value = '已停用' + kinds[kind] + '。'
  })
}
</script>

<template>
  <view v-if="user" class="sheet">
    <view class="card">
      <view class="between">
        <view class="heading">校园账号</view>
        <text v-if="status" class="state" :class="{ archived: status.bound }">{{ status.bound ? '已绑定微信' : '未绑定微信' }}</text>
      </view>
      <view class="row identity">{{ user.name }} · {{ user.username }}</view>
      <view v-if="status?.bound" class="hint">绑定于 {{ localTime(status.boundAt) }}</view>
      <view v-if="!isWechat" class="notice">请在微信小程序中绑定或授权。你可以在这里解除绑定、停用提醒。</view>
      <view v-else-if="status && !status.enabled" class="notice">学校暂未启用微信登录与订阅，校园账号登录和站内消息仍可用。</view>
      <view v-else-if="status && !status.bound" class="hint">绑定后，当前微信可直接登录此校园账号。请确认使用本人微信。</view>
      <template v-if="status && (status.bound || (isWechat && status.enabled))">
        <label class="field">校园账号密码
          <input id="wechat-password" v-model="password" password maxlength="64" :disabled="busy" placeholder="请输入当前密码以验证身份" />
        </label>
        <button v-if="status.bound" id="wechat-unbind" class="action danger" :disabled="busy" hover-class="pressed" @tap="changeBinding">解除绑定</button>
        <button v-else id="wechat-bind" class="action" :disabled="busy" hover-class="pressed" @tap="changeBinding">绑定当前微信</button>
      </template>
      <view v-if="!status && busy" class="hint">正在读取绑定信息…</view>
      <view v-if="error" class="error">{{ error }}</view>
      <view v-if="note" class="notice">{{ note }}</view>
      <button v-if="error" class="link refresh" :disabled="busy" @tap="refresh">刷新状态</button>
    </view>
    <view class="card">
      <view class="between">
        <view class="heading">微信订阅消息</view>
        <navigator class="link" url="/pages/messages/index" hover-class="pressed">业务消息 ›</navigator>
      </view>
      <view class="hint description">每次允许可接收 1 条后续提醒。剩余次数为校内记录，实际发送以微信为准。未授权仍可查看站内消息。</view>
      <view v-if="status && !status.bound" class="notice">绑定微信后可分别订阅待办提醒和业务进度。</view>
      <template v-if="status?.bound">
        <view v-for="channel in channels" :key="channel.kind" class="channel">
          <view class="between">
            <text class="heading">{{ channel.title }}</text>
            <text class="state" :class="{ archived: channel.remaining > 0 }">剩余 {{ channel.remaining }} 次</text>
          </view>
          <view class="hint description">{{ channel.label }}{{ channel.templateId ? '' : ' · 暂未开放订阅' }}</view>
          <view class="row controls">
            <button v-if="isWechat && channel.templateId" :id="'wechat-subscribe-' + channel.kind" class="action" :disabled="busy"
              hover-class="pressed" @tap="subscribe(channel.kind, channel.templateId)">授权一次</button>
            <button v-if="channel.active" :id="'wechat-disable-' + channel.kind" class="action danger" :disabled="busy"
              hover-class="pressed" @tap="disable(channel.kind)">停用提醒</button>
          </view>
        </view>
      </template>
    </view>
  </view>
</template>

<style scoped>
.identity { margin-top: 20rpx; font-size: 30rpx; }
.description, .refresh { margin-top: 14rpx; }
.channel { margin-top: 24rpx; padding-top: 24rpx; border-top: 1px solid var(--line); }
.controls { gap: 20rpx; }
.action { text-align: center; background: var(--brand); color: white; border-radius: 16rpx; padding: 20rpx; margin-top: 18rpx; flex: 1; }
.danger { color: #ad412a; background: #fff3ed; }
.action[disabled] { opacity: .65; }
</style>
