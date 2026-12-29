<script setup lang="ts">
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue'
import { adviceId, adviceNames, openAdvice, ratings, reasons, type AdviceRequest, type AdviceView } from '../../../shared/ai-advice'
import { request, currentUser } from '@/api'

const props = defineProps<{ input: AdviceRequest; stamp?: string | number; pages?: number }>()
const emit = defineEmits<{ page: [value: number] }>()
const id = computed(() => adviceId(props.input))
const view = shallowRef<AdviceView>({ busy: false })
let card: ReturnType<typeof openAdvice> | undefined
function reset() {
  card?.stop()
  card = undefined
  view.value = { busy: false }
}
watch(() => JSON.stringify([props.input, props.stamp]), reset, { flush: 'sync' })
onBeforeUnmount(reset)
function start() {
  const user = currentUser()
  if (!user || view.value.busy || view.value.feedback?.saving) return
  reset()
  card = openAdvice(props.input, (path, input, cancel) => request('/' + path, input, true, undefined, cancel),
    () => currentUser() === user, state => { view.value = state })
}
</script>

<template>
  <view class="advice-card">
    <view class="advice-head">
      <button :id="id" class="advice-trigger" hover-class="pressed" :disabled="view.busy || view.feedback?.saving" @tap="start">
        {{ adviceNames[input.scene] }}
        <text v-if="view.busy">{{ view.result ? ' · 分析中…' : ' · 读取中…' }}</text>
        <text v-else-if="view.error"> · 重试</text>
        <text v-else-if="view.result"> · 重新核对</text>
        <text v-else> ›</text>
      </button>
      <button v-if="view.busy || view.result || view.error" class="advice-close" @tap="reset">
        {{ view.busy ? '停止等待' : '收起' }}
      </button>
    </view>
    <view v-if="view.result" :id="id + '-result'" :data-source="view.result.source" :data-state="view.result.state">
      <view class="advice-note">
        <text class="advice-source">{{ view.result.source === 'llm' ? '模型辅助' : '本地规则' }}</text>
        {{ view.result.message }}
      </view>
      <view v-for="(item, index) in view.result.items" :key="index" class="advice-item">
        <text class="advice-title" :class="{ risk: item.level === 'warning' }">{{ item.title }}</text>
        <button v-if="item.page && pages && item.page <= pages" class="advice-page" @tap="emit('page', item.page)">查看第 {{ item.page }} 页</button>
        <text v-else-if="item.page"> · 第 {{ item.page }} 页</text>
        <view>{{ item.detail }}</view>
        <view v-if="item.action" class="advice-next">{{ item.action }}</view>
      </view>
      <view class="advice-note">仅供参考，请按学校制度核对原件并完成人工复核。</view>
      <view v-if="view.feedback" class="advice-item">
        <text class="advice-title">这份模型建议准确吗？</text>
        <view class="choices">
          <button v-for="r in ratings" :key="r.code" :class="{ chosen: view.feedback.rating === r.code }"
            :disabled="view.feedback.saving" @tap="card?.rate(r.code)">{{ r.label }}</button>
        </view>
        <view v-if="view.feedback.rating">
          <text class="advice-note">原因（选填，再点取消）</text>
          <view class="choices">
            <button v-for="r in reasons" :key="r.code" :class="{ chosen: view.feedback.reason === r.code }"
              :disabled="view.feedback.saving" @tap="card?.reason(r.code)">{{ r.label }}</button>
          </view>
          <button v-if="view.feedback.changed" class="submit-rating" :disabled="view.feedback.saving"
            @tap="card?.save()">{{ view.feedback.saving ? '保存中…' : view.result.rating ? '保存修改' : '提交评价' }}</button>
          <text v-else class="advice-next">评价已保存，可修改。</text>
          <text v-if="view.feedback.error" class="risk">{{ view.feedback.error }}</text>
        </view>
      </view>
    </view>
    <view v-if="view.error" class="advice-note">{{ view.error }}</view>
  </view>
</template>

<style scoped>
.advice-card { margin: 20rpx 0; border: 1px solid #cee6e2; border-radius: 18rpx; padding: 6rpx 20rpx; background: #f3faf8; font-size: 26rpx; word-break: break-all; line-height: 1.65; color: #304c55 }
.advice-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between }
.advice-card button { padding: 0; border: 0; background: transparent; color: #086864; line-height: 72rpx; font-size: 26rpx; margin: 0 }
.advice-card button::after { border: 0 }
.advice-card .advice-trigger, .advice-title { font-weight: bold }
.advice-card .advice-page { display: inline-block; margin-left: 16rpx; text-decoration: underline; vertical-align: middle; line-height: 60rpx }
.advice-item { padding-top: 14rpx; border-top: 1px solid #deeeeb; margin-top: 14rpx }
.advice-item .risk { color: #994b08 }
.advice-next, .advice-source { color: #106862 }
.advice-source { margin-right: 10rpx; background: #dff2ed; padding: 3rpx 12rpx; border-radius: 24rpx }
.advice-note { color: #506875; font-size: 24rpx; margin-bottom: 14rpx }
.choices { display: flex; flex-wrap: wrap; gap: 10rpx; margin: 12rpx 0 }
.choices button { flex: 1; min-width: 106rpx; white-space: nowrap; border: 1px solid #bddbd4; border-radius: 12rpx; background: white; color: #165751; font-size: 24rpx }
.choices .chosen { border-color: #14867b; color: #09554f; background: #d8f2eb; font-weight: bold }
.advice-card .submit-rating { color: white; background: #086864; border-radius: 12rpx; margin-bottom: 10rpx }
</style>
