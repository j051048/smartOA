<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ListPlus } from '@lucide/vue'
import { returnHints, type ReturnHint } from './review-tools'
import type { Result } from './finance-review'
import type { ContractDoc } from './contract-review'
import type { Claim } from './office'
import {
  positions, returnOpinion, type Position,
} from '../../shared/correction-items'

type Row = { file: number; position?: Position; text: string }
const props = defineProps<{
  claim: Claim; disabled: boolean; opinion: string; finance?: Result; contracts?: { documents: ContractDoc[] }
}>()
const emit = defineEmits<{ change: [value: { text: string; active: boolean; editing: boolean }] }>()
const items = ref<Row[]>([])
const editing = ref<number>()
const selected = ref(0)
const point = ref<Position>()
const content = ref('')
const points = computed(() => positions(props.claim.attachments[selected.value - 1]?.id, props.finance, props.contracts))
const chosen = computed(() => points.value.findIndex(p => p.page === point.value?.page && p.line === point.value.line))
const changed = computed(() => !!point.value && chosen.value < 0)
const combined = computed(() => returnOpinion(items.value, props.opinion))
const proposed = computed(() => {
  const rows = items.value.slice()
  if (editing.value !== undefined) rows[editing.value] = {
    file: selected.value, position: point.value, text: content.value.trim(),
  }
  return rows
})
const length = computed(() => returnOpinion(proposed.value, props.opinion).length)
watch([combined, editing], () => {
  emit('change', { text: combined.value, active: !!items.value.length, editing: editing.value !== undefined })
}, { immediate: true, flush: 'sync' })

function edit(i: number) {
  if (props.disabled) return
  const row = items.value[i]
  content.value = row?.text || ''
  selected.value = row?.file || 0
  point.value = row?.position
  editing.value = i
}
const hints = computed(()=>returnHints(props.claim.attachments,props.finance,props.contracts))
function applyHint(hint: ReturnHint) {
  if(props.disabled || editing.value!==undefined) return
  edit(items.value.length)
  selected.value=hint.file
  point.value=hint.position
  content.value=hint.text
}
function chooseHint(event:Event){
  const target=event.target as HTMLSelectElement
  const hint=target.value && hints.value[Number(target.value)]
  if(hint) applyHint(hint)
}
function choose(event: Event) {
  point.value = points.value[Number((event.target as HTMLSelectElement).value)]
}
function save() {
  if (props.disabled || editing.value === undefined || !content.value.trim() || changed.value || length.value > 500) return
  items.value = proposed.value
  editing.value = undefined
}
</script>

<template>
  <section id="return-items" aria-label="退回补正要求">
    <div v-for="(row,i) in items" :key="i" class="item">
      <div>
        <b>补正 {{ i + 1 }}</b>
        <span v-if="row.file"> · {{ claim.attachments[row.file - 1].name }}</span>
        <span v-if="row.position"> · 第 {{ row.position.page }} 页第 {{ row.position.line }} 行</span>
        <div>{{ row.text }}</div>
      </div>
      <div v-if="editing === undefined" class="links">
        <button type="button" class="action-link" :disabled="disabled" @click="edit(i)">修改</button>
        <button type="button" class="action-link" :disabled="disabled" @click="items.splice(i, 1)">移除</button>
      </div>
    </div>
    <div v-if="editing === undefined && hints.length" class="suggestions">
      <span>按问题补正</span>
      <select aria-label="选择补正模板" :disabled="disabled" @change="chooseHint">
        <option value="">选择问题并关联原文</option>
        <option v-for="(row,i) in hints" :key="i" :value="i">{{ row.title }}{{ row.file?' · 材料 '+row.file:'' }}{{ row.position?' · '+row.position.label:'' }}</option>
      </select>
    </div>
    <button v-if="editing === undefined" id="return-item-add" type="button" class="action-link"
      :disabled="disabled" @click="edit(items.length)"><ListPlus :size="17" /> 添加补正要求</button>
    <fieldset v-else :disabled="disabled" class="return-edit">
      <div class="pair">
        <label>关联材料
          <select id="return-file" v-model.number="selected" @change="point = undefined">
            <option :value="0">整单要求</option>
            <option v-for="(f,i) in claim.attachments" :key="f.id" :value="i+1">{{ i+1 }} · {{ f.name }}</option>
          </select>
        </label>
        <label v-if="selected">原文位置
          <select id="return-point" :value="changed ? -2 : chosen" @change="choose">
            <option v-if="changed" disabled :value="-2">请重新选择</option>
            <option :value="-1">整份原件</option>
            <option v-for="(p,i) in points" :key="p.page+'-'+p.line" :value="i">第 {{ p.page }} 页第 {{ p.line }} 行 · {{ p.label }}</option>
          </select>
        </label>
      </div>
      <p v-if="changed" class="error">证据位置已变化，请重新选择原文位置或材料。</p>
      <p v-else-if="selected && !points.length">暂无可标注的行，退回时将关联整份原件。</p>
      <textarea v-model="content" id="return-item-text" aria-label="补正要求" maxlength="300" rows="2"
        placeholder="写明需要核对或补充的内容，例如请核实签收数量"></textarea>
      <div class="links">
        <button type="button" class="action-link" @click="editing = undefined">取消</button>
        <button type="button" id="return-item-save" :disabled="!content.trim() || changed || length > 500" @click="save">确定这项要求</button>
      </div>
    </fieldset>
    <p v-if="items.length || editing !== undefined" :class="{ error: length > 500 }" role="status">
      {{ length > 500 ? '请精简审批意见或补正要求' : '保留要求时仅可退回，教师可在手机或电脑逐项回复' }} · 合计 {{ length }}/500 字
    </p>
  </section>
</template>

<style scoped>
#return-items { font-size: 13px; margin: 6px 0; line-height: 1.6; }
#return-items .links, .item { display:flex; flex-wrap:wrap; align-items:center; gap:12px; }
.links { justify-content:flex-end; }
#return-items .item { padding:10px 12px; justify-content:space-between; background:#fff6e6; border-radius:8px; margin-bottom:6px; overflow-wrap:anywhere; }
.item span, #return-items p:not(.error) { color:var(--muted); }
.return-edit { min-width:0; border:1px solid #d3e4e1; border-radius:10px; padding:12px; background:#f6fbfa; }
.pair { display:flex; flex-wrap:wrap; gap:10px; }
.pair label { display:grid; gap:3px; flex:1 1 220px; min-width:0; }
.suggestions { margin:8px 0; display:flex; gap:8px; align-items:center; flex-wrap:wrap }
.suggestions select { max-width:100%; color:var(--teal); padding:6px; border:1px solid var(--line); border-radius:6px }
.return-edit select,.return-edit textarea { min-width:0; width:100%; font:inherit; font-weight:400; background:white; color:inherit; padding:8px; border:1px solid var(--line); border-radius:6px; }
#return-item-text { margin:8px 0; height:68px; resize:vertical; }
#return-item-save { padding:7px 12px; background:var(--teal); color:white; border-radius:7px; }
#return-items button:disabled { opacity:.5; cursor:not-allowed; }
</style>
