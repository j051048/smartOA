<script setup lang="ts">
import { onMounted, reactive } from 'vue'
import { officialRequest } from '@/api'
import { localTime } from '@/office'
import { confirmAction } from '@/routing'
import { bindingHint, bindingRequest, discardLink, newBinding, type BindingAction } from '../../../shared/repair-service'

const model = reactive(newBinding())
async function run(action: BindingAction) {
  if (action === 'unbind' && model.password && !await confirmAction('解除服务号绑定',
    '服务号将停止接收派单和催办。你仍可从工单列表办理。', '确认解绑', true)) return
  await bindingRequest(model, action, officialRequest)
}
function copy() {
  if (!model.link) return
  uni.setClipboardData({
    data: model.link.url,
    success: () => { model.notice = '已复制，请在本人微信中打开链接。' },
    fail: () => { model.error = '复制失败。也可在电脑端打开工单列表扫码绑定。' },
  })
}
onMounted(() => run('refresh'))
</script>

<template>
  <view id="repair-official" class="card">
    <view class="between">
      <view class="heading">微信服务号 <text v-if="model.status" class="state">{{ model.status.bound ? '已绑定' : '未绑定' }}</text></view>
      <button id="official-refresh" class="link" :disabled="model.busy" @tap="run('refresh')">刷新</button>
    </view>
    <template v-if="model.status">
      <view class="hint">{{ bindingHint(model.status) }}</view>
      <view v-if="model.status.boundAt" class="address">绑定于 {{ localTime(model.status.boundAt) }}</view>
      <button v-if="model.status.enabled && model.status.eligible && !model.status.bound && !model.link"
        id="official-start" class="button link" :disabled="model.busy" @tap="run('start')">绑定服务号</button>
      <template v-if="model.link">
        <view class="notice">用本人微信打开授权链接，回到这里填写确认码。链接仅限本人使用，有效至 {{ localTime(model.link.expiresAt) }}。</view>
        <view class="between links">
          <button id="official-copy" class="link" @tap="copy">复制授权链接</button>
          <button class="link" :disabled="model.busy" @tap="run('start')">重新生成</button>
          <button class="link" :disabled="model.busy" @tap="discardLink(model)">取消</button>
        </view>
        <label id="official-code" class="field">微信确认码
          <input v-model="model.code" :disabled="model.busy" type="number" maxlength="8" placeholder="请输入微信页面显示的 8 位确认码" />
        </label>
      </template>
      <label v-if="model.link || model.status.bound" id="official-password" class="field">校园账号密码
        <input v-model="model.password" :disabled="model.busy" password maxlength="64" :placeholder="model.link ? '请核对本人的账号密码' : '解绑时请输入校园账号密码'" />
      </label>
      <button v-if="model.link" id="official-confirm" class="button primary" :disabled="model.busy" @tap="run('confirm')">确认绑定</button>
      <button v-else-if="model.status.bound" id="official-unbind" class="button warn" :disabled="model.busy" @tap="run('unbind')">解除绑定</button>
    </template>
    <view v-if="model.error" class="error">{{ model.error }}</view>
    <view v-if="model.notice" class="notice">{{ model.notice }}</view>
  </view>
</template>
<style scoped>
.hint, .links, .button { margin-top: 18rpx; }
.state { background: var(--mist); }
.button { background: var(--mist); border-radius: 14rpx; padding: 16rpx; text-align: center; width: 100%; font-size: 28rpx; }
.primary { color: white; background: var(--brand); }
.warn { background: #fff3e8; color: #99452a; }
button[disabled] { opacity: .6; }
</style>
