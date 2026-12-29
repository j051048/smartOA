<script setup lang="ts">
import { computed, onMounted, reactive } from 'vue'
import { ElButton, ElMessageBox } from 'element-plus'
import { Bell, Copy, RefreshCw } from '@lucide/vue'
import { request } from './api'
import { qrImage } from './meeting-qr'
import { localTime } from './office'
import { bindingHint, bindingRequest, discardLink, newBinding, type BindingAction } from '../../shared/repair-service'

const model = reactive(newBinding())
const qr = computed(() => model.link ? qrImage(model.link.url) : '')
async function run(action: BindingAction) {
  if (action === 'unbind' && model.password && !await ElMessageBox.confirm(
    '服务号将停止接收派单和催办。你仍可从工单列表办理。', '解除服务号绑定',
    { confirmButtonText: '确认解绑', cancelButtonText: '取消' }).catch(() => false)) return
  await bindingRequest(model, action, request)
}
async function copy() {
  if (!model.link) return
  try {
    await navigator.clipboard.writeText(model.link.url)
    model.notice = '链接已复制，请在本人微信中打开。'
  } catch { model.error = '未能复制链接，请直接用微信扫码。' }
}
onMounted(() => run('refresh'))
</script>

<template>
  <section id="repair-official" aria-label="外协微信服务号">
    <header>
      <h3><Bell :size="17" />微信服务号</h3>
      <span v-if="model.status" class="tag" :class="{ neutral: !model.status.bound }">
        {{ model.status.bound ? '已绑定' : '未绑定' }}
      </span>
      <button id="official-refresh" class="action-link" :disabled="model.busy" @click="run('refresh')"><RefreshCw :size="14" />刷新</button>
    </header>
    <template v-if="model.status">
      <p>{{ bindingHint(model.status) }} <span v-if="model.status.boundAt">绑定于 {{ localTime(model.status.boundAt) }}</span></p>
      <ElButton v-if="model.status.enabled && model.status.eligible && !model.status.bound && !model.link"
        id="official-start" type="primary" plain :disabled="model.busy" @click="run('start')">绑定服务号</ElButton>
      <form v-if="model.link || model.status.bound" @submit.prevent="run(model.link ? 'confirm' : 'unbind')">
        <img v-if="qr" id="official-qr" :src="qr" width="188" height="188" alt="微信服务号授权二维码" />
        <div class="binding">
          <template v-if="model.link">
            <p>请用本人微信扫码，回到这里填写确认码。链接仅限本人使用，有效至 {{ localTime(model.link.expiresAt) }}。</p>
            <div class="links">
              <button id="official-copy" type="button" class="action-link" @click="copy"><Copy :size="14"/>复制授权链接</button>
              <button type="button" class="action-link" :disabled="model.busy" @click="run('start')">重新生成</button>
              <button type="button" class="action-link" :disabled="model.busy" @click="discardLink(model)">取消</button>
            </div>
          </template>
          <div class="links">
            <input v-if="model.link" id="official-code" v-model="model.code" :disabled="model.busy" maxlength="8" inputmode="numeric"
              placeholder="8 位确认码" aria-label="微信确认码" autocomplete="off" />
            <input id="official-password" v-model="model.password" :disabled="model.busy" type="password" maxlength="64"
              :placeholder="model.link ? '校园账号密码' : '解绑时输入校园账号密码'" aria-label="校园账号密码" autocomplete="off" />
            <ElButton v-if="model.link" id="official-confirm" type="primary" native-type="submit" :loading="model.busy">确认绑定</ElButton>
            <ElButton v-else id="official-unbind" type="danger" plain native-type="submit" :loading="model.busy">解除绑定</ElButton>
          </div>
        </div>
      </form>
    </template>
    <p v-else-if="model.busy">正在读取服务号状态…</p>
    <p v-if="model.error" class="error" role="alert">{{ model.error }}</p>
    <p v-if="model.notice" class="notice" role="status">{{ model.notice }}</p>
  </section>
</template>

<style scoped>
section { background:#f5fbf9; color:var(--ink); display:grid; gap:10px; justify-items:start; padding:18px 24px; border-bottom:1px solid var(--line); }
header, h3, form, .links { display:flex; gap:12px; align-items:center; flex-wrap:wrap; }
header, form { width:100%; }
header button { margin-left:auto; }
h3 { font-size:15px; gap:6px; }
p { font-size:13px; line-height:1.6; color:var(--muted); }
.notice { color:var(--teal); }
.binding { flex:1 0 min(100%,320px); display:grid; gap:12px; }
input { border:1px solid #cbdad8; border-radius:8px; padding:9px 10px; width:196px; font-size:13px; }
#official-code { width:126px; }
@media(max-width:650px) { section { padding:14px; } img { margin:auto; } }
</style>
