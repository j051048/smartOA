<script setup lang="ts">
import {onMounted,onUnmounted,ref} from 'vue'
import {Check,Copy,Eye,EyeOff} from '@lucide/vue'
const p=defineProps<{secret:string;id:string}>()
const emit=defineEmits<{close:[]}>()
const reveal=ref(false),copied=ref(false),error=ref('')
let timer:number
function hide(){if(document.hidden)reveal.value=false}
function close(){reveal.value=false;emit('close')}
onMounted(()=>{
  timer=window.setTimeout(close,120000)
  document.addEventListener('visibilitychange',hide)
  window.addEventListener('pagehide',close)
})
onUnmounted(()=>{
  window.clearTimeout(timer)
  document.removeEventListener('visibilitychange',hide)
  window.removeEventListener('pagehide',close)
})
async function copy(){
  try{await navigator.clipboard.writeText(p.secret);copied.value=true;error.value=''}
  catch{error.value='当前浏览器不允许复制。请在安全环境下显示密钥后手动复制。'}
}
</script>
<template>
  <p class="notice amber wide">密钥只在此处显示一次。关闭或两分钟后无法再次查看。请通过受控渠道交给校方运维，勿发送至聊天、工单或截图。</p>
  <code class="private wide" translate="no" :id="id">{{reveal?secret:'••••••••••••••••••••••••••••••••'}}</code>
  <div class="wide row wrap">
    <button id="copy-key" type="button" class="btn" @click="copy"><Check v-if="copied"/><Copy v-else/>{{copied?'已复制':'复制密钥'}}</button>
    <button id="reveal-key" type="button" class="link" @click="reveal=!reveal"><EyeOff v-if="reveal"/><Eye v-else/>{{reveal?'隐藏':'显示密钥'}}</button>
  </div>
  <p v-if="error" class="notice red wide" role="alert">{{error}}</p>
  <small class="wide">密钥应保存在校方服务器的受限配置中。使用后请清理剪贴板。</small>
</template>
<style scoped>
.private{overflow-wrap:anywhere;user-select:all;padding:14px;background:var(--tint);border-radius:8px}
</style>
