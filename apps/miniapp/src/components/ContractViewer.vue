<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import { contractBanner } from '../../../shared/approval-brief'
import { download, downloadContractPage, downloadMaterialPage, errorText } from '@/api'
import { pageMarks, riskLevels, type ContractDocument } from '@/contracts'

const props = defineProps<{
  claimId: number; doc: ContractDocument; initial: { page: number; code?: string; line?: number }
  previewTaskId?: number; voucher?: boolean; brief?: boolean; banner?: string
}>()
defineEmits<{ close: [] }>()
const page = ref(props.initial.page)
const marks = computed(() => pageMarks(props.doc, page.value))
const index = ref(marks.value.findIndex(m => m.finding.code === props.initial.code && m.evidence.line === props.initial.line))
const current = computed(() => marks.value[index.value])
const headline = computed(() => {
  const entries = props.doc.analysis?.findings || []
  if (props.banner || props.voucher || props.brief) return {
    text: props.banner || '请与票据原件核对',
    tone: entries.some(f => f.level === 'high') ? 'high' : 'manual',
  }
  return contractBanner(entries)
})
function chooseMark(i: number) {
  const group = marks.value.filter(m => m.evidence.line === marks.value[i].evidence.line)
  const pos = group.indexOf(current.value)
  index.value = pos < 0 ? i : marks.value.indexOf(group[(pos + 1) % group.length])
}
const path = ref('')
const error = ref('')
const enlarged = ref(false)
const anchor = ref('')
const loaded = ref(false)
let request = 0

function release(url: string) {
  // #ifdef H5
  if (url) URL.revokeObjectURL(url)
  // #endif
}
async function showPage() {
  const key = ++request
  release(path.value)
  path.value = anchor.value = error.value = ''
  loaded.value = enlarged.value = false
  try {
    const url = props.previewTaskId
      ? await downloadMaterialPage(props.previewTaskId, page.value)
      : props.brief || props.voucher
        ? await download('/claims/' + props.claimId + (props.brief ? '/brief/receipts/' : '/review/') + props.doc.id + '/pages/' + page.value)
        : await downloadContractPage(props.claimId, props.doc.id, page.value)
    if (key !== request) release(url)
    else path.value = url
  } catch (e) {
    if (key === request) error.value = errorText(e)
  }
}
watch(page, () => {
  index.value = -1
  void showPage()
})
watch([loaded, index, enlarged], async () => {
  anchor.value = ''
  await nextTick()
  if (loaded.value && current.value) anchor.value = 'evidence-' + index.value
})
onUnmounted(() => { request++; release(path.value) })
void showPage()
</script>

<template>
  <view class="contract-viewer preview-surface" role="dialog" aria-label="原文与标注">
    <view class="between tools">
      <button :disabled="page <= 1" @tap="page--">上一页</button>
      <text>{{ page }} / {{ doc.pages }} 页</text>
      <button :disabled="page >= doc.pages" @tap="page++">下一页</button>
      <button :disabled="!loaded" @tap="enlarged = !enlarged">{{ enlarged ? '还原' : '放大' }}</button>
      <button @tap="$emit('close')">关闭</button>
    </view>
    <view class="risk-headline wrap" :class="headline.tone">{{ headline.text }}</view>
    <scroll-view class="canvas" scroll-x scroll-y :scroll-into-view="anchor">
      <view v-if="error" class="empty">{{ error }}<button class="retry" @tap="showPage">重新加载</button></view>
      <view v-else-if="!path" class="empty" role="status"><view class="busy-ring" aria-hidden="true" />正在加载原文…</view>
      <view v-else class="paper" :class="{ enlarged }">
        <image class="page" mode="widthFix" :src="path" @load="loaded = true" @error="error = '无法显示该页，请重试。'" />
        <template v-if="loaded">
          <button v-for="(mark, i) in marks" :id="'evidence-' + i" :key="i" class="region"
            :style="mark.style" :class="[mark.finding.level, { active: index === i }]"
            :aria-label="mark.finding.title + '，第 ' + mark.evidence.line + ' 行'" @tap="chooseMark(i)" />
        </template>
      </view>
    </scroll-view>
    <view class="caption">
      <view class="between">
        <text v-if="current" class="wrap">{{ banner || voucher || brief ? (current.finding.level === 'high' ? '预警' : '原文') : riskLevels[current.finding.level] }} · {{ current.finding.title }}</text>
        <text v-else>{{ marks.length ? '点选标注查看说明' : '本页暂无标注' }}</text>
        <button v-if="marks.length > 1" class="link" @tap="index = (index + 1) % marks.length">
          {{ current ? '下一处 ' + (index + 1) + '/' + marks.length : '查看 ' + marks.length + ' 处标注' }}
        </button>
      </view>
      <scroll-view v-if="current" :key="page + '-' + index" scroll-y class="explanation">
        <view class="wrap quote">第 {{ page }} 页第 {{ current.evidence.line }} 行 · {{ current.evidence.text }}</view>
        <view class="wrap">{{ current.finding.reason }}</view>
        <view class="hint wrap">{{ current.finding.suggestion }}</view>
      </scroll-view>
    </view>
  </view>
</template>

<style scoped>
.contract-viewer { position: fixed; z-index: 2000; top: 0; right: 0; bottom: 0; left: 0; display: flex; flex-direction: column; background: #103741; color: white; }
/* #ifdef H5 */
.contract-viewer {
  padding: var(--window-top, 44px) env(safe-area-inset-right) 0 env(safe-area-inset-left);
  max-width: 440px; margin: 0 auto; overscroll-behavior: contain;
}
/* #endif */
.tools { padding: 0 14rpx; font-size: 26rpx; }
.tools button { padding: 24rpx 14rpx; }
.tools button[disabled] { color: #afc3c7; }
.risk-headline { padding: 16rpx 26rpx; font-size: 26rpx; font-weight: 650; line-height: 1.45; background: #486273; }
.risk-headline.high { background: #ac2a39; }
.risk-headline.medium { background: #a64a0a; }
.risk-headline.low { background: #195ba2; }
.canvas { flex: 1; height: 0; min-height: 0; background: #294954; }
.paper { position: relative; width: 100%; }
.paper.enlarged { width: 200%; }
.page { display: block; width: 100%; }
.region { position: absolute; padding: 0; border: 1px solid currentColor; border-radius: 0; color: #175fb8; background: rgba(37,117,238,.12); }
.region.high { color: #c61e31; background: rgba(246,71,59,.15); }
.region.medium { color: #b07b00; background: rgba(246,193,15,.21); }
.region.active { z-index: 1; box-shadow: 0 0 0 2px currentColor, 0 0 0 4px white; }
.caption { padding: 18rpx 28rpx calc(18rpx + env(safe-area-inset-bottom)); background: white; color: var(--ink); }
.caption .between { font-weight: 650; gap: 20rpx; }
.caption button { flex-shrink: 0; padding: 10rpx 0; font-size: 26rpx; }
.explanation { height: 21vh; margin-top: 12rpx; font-size: 26rpx; }
.quote { padding: 12rpx 16rpx; margin-bottom: 12rpx; background: var(--mist); }
.retry { margin-top: 24rpx; text-align: center; }
</style>
