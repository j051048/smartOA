<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref } from 'vue'
import qrcode from 'qrcode-generator'
import { errorText } from '@/api'
import { issueCode, manager } from '@/admin-api'
import { codeWindow, type Hosted } from '@/admin-publishing'
import { codeIssue } from '@/meetings'

const props = defineProps<{ item: Hosted }>()
const emit = defineEmits<{ close: [] }>()
const image = ref(''), error = ref(''), seconds = ref(0), busy = ref(false), final = ref(false)
const owner = manager()?.id
let active = false, timer: ReturnType<typeof setInterval>
let renewAt = Infinity, expiresAt = 0
function tick() {
  const now = Date.now()
  seconds.value = Math.max(0,Math.ceil((expiresAt-now)/1000))
  if (image.value && !seconds.value) {
    image.value = ''
    if (final.value) { emit('close'); return }
  }
  if (!busy.value && now >= renewAt) void renew()
}
async function renew() {
  if (!active || busy.value || !owner || manager()?.id !== owner) return
  busy.value = true
  error.value = ''
  renewAt = Infinity
  const started = Date.now()
  try {
    const stamp = await issueCode(props.item.id)
    if (!active || manager()?.id !== owner) return
    const { lifetime, renew } = codeWindow(stamp,props.item.closes)
    if (!lifetime || started + lifetime <= Date.now()) { emit('close'); return }
    if (codeIssue(props.item.id,stamp.code)) throw new Error('签到码无效，请重新获取。')
    // 与 Web 使用同样的本地编码、纠错级别及四格留白，禁止将临时凭据发送到外部编码服务。
    const qr = qrcode(0,'M')
    qr.addData(stamp.code,'Byte')
    qr.make()
    image.value = qr.createDataURL(10,40)
    expiresAt = started + lifetime
    final.value = renew === null
    if (renew !== null) renewAt = started + renew
    tick()
  } catch (e) {
    if (!active) return
    error.value = errorText(e)
    const status = (e as {status?: number}).status
    if (status && status < 500) image.value = ''
    else if (image.value && !final.value) renewAt = Date.now() + 5000
  } finally { busy.value = false }
}
function stop() {
  active = false
  image.value = ''
  clearInterval(timer)
}
onMounted(() => { active = true; timer = setInterval(tick,250); void renew() })
onBeforeUnmount(stop)
</script>
<template>
  <view class="card display">
    <view class="between">
      <text class="state archived">现场签到</text><button class="link" @tap="emit('close')">关闭签到码</button>
    </view>
    <view class="heading wrap subject">{{ item.title }}</view>
    <view class="hint wrap">{{ item.place }} · {{ item.closes.replace('T',' ') }} 截止</view>
    <view class="frame">
      <image v-if="image" id="host-code" :src="image" mode="aspectFit" :show-menu-by-longpress="false" aria-label="现场签到二维码" @error="error = '二维码显示失败，请刷新重试。'" />
      <view v-else class="hint">{{ busy ? '获取签到码中…' : '签到码暂不可用' }}</view>
    </view>
    <view>请打开小程序「会议签到」扫码</view>
    <view v-if="image" class="notice">{{ final ? '签到即将截止' : '自动换码' }} · 当前码剩余 {{ seconds }} 秒</view>
    <view v-if="error" class="error">{{ error }}</view>
    <button class="link again" :disabled="busy" @tap="renew">{{ busy ? '更新中…' : '刷新签到码' }}</button>
  </view>
</template>
<style scoped>
.display { text-align: center; }
.subject { margin: 30rpx 0 8rpx; }
.frame { margin: 24rpx auto; width: 100%; height: 600rpx; display: flex; align-items: center; justify-content: center; }
.frame image { width: 100%; height: 100%; image-rendering: pixelated; }
.again { margin: 16rpx auto 0; padding: 16rpx 22rpx; }
</style>
