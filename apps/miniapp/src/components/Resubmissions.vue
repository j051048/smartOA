<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { errorText, getResubmissions } from '@/api'
import { categories, formatCents } from '@/domain'
import type { Resubmission } from '@/office'

const props = defineProps<{ claimId: number }>()
const items = ref<Resubmission[]>()
const error = ref('')
const all = ref(false)
const labels = { kept: '保留', replaced: '替换', added: '新增', removed: '移除', reclassified: '改类' }
const category = Object.fromEntries(categories.map(c => [c.code, c.label]))
const shown = computed(() => (all.value ? items.value : items.value?.slice(0, 1))?.map(item => {
  const prev = item.before, next = item.after
  const fields = prev ? [
    ['类型', category[prev.category], category[next.category]],
    ['金额', '¥' + formatCents(prev.amountCents), '¥' + formatCents(next.amountCents)],
    ['报账标题', prev.title, next.title], ['报账事由', prev.description, next.description],
    ['制度', 'V' + prev.ruleVersion, 'V' + next.ruleVersion],
  ].filter(([,a,b]) => a !== b) : []
  return {
    id: item.revision, reason: item.reason, note: item.note, allowed: !!prev,
    rows: [...fields, ...item.files.map(f => [labels[f.change], f.before || '—', f.after || '—'])],
  }
}))

async function load() {
  error.value = ''
  try { items.value = (await getResubmissions(props.claimId)).items }
  catch (e) { error.value = errorText(e) }
}
onMounted(load)
</script>

<template>
  <view class="card">
    <view class="heading">退回补正与版本对照</view>
    <view v-if="error" class="error">{{ error }} <button class="link" @tap="load">重新加载</button></view>
    <view v-else-if="!items" class="hint">正在读取补正记录…</view>
    <view v-for="item in shown" :key="item.id" class="revision">
      <view class="link">第 {{ item.id - 1 }} 版 → 第 {{ item.id }} 版</view>
      <view class="notice warning wrap">退回意见　{{ item.reason }}</view>
      <view class="notice wrap">补正说明　{{ item.note || '本次未填写' }}</view>
      <view v-if="item.allowed">
        <view class="comparison hint"><text>对照项</text><text>退回前</text><text>重提后</text></view>
        <view v-for="(row,index) in item.rows" :key="index" class="comparison">
          <text>{{ row[0] }}</text><text class="wrap">{{ row[1] }}</text><text class="wrap">{{ row[2] }}</text>
        </view>
      </view>
      <view v-else class="hint">上一版不在本次查阅范围内，已隐藏历史字段和附件对照。</view>
    </view>
    <button v-if="items && items.length > 1" class="link" @tap="all = !all">{{ all ? '收起较早记录' : '查看更多补正记录' }}</button>
  </view>
</template>

<style scoped>
.revision { margin: 20rpx 0; }
.comparison { display: grid; grid-template-columns: 90rpx repeat(2,minmax(0,1fr)); gap: 16rpx; padding: 16rpx 0; border-bottom: 1px solid var(--line); font-size: 25rpx; line-height: 1.5; }
.comparison text { white-space: pre-wrap; word-break: break-all; }
</style>
