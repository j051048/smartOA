<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { example, selectedFields, smartFields, type Review, type SentenceFields, type SentenceProps } from '@/sentence-fill'

const props = defineProps<SentenceProps>()
const emit = defineEmits<{ apply: [values: SentenceFields] }>()
const text = ref(''), applied = ref(0)
const review = ref<Review>()
const exampleText = computed(() => example(props))
const sample = computed(() => '例如，' + exampleText.value)
const count = computed(() => review.value?.rows.filter(row => row.selected).length || 0)
function parse() {
  if (props.disabled || !text.value.trim()) return
  applied.value = 0
  review.value = smartFields(props, text.value)
}
function toggleAll() {
  if (!review.value || props.disabled) return
  const next = count.value !== review.value.rows.length
  for (const row of review.value.rows) row.selected = next
}
function apply() {
  if (!review.value || props.disabled || !count.value) return
  applied.value = count.value
  emit('apply', selectedFields(review.value.rows))
  review.value = undefined
}
watch(text, () => { review.value = undefined; applied.value = 0 })
// 输入或原表单变化时，旧对照不再允许采纳。
watch(() => JSON.stringify([props.mode, props.current, props.repairLocked, props.meetingMode, props.venues]), () => { review.value = undefined })
function toggle(index: number) {
  const row = review.value?.rows[index]
  if (row && !props.disabled) row.selected = !row.selected
}
</script>

<template>
  <view class="card sentence">
    <view v-if="mode === 'claim'" class="row claim-tools">
      <image class="ke" src="/static/desk-ke.png" mode="aspectFit" />
      <view class="values">
        <view class="heading">一句话填单</view>
        <view class="hint">众小科 · 本机识别，按需采纳</view>
      </view>
      <button v-if="!text.trim()" id="sentence-example" class="link" :disabled="disabled" @tap="text = exampleText">填入示例</button>
    </view>
    <view v-else class="between"><text class="heading">一句话填单</text><text class="hint">本机识别 · 可修改</text></view>
    <view class="row entry">
      <view id="sentence-input">
        <textarea maxlength="400" :disabled="disabled" v-model="text" :placeholder="sample" />
      </view>
      <button id="sentence-parse" hover-class="pressed" :disabled="disabled || !text.trim()" @tap="parse">识别</button>
    </view>
    <view v-if="review?.hint" class="hint tip">{{ review.hint }}</view>
    <view v-if="applied" class="hint tip">已填入 {{ applied }} 项，请核对下方表单再提交。</view>
    <template v-if="review && review.rows.length">
      <view class="between">
        <text class="hint">已填写的字段需手动勾选</text>
        <button class="link" id="sentence-all" :disabled="disabled" @tap="toggleAll">
          {{ count === review.rows.length ? '取消全选' : '全选' }}
        </button>
      </view>
      <button v-for="(item,index) in review.rows" :id="'sentence-' + item.key" :key="item.key"
        class="row choice" :disabled="disabled" hover-class="pressed" @tap="toggle(index)">
        <text class="box" :class="{ active: item.selected }">{{ item.selected ? '✓' : '' }}</text>
        <view class="wrap values">
          <view class="label">{{ item.label }}</view>
          <view>{{ item.before || '未填写' }} → <text class="value">{{ item.after }}</text></view>
          <view v-if="mode !== 'claim' || item.source !== item.after" class="hint">依据 · {{ item.source }}</view>
        </view>
      </button>
      <view class="between tip">
        <button class="link" :disabled="disabled" @tap="review = undefined">收起建议</button>
        <button id="sentence-apply" hover-class="pressed" :disabled="disabled || !count" @tap="apply">采纳所选（{{ count }}）</button>
      </view>
    </template>
  </view>
</template>

<style scoped>
.sentence { border:1px solid var(--line); }
.claim-tools { gap:12rpx; }
.ke { width:88rpx; height:88rpx; flex:none; }
.heading,.value { color:var(--brand); }
.entry { gap:16rpx; margin-top:18rpx; }
#sentence-input { flex:1; min-width:0; background:var(--mist); border-radius:16rpx; padding:16rpx; }
textarea { width:100%; height:110rpx; font-size:26rpx; line-height:1.4; }
#sentence-parse,#sentence-apply { padding:18rpx 24rpx; border-radius:16rpx; background:var(--brand); color:white; font-size:27rpx; text-align:center; font-weight:600; }
.tip { margin-top:15rpx; }
.link { font-size:26rpx; padding:16rpx 0; }
.choice { width:100%; align-items:flex-start; gap:16rpx; border-top:1px solid var(--line); padding:16rpx 0; line-height:1.6; font-size:26rpx; }
.values { flex:1; min-width:0; }
.box { flex:none; width:34rpx; height:34rpx; margin-top:3rpx; text-align:center; line-height:32rpx; border-radius:8rpx; border:1px solid var(--brand); }
.active { background:var(--brand); color:white; }
.value,.label { font-weight:600; }
button[disabled] { opacity:.5; }
</style>
