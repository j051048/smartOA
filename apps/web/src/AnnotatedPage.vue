<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from '@lucide/vue'
import { boxStyle, levels, usePageImage, type Evidence, type PageReader } from './contract-review'

export type Mark = {
  key: string
  e: Evidence
  finding: { code: string; title: string; level: keyof typeof levels }
}
const props = defineProps<{
  banner?: { text: string; tone: string }; receipt?: boolean; readFrozenPage?: PageReader
  claimId?: number; previewTask?: number; fileId: number; pages: number; active: string; items: Mark[]; voucher?: boolean; joint?: boolean
}>()
const mode = props.joint ? 'joint' : props.voucher ? 'voucher' : 'contract'
const label = { joint: '材料', voucher: '票据', contract: '合同' }[mode]
const action = props.readFrozenPage ? '查看归档原文' : mode === 'contract' ? '查看说明和建议' : '核对提取字段'
const emit = defineEmits<{ select: [key: string] }>()
const { url, failure, show } = usePageImage(props.claimId ?? 0, props.fileId,
  props.readFrozenPage ?? (props.previewTask !== undefined ? { previewTask: props.previewTask } : props.receipt ? 'receipt' : props.joint ? 'joint' : props.voucher))
// A cross-document jump can mount this viewer directly on page two or later.
const page = ref(props.items.find(m => m.key === props.active)?.e.page ?? 1)
const zoom = ref(100)
const pane = ref<HTMLElement>()
const viewer = ref<HTMLElement>()
const marks = computed(() => props.items.filter(m => m.e.page === page.value))
const selected = computed(() => marks.value.find(m => m.key === props.active))

function center() {
  const node = pane.value
  if (!node) return
  const box = selected.value?.e.box
  node.scrollLeft = box ? node.scrollWidth * (box[0] + box[2]) / 2 - node.clientWidth / 2 : 0
  node.scrollTop = box ? node.scrollHeight * (box[1] + box[3]) / 2 - node.clientHeight / 2 : 0
}
function locate(number: number) {
  page.value = number
  nextTick(() => {
    center()
    viewer.value?.scrollIntoView({ block: 'nearest' })
  })
}
function changePage(delta: number) {
  emit('select', '')
  page.value += delta
}
// 同一原文行可能对应多种风险或字段。复用行框时，反复点击可逐项查看。
function selectLine(line: number, key: string) {
  const entries = marks.value.filter(mark => mark.e.line === line)
  const current = entries.findIndex(mark => mark.key === props.active)
  emit('select', current < 0 ? key : entries[(current + 1) % entries.length].key)
}
watch(page, n => void show(n), { immediate: true })
watch(zoom, center, { flush: 'post' })
defineExpose({ locate })
</script>

<template>
  <aside ref="viewer" :aria-label="label + '原文与标注'" class="viewer">
    <div v-if="banner" class="risk-headline" :class="banner.tone" role="status">{{ banner.text }}</div>
    <div class="tools">
      <div>
        <button class="icon-link" :aria-label="'上一页' + label" :disabled="page <= 1" @click="changePage(-1)"><ChevronLeft /></button>
        <span aria-live="polite">第 {{ page }} / {{ pages }} 页</span>
        <button class="icon-link" :aria-label="'下一页' + label" :disabled="page >= pages" @click="changePage(1)"><ChevronRight /></button>
      </div>
      <div>
        <button class="icon-link" :aria-label="'缩小' + label" :disabled="zoom <= 100" @click="zoom -= 25"><ZoomOut /></button>
        <button class="scale" aria-label="适应页宽" @click="zoom = 100">{{ zoom }}%</button>
        <button class="icon-link" :aria-label="'放大' + label" :disabled="zoom >= 300" @click="zoom += 25"><ZoomIn /></button>
      </div>
    </div>
    <div ref="pane" class="page-scroll" tabindex="0" aria-label="原件预览">
      <div v-if="failure" role="alert" class="error">
        {{ failure }} 请下载原件核对。
        <button class="action-link" @click="show(page)">重新读取</button>
      </div>
      <div v-else-if="url" class="document-page" :class="mode + '-page'" :style="{ width: zoom + '%' }" :data-page="page">
        <img :key="url" :src="url" :alt="label + '原文第 ' + page + ' 页'" @load="center" @error="failure = '页面无法显示。'" />
        <button v-for="{ e, key, finding } in marks" :key="key" class="annotation" :class="[finding.level, mode + '-highlight']"
          :data-code="finding.code" :data-mark-key="key" :aria-pressed="key === active" :style="boxStyle(e.box)"
          :aria-label="finding.title + '，第 ' + e.line + ' 行，' + action"
          :title="finding.title + ' · ' + e.text" @click="selectLine(e.line, key)">
          <span>{{ mode !== 'contract' ? ({ high: '警', medium: '核', low: '文', manual: '核' })[finding.level] : levels[finding.level].slice(0, 1) }}</span>
        </button>
      </div>
      <p v-else role="status">正在读取{{ label }}页…</p>
    </div>
    <p v-if="selected" class="caption" aria-live="polite">
      <strong>{{ selected.finding.title }}</strong> · 第 {{ selected.e.line }} 行
      <span v-if="readFrozenPage"> · {{ selected.e.text }}</span>
      <button v-else class="action-link" @click="emit('select', active)">{{ action }}</button>
      <span v-if="marks.filter(m => m.e.line === selected?.e.line).length > 1"> · 再点标注切换同一行的{{ mode === 'contract' ? '风险' : '字段' }}</span>
    </p>
    <p v-else class="caption">{{ !marks.length ? '本页无定位标注，请对照原件人工核验。' : readFrozenPage ? '点击标注框查看归档时的原文。' : mode === 'contract' ? '点击标注框查看对应风险、原文和建议。' : '点击标注框查看对应的字段或明细。' }}</p>
  </aside>
</template>

<style scoped>
.risk-headline { padding: 11px 14px; font-weight: 650; color: white; background: #486273; line-height: 1.5; }
.risk-headline.high { background: #ab2737; }
.risk-headline.medium { background: #a54809; }
.risk-headline.low { background: #18599d; }
.viewer {
  position: sticky; top: 0; align-self: start; border: 1px solid var(--line); border-radius: 8px;
  overflow: hidden; background: white; font-variant-numeric: tabular-nums;
}
.tools, .tools div { display: flex; justify-content: space-between; align-items: center; }
.tools { padding: 5px; flex-wrap: wrap; }
.scale { min-width: 42px; }
.page-scroll {
  max-height: min(68dvh, 820px); min-height: 140px; overflow: auto; background: #e6edef;
  border-block: 1px solid var(--line);
}
.page-scroll > p, .page-scroll > .error { padding: 24px 16px; }
.document-page { position: relative; }
.document-page img { display: block; width: 100%; }
.annotation {
  --ink: #2366a3;
  position: absolute; outline: 1px solid var(--ink); background: color-mix(in srgb, var(--ink) 9%, transparent);
  color: var(--ink); text-align: left;
}
.annotation span {
  position: absolute; top: 50%; transform: translate(-100%, -50%); left: -2px;
  font-size: 10px; color: white; background: var(--ink); padding: 0 2px;
}
.annotation.manual { --ink: #566577; }
.annotation.medium { --ink: #ad6602; z-index: 1; }
.annotation.high { --ink: #c2342e; z-index: 2; }
.annotation:is(:hover, :focus-visible, [aria-pressed=true]) {
  outline: 2px solid var(--ink); outline-offset: 1px; z-index: 3;
  background: color-mix(in srgb, var(--ink) 22%, transparent);
}
.caption { padding: 9px 12px; }
.caption .action-link { padding: 0 2px; }
@media (max-width: 840px) {
  .viewer { position: static; }
  .tools, .scale { font-size: 12px; }
  .icon-link { padding: 6px; }
}
</style>
