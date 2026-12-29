<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { ElButton, ElDialog } from 'element-plus'
import { RefreshCw } from '@lucide/vue'
import { request, errorText } from './api'
import { qrImage } from './meeting-qr'
import { codeWindow, type HostedRow, type MeetingCode } from './meetings'
import { createReadGuard } from './scoped-read'

const props = defineProps<{ item: HostedRow }>()
const emit = defineEmits<{ close: [] }>()
const image = ref(''), error = ref('')
const loading = ref(false), remaining = ref(0)
const guard = createReadGuard()
let timer: number, renewAt = Infinity, expiresAt = 0
let finalCode = false
function tick() {
  const now = performance.now()
  remaining.value = Math.max(0, Math.ceil((expiresAt - now) / 1000))
  if (!remaining.value && image.value) {
    image.value = ''
    if (finalCode) { emit('close'); return }
  }
  if (now >= renewAt && !loading.value && !document.hidden) void renew()
}
async function renew() {
  if (loading.value || document.hidden) return
  loading.value = true
  const ticket = guard.begin()
  const started = performance.now()
  renewAt = Infinity
  error.value = ''
  try {
    const stamp = await request<MeetingCode>('meetings/' + props.item.id + '/code', {}, undefined, ticket.signal)
    if (!guard.accepts(ticket)) return
    const window = codeWindow(stamp, props.item.closes)
    const deadline = started + window.lifetime
    if (deadline <= performance.now()) { emit('close'); return }
    image.value = qrImage(stamp.code)
    expiresAt = deadline
    finalCode = window.renew == null
    renewAt = window.renew == null ? Infinity : started + window.renew
    tick()
  } catch (e) {
    if (!guard.accepts(ticket)) return
    error.value = errorText(e)
    if (image.value && !finalCode) renewAt = performance.now() + 5000
  } finally { if (guard.accepts(ticket)) loading.value = false }
}
function stop() {
  guard.cancel()
  clearInterval(timer)
  image.value = ''
  loading.value = false
  renewAt = Infinity
}
function visibility() {
  stop()
  if (!document.hidden) {
    timer = window.setInterval(tick, 250)
    void renew()
  }
}
onMounted(() => {
  document.addEventListener('visibilitychange', visibility)
  visibility()
})
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', visibility)
  stop()
})
</script>

<template>
  <ElDialog :model-value="true" append-to-body width="min(530px,94%)" top="5vh" :show-close="false"
    title="现场签到" :close-on-click-modal="false" @close="emit('close')">
    <section>
      <h2>{{ item.title }}</h2>
      <p>{{ item.place }} · {{ item.closes.replace('T',' ') }} 截止</p>
      <div class="frame" @contextmenu.prevent>
        <img v-if="image" id="meeting-qr" :src="image" alt="会议签到二维码" draggable="false" />
        <span v-else>{{ loading ? '正在获取签到码…' : '签到码不可用' }}</span>
      </div>
      <strong>请打开微信小程序「会议签到」扫码</strong>
      <p v-if="image">当前码剩余 {{ remaining }} 秒 · {{ finalCode ? '即将截止' : '自动换码' }}</p>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
    </section>
    <template #footer>
      <ElButton id="meeting-code-refresh" :loading="loading" @click="renew"><RefreshCw :size="15"/>刷新签到码</ElButton>
      <ElButton id="meeting-code-close" type="primary" @click="emit('close')">关闭</ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
section { display:grid; gap:9px; justify-items:center; text-align:center; overflow-wrap:anywhere; }
h2 { font-size:22px; line-height:1.4; max-height:3em; overflow:auto; }
.frame { width:min(100%, 410px, 48vh); aspect-ratio:1; display:grid; place-items:center; border:1px solid #e3dff1; border-radius:16px; }
img { width:100%; image-rendering:pixelated; user-select:none; pointer-events:none; }
strong { font-size:17px; color:#514497; }
svg { margin-right:7px; }
</style>
