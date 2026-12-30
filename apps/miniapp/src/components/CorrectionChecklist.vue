<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { correctionItems, type CorrectionItem } from '@/correction-items'
import { correctionProgress, updateAnswer } from '@/correction-replies'
import type { Attachment, Claim } from '@/office'

const props = defineProps<{
  previous: Claim; opinion: string; files: Attachment[]; note: string; disabled: boolean; compact: boolean
}>()
const emit = defineEmits<{
  answer: [text: string]; locate: [item: CorrectionItem]; replace: [id: number]; materials: []
}>()
const items = computed(() => correctionItems(props.previous))
const expandLegacy = ref(false)
const expanded = ref(false)
const progress = computed(() => correctionProgress(items.value, props.note, props.previous.attachments, props.files, expandLegacy.value))
const editor = ref(0)
const text = ref('')
const problem = ref('')
const showOpinion = ref(false)
const suggestions = computed(() => items.value.filter(item => !item.explicit && (!progress.value.legacy || !progress.value.rows.length)))
watch(() => props.compact, () => { expanded.value = false; editor.value = 0 })

function edit(index: number, reply: string) {
  editor.value = editor.value === index ? 0 : index
  text.value = reply
  problem.value = ''
}
function save() {
  if (!editor.value || props.disabled || problem.value) return
  editor.value = 0
}
// Keep typed replies in the form's existing autosave and conflict handling, even before leaving the field.
function typeAnswer(event: Event) {
  if (!editor.value || props.disabled) return
  const value = (event as CustomEvent<{ value: string }>).detail.value
  try {
    const next = updateAnswer(props.note, editor.value, value)
    problem.value = ''
    text.value = value
    emit('answer', next)
  } catch (error) {
    problem.value = (error as Error).message
    return text.value
  }
}
watch(() => props.note, () => {
  if (!editor.value) return
  const reply = progress.value.rows.find(row => row.index === editor.value)?.reply || ''
  if (reply !== text.value.trim().replace(/[\r\n]+/g, ' ')) {
    editor.value = 0
    problem.value = ''
  }
})
</script>

<template>
  <view id="claim-corrections">
    <view class="between">
      <text class="heading">退回补正</text>
      <text v-if="progress.rows.length" id="correction-progress" class="state progress">
        已回应 {{ progress.answered }}/{{ progress.rows.length }} 项
      </text>
      <button v-if="compact" id="correction-expand" class="link" @tap="expanded = !expanded">{{ expanded ? '收起' : '查看要求' }}</button>
    </view>
    <view v-show="!compact || expanded">
    <template v-if="progress.rows.length">
      <view class="hint tip">{{ progress.legacy ? '按原文分句，仅供核对。' : '' }}逐项回复会同步到补正说明，也可在第二步统一填写。</view>
      <view v-for="item in progress.rows" :id="'correction-' + item.index" :key="item.index" class="issue" :class="{ answered: item.reply }">
        <view class="wrap title">{{ item.index }}. {{ item.text }}</view>
        <view v-if="item.original" class="hint tip wrap">
          {{ item.kept ? '' : '上版原件，当前已换件或移除 · ' }}{{ item.original.name }}{{ item.pageLabel }}
        </view>
        <view v-else-if="item.attachmentId" class="hint tip">上版材料未找到，请对照退回原文核查。</view>
        <view v-if="item.reply && editor !== item.index" class="wrap reply">已回复 · {{ item.reply }}</view>
        <view class="row actions-row">
          <button v-if="item.original" :id="'correction-original-' + item.index" class="link"
            :disabled="disabled" @tap="emit('locate', item)">{{ item.kept ? '定位原文' : '查看上版原件' }}</button>
          <button v-if="item.original && item.kept" :id="'correction-replace-' + item.index" class="link"
            :disabled="disabled" @tap="emit('replace', item.original.id)">换件</button>
          <button v-else class="link" :disabled="disabled" @tap="emit('materials')">核对材料</button>
          <button :id="'correction-reply-' + item.index" class="link respond"
            :disabled="disabled" @tap="edit(item.index, item.reply)">
            {{ editor === item.index ? '收起' : item.reply ? '修改回复' : '写回复' }}
          </button>
        </view>
        <view v-if="editor === item.index" :id="'correction-note-' + item.index">
          <textarea :value="text" :disabled="disabled" :maxlength="1000" placeholder="本项已核实或补充的内容" @input="typeAnswer" />
          <view v-if="problem" class="error">{{ problem }}</view>
          <view class="between">
            <text class="hint">补正说明共 {{ note.length }} / 1000 字</text>
            <button :id="'correction-save-' + item.index" class="link" :disabled="disabled || !text.trim() || !!problem" @tap="save">完成回复</button>
          </view>
        </view>
      </view>
      <button class="link" @tap="showOpinion = !showOpinion">{{ showOpinion ? '收起退回原文' : '查看完整退回意见' }}</button>
    </template>
    <view v-if="!progress.rows.length || showOpinion" id="claim-rejection" class="notice warning wrap">{{ opinion }}</view>
    <view v-if="suggestions.length" class="hint tip">
      <button v-if="progress.legacy" class="link" id="correction-split" @tap="expandLegacy = true">按项回复（选填） ›</button>
      <view v-else>其他意见，供核对</view>
      <view v-for="(item, i) in suggestions" :key="item.index" class="wrap">
        <text v-if="!progress.legacy || item.attachmentId">{{ i + 1 }}. {{ item.text }}</text>
        <button v-if="item.attachmentId" :id="'correction-original-' + item.index" class="link"
          :disabled="disabled" @tap="emit('locate', item)">核对相关原件 ›</button>
      </view>
    </view>
    </view>
  </view>
</template>

<style scoped>
.progress, .reply { color: #086352; }
.progress { background: #e4f6ef; }
.tip, .reply { margin-top: 10rpx; }
.issue { background: #fff7ea; border-left: 5rpx solid #d78837; border-radius: 12rpx; margin-top: 16rpx; padding: 18rpx 20rpx 2rpx; font-size: 28rpx; }
.issue.answered { background: #eef9f5; border-color: #178572; }
.title { font-weight: 600; }
.actions-row { gap: 28rpx; flex-wrap: wrap; }
.link { font-size: 27rpx; padding: 20rpx 0; }
.respond { margin-left: auto; font-weight: 650; }
textarea { width: 100%; box-sizing: border-box; height: 136rpx; background: #fff; border: 1px solid var(--line); border-radius: 12rpx; font-size: 28rpx; padding: 14rpx; }
</style>
