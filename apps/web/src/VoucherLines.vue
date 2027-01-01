<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Plus, ScanLine } from '@lucide/vue'
import { appendLine, editCell, lineEdited, lineGroups, lineSummary, toggleLine, type Editable } from '../../shared/voucher-lines'
import type { DocumentReview } from './finance-review'
import type { layout } from './voucher'

const props = defineProps<{
  fields: Editable[]; doc: DocumentReview; model: ReturnType<typeof layout>; header: Record<string, string>
  prefix: 'voucher' | 'preview'; active?: string; disabled: boolean
}>()
const emit = defineEmits<{ update: [fields: Editable[]]; locate: [key: string] }>()
const root = ref<HTMLElement>()
const invoice = computed(() => props.doc.kind === 'invoice')
const page=ref(0)
const size=12
const located=computed(()=>new Set(props.model.marks.map(m=>m.key)))
const rows = computed(() => lineGroups(props.fields).map((cells, index) => {
  const key = 'line-' + index
  return { cells, index, key, source: props.doc.lines[index], mark: located.value.has(key) }
}))
const pages=computed(()=>Math.ceil(rows.value.length/size))
const shown=computed(()=>rows.value.slice(page.value*size,(page.value+1)*size))
watch(pages,n=>page.value=Math.max(0,Math.min(page.value,n-1)))
watch(()=>props.active,key=>{
  const index=Number(key?.match(/^line-(\d+)/)?.[1])
  if(Number.isInteger(index) && index<rows.value.length)page.value=Math.floor(index/size)
},{immediate:true})
const summary = computed(() => lineSummary(props.fields, invoice.value,
  (invoice.value ? props.header.netCents : props.header.totalCents) ?? '', props.header.taxCents ?? ''))
const missing=computed(()=>rows.value.find(r=>!r.cells[0].deleted && r.cells.some(lineEdited) &&
  r.cells.some(c=>!c.text.trim() && (c.field==='name' || (c.field==='amountCents' && (c.added||c.derived))))))
async function resume() {
  const row=missing.value
  if(!row) return
  page.value=Math.floor(row.index/size)
  await nextTick()
  const field=row.cells[0].text.trim()?'amountCents':'name'
  root.value?.querySelector<HTMLInputElement>('#'+props.prefix+'-'+row.key+'-'+field)?.focus()
}
async function add() {
  if (props.disabled || rows.value.length >= 500) return
  const index = rows.value.length
  page.value=Math.floor(index/size)
  emit('update', appendLine(props.fields, invoice.value))
  await nextTick()
  root.value?.querySelector<HTMLInputElement>('#' + props.prefix + '-line-' + index + '-name')?.focus()
}
function input(f: Editable, event: Event) {
  if (!props.disabled) emit('update', editCell(props.fields, f, (event.target as HTMLInputElement).value))
}
</script>

<template>
  <section ref="root" class="editor">
    <div class="bar">
      <strong>商品与服务明细</strong>
      <button type="button" :id="prefix + '-add-line'" :disabled="disabled || rows.length >= 500" @click="add">
        <Plus :size="15" />新增明细
      </button>
    </div>
    <p class="hint">数量和单价自动算出行金额，{{ invoice ? '税率自动算出税额，' : '' }}可按原件修正。票面合计单独核对。</p>
    <button type="button" class="action-link" v-if="missing" :disabled="disabled" @click="resume">补齐第 {{missing.index+1}} 项的品名或金额 ↘</button>
    <nav v-if="pages>1" class="bar" aria-label="票据明细分页">
      <button type="button" :disabled="!page" @click="page--">上一组</button>
      <label>明细
        <select v-model.number="page" aria-label="跳转明细">
          <option v-for="n in pages" :value="n-1" :key="n">{{(n-1)*size+1}}–{{Math.min(rows.length,n*size)}}</option>
        </select> 共 {{rows.length}} 项
      </label>
      <button type="button" :disabled="page+1>=pages" @click="page++">下一组</button>
    </nav>
    <div v-for="row in shown" :key="row.index" class="edit-row" :class="{ focused: active === row.key }">
      <div class="bar">
        <button v-if="row.mark" type="button" :data-locate="row.key"
          :data-preview-locate="prefix === 'preview' ? row.key : undefined" @click="emit('locate', row.key)">
          <ScanLine :size="14" />第 {{ row.index + 1 }} 项 · 第 {{ row.source.page }} 页原文
        </button>
        <b v-else>第 {{ row.index + 1 }} 项{{ row.cells[0].manual ? ' · 人工补录' : '' }}</b>
        <button type="button" :id="prefix + '-delete-line-' + row.index" :disabled="disabled"
          :class="{ remove: !row.cells[0].deleted }" @click="emit('update', toggleLine(fields, row.index))">
          {{ row.cells[0].deleted ? '恢复明细' : row.cells[0].added ? '取消新增' : '删除明细' }}
        </button>
      </div>
      <p v-if="row.cells[0].deleted" class="hint">已标记删除 · {{ row.cells[0].initial }}，保存后生效</p>
      <template v-else>
        <div class="line-inputs">
          <label v-for="(f,j) in row.cells" :key="f.id">
            {{ f.label }}<small v-if="f.derived"> · 自动计算</small>
            <input :id="prefix + '-' + row.key + '-' + f.field" :value="f.text" :disabled="disabled" maxlength="120"
              :data-preview-field="prefix === 'preview' ? row.key + '-' + f.field : undefined"
              :aria-label="'第 ' + (row.index + 1) + ' 项' + f.label" :inputmode="f.field === 'name' ? 'text' : 'decimal'"
              :class="{ modified: f.initial !== f.text }" :placeholder="f.field === 'name' ? '请按原件填写品名' : '待核对'"
              @input="input(f,$event)" />
            <small v-if="!f.added && f.initial !== f.text">修正前 {{ f.initial || '未填写' }}</small>
            <small v-if="model.lines[row.index]?.[j]?.original">初始识别 {{ model.lines[row.index][j].original }}</small>
          </label>
        </div>
        <p v-if="!row.cells[0].manual" class="hint">{{ row.source.evidence }}</p>
      </template>
    </div>
    <p aria-live="polite" class="summary" :class="{ warning: summary.warning }">{{ summary.label }}</p>
    <button v-if="rows.length > 1" type="button" :disabled="disabled || rows.length >= 500" @click="add">
      <Plus :size="15" />继续补录
    </button>
    <p v-if="rows.length >= 500" class="hint">每张票据最多 500 行。可先保存删除，再补录。</p>
  </section>
</template>

<style scoped>
.editor { margin: 12px 0; font-size: 13px; }
.bar, button { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.bar { justify-content: space-between; }
button { color: var(--teal); padding: 6px 0; font-size: inherit; }
.remove { color: #a33d32; }
.hint, small { color: var(--muted); font-size: 12px; margin: 4px 0; overflow-wrap: anywhere; }
.edit-row { padding: 10px 8px; margin: 8px 0; border-top: 1px solid var(--line); }
.focused { background: #e2f5f0; border-radius: 6px; }
.line-inputs { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; margin: 6px 0; }
.line-inputs label:first-child, .line-inputs label:nth-child(4) { grid-column: 1/-1; }
input { width: 100%; padding: 8px; border: 1px solid #c9d9d7; border-radius: 6px; display: block; font: inherit; margin: 4px 0; }
input.modified { background: #fff8ee; border-color: #d99d48; }
.summary { color: #106966; font-weight: 600; padding: 10px; line-height: 1.6; background: #e7f6f4; border-radius: 6px; }
.warning { color: #87470b; background: #fff5e5; }
</style>
