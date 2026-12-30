<script setup lang="ts">
import CampusButton from '@/components/CampusButton.vue'
import { ref } from 'vue'
import { onLoad } from '@dcloudio/uni-app'
import { errorText, getWechatConfig, login, wechatLogin } from '@/api'
import { validatePassword } from '@/office'
import type { LoginChallenge } from '../../../../shared/login'
import { isWechat, messageId, repairLanding, wechatCode, wechatHint, type RepairLanding } from '@/wechat'

const username = ref('')
const password = ref('')
const next = ref('')
const repeat = ref('')
const otp = ref('')
const challenge = ref<LoginChallenge>()
const busy = ref(false)
const error = ref('')
const note = ref('')
const viaWechat = ref(false)
const message = ref<number>()
let target: RepairLanding | undefined

onLoad(query => {
  message.value = messageId(query?.message)
  target = repairLanding(query?.repair, query?.assignment)
  if (query?.expired) note.value = '登录已过期，请重新登录。'
  if (query?.changed) note.value = '密码已更新，请使用新密码登录。'
  if (query?.unbound) note.value = '已解除微信绑定，所有设备已退出。请使用校园账号登录。'
  if (query?.offline) note.value = '已清除本机登录信息。网络中断，服务器会话未确认退出。'
  if (target) note.value += '请用受派的外协账号登录，核验后查看维修工单。'
  else if (message.value) note.value += '请登录后查看业务消息。'
})

function clearSecrets() {
  password.value = next.value = repeat.value = otp.value = ''
}
function cancel() {
  clearSecrets()
  challenge.value = undefined
  error.value = username.value = ''
}

async function submit(wechat = false) {
  if (busy.value) return
  note.value = ''
  error.value = ''
  if (wechat && !isWechat) {
    note.value = wechatHint + '当前页面支持校园账号登录。'
    return
  }
  if (!wechat && (!username.value.trim() || !password.value)) {
    error.value = '请填写校园账号和密码。'
    return
  }
  const change = challenge.value?.passwordChangeRequired
  const factor = challenge.value?.otpRequired
  if (change && (!validatePassword(next.value) || next.value === password.value || next.value !== repeat.value)) {
    error.value = !validatePassword(next.value) ? '新密码为 10 至 64 位，最多 72 字节。'
      : next.value === password.value ? '新密码不能与原密码相同。' : '两次输入的新密码不一致。'
    return
  }
  if (factor && !/^[0-9]{6}$/.test(otp.value)) {
    error.value = '请输入身份验证器中的 6 位动态验证码。'
    return
  }
  busy.value = true
  viaWechat.value = wechat
  try {
    if (wechat) {
      if (!(await getWechatConfig()).enabled) throw new Error('学校暂未启用微信登录，请使用校园账号登录。')
      await wechatLogin(await wechatCode())
    } else {
      const response = await login(username.value.trim(), password.value, change ? next.value : undefined, factor ? otp.value : undefined)
      if (!('id' in response)) {
        challenge.value = response
        return
      }
    }
    clearSecrets()
    challenge.value = undefined
    const url = target ? '/pages/repair/index?id=' + target.id + '&assignment=' + target.assignment
      : message.value ? '/pages/messages/index?id=' + message.value : '/pages/index/index'
    uni.reLaunch({ url })
  } catch (e) {
    error.value = wechat && (e as { status?: number }).status === 409
      ? '当前微信尚未绑定。请用校园账号登录，前往「我的 → 微信绑定与订阅」完成绑定。' : errorText(e)
    clearSecrets()
  } finally {
    busy.value = false
    viaWechat.value = false
  }
}
</script>

<template>
  <view class="sheet">
    <view class="mast">
      <image src="/static/desk-campus.png" class="art" mode="widthFix" />
      <view class="kicker">教职工工作台</view>
      <view class="title">校园智慧办公</view>
      <view class="sub">请假、报修、报账、审批与日程</view>
    </view>
    <view class="card">
      <view class="heading">{{ challenge?.passwordChangeRequired ? '设置个人密码' : challenge ? '管理员身份验证' : '校园账号登录' }}</view>
      <view v-if="challenge?.passwordChangeRequired" class="notice">首次使用或密码重置后，请先设置个人密码。新密码为 10 至 64 位，最多 72 字节。</view>
      <view v-if="note" class="notice">{{ note }}</view>
      <label class="field">
        <text>账号</text>
        <input v-model="username" :disabled="busy || !!challenge" maxlength="32" placeholder="请输入校园账号" />
      </label>
      <label class="field">
        <text>{{ challenge?.passwordChangeRequired ? '当前密码' : '密码' }}</text>
        <input v-model="password" :disabled="busy" password maxlength="64" confirm-type="done" placeholder="请输入密码" @confirm="submit()" />
      </label>
      <template v-if="challenge?.passwordChangeRequired">
        <label class="field">新密码<input v-model="next" :disabled="busy" password maxlength="64" placeholder="请输入新密码" /></label>
        <label class="field">确认新密码<input v-model="repeat" :disabled="busy" password maxlength="64" placeholder="请再次输入新密码" /></label>
      </template>
      <label v-if="challenge?.otpRequired" class="field">动态验证码
        <input v-model="otp" type="text" inputmode="numeric" maxlength="6" :disabled="busy" placeholder="请输入身份验证器中的 6 位数字" />
      </label>
      <view v-if="error" class="error">{{ error }}</view>
      <view class="actions">
        <CampusButton type="primary" block size="large" :round="false" :loading="busy && !viaWechat" :disabled="busy" @click="submit()">{{ busy && !viaWechat ? '正在登录' : challenge?.passwordChangeRequired ? '修改密码并登录' : '登录' }}</CampusButton>
        <button v-if="challenge" class="wechat link" :disabled="busy" hover-class="pressed" @tap="cancel">返回账号登录</button>
        <button v-else id="wechat-login" class="wechat link" :disabled="busy" hover-class="pressed" @tap="submit(true)">{{ viaWechat ? '正在验证微信…' : '微信登录' }}</button>
      </view>
    </view>
    <view class="hint footer">请使用学校分配的校园账号，忘记密码请联系学校管理员。</view>
  </view>
</template>

<style scoped>
.mast { position: relative; background: linear-gradient(112deg, #e1f4ec, #d2eeea); overflow: hidden; color: #124b46; border-radius: 30rpx; padding: 42rpx 36rpx 102rpx; margin: 20rpx 0 26rpx; }
.art { position: absolute; bottom: 0; right: -22%; width: 100%; }
.kicker { color: var(--brand); font-size: 25rpx; letter-spacing: 3rpx; }
.title { position: relative; margin: 18rpx 0 8rpx; font-size: 46rpx; font-weight: 650; }
.sub { position: relative; font-size: 26rpx; }
.wechat { padding: 20rpx 0; margin-top: 18rpx; text-align: center; background: var(--mist); border-radius: 18rpx; }
.footer { text-align: center; margin: 34rpx 0; }
</style>
