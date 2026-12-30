<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ElButton, ElDrawer } from 'element-plus'
import { categories, formatAmount, quantityText, toCents, type Category } from './reimbursement'
import { applications, batchRows, categoryKeys, policyBatch, presets, type BatchEdit, type BatchFilter, type Editor } from './policies'

const props = defineProps<{ editor: Editor; category: Category }>()
const emit = defineEmits<{ apply: [draft: Editor, count: number]; close: [] }>()
const scope = ref<Category | 'all'>(props.category)
const status = ref<BatchFilter>('all')
const selected = ref<string[]>([])
const edit = reactive<BatchEdit>({ operation: props.editor.formal ? 'confirm' : 'set', code: 'invoice', min: 1, max: 8 })
const rows = computed(() => batchRows(props.editor, scope.value, status.value))
const materials = computed(() => {
  const names = new Map(Object.entries(presets))
  for (const { band } of batchRows(props.editor, 'all', 'all'))
    for (const m of band.materials) if (m.code.trim()) names.set(m.code.trim(), m.label)
  return names
})
const setting = computed(() => edit.operation === 'set')
const application = computed(() => props.editor.formal && applications.includes(edit.code))
const action = computed(() => ({ confirm: '核定', pending: '改为待核定', set: '调整材料', remove: '移除材料' })[edit.operation])
const candidate = computed(() => policyBatch(props.editor, selected.value, edit))
const all = computed(() => !!rows.value.length && selected.value.length === rows.value.length)
function toggleAll() {
  selected.value = all.value ? [] : rows.value.map(row => row.id)
}
watch([scope, status, () => props.editor], () => { selected.value = [] }, { flush: 'sync' })
watch(() => edit.code, code => {
  edit.min = 1
  edit.max = code === 'invoice' ? 8 : 1
})
function apply() {
  const result = candidate.value
  if (result.draft) emit('apply', result.draft, result.changed.length)
}
</script>

<template>
  <ElDrawer title="批量配置与核定" size="min(780px, 100%)" :model-value="true" :close-on-click-modal="false"
    @close="emit('close')">
    <div id="batch-editor" class="editor">
      <div class="scope">
        <label>报账类别
          <select id="batch-category" v-model="scope">
            <option value="all">全部类别</option>
            <option v-for="key in categoryKeys" :key="key" :value="key">{{ categories[key] }}</option>
          </select>
        </label>
        <label v-if="editor.formal">核定状态
          <select id="batch-status" v-model="status">
            <option value="all">全部状态</option><option value="pending">待核定</option><option value="confirmed">已核定</option>
          </select>
        </label>
        <label>批量操作
          <select id="batch-operation" v-model="edit.operation">
            <option v-if="editor.formal" value="confirm">核定已复核档位</option>
            <option v-if="editor.formal" value="pending">改为待核定</option>
            <option value="set">添加材料或调整份数</option>
            <option value="remove">移除指定材料</option>
          </select>
        </label>
      </div>
      <div v-if="setting || edit.operation === 'remove'" class="settings">
        <label>指定材料
          <select id="batch-material" v-model="edit.code">
            <option v-for="[code, label] in materials" :key="code" :value="code">{{ label }}</option>
          </select>
        </label>
        <template v-if="setting">
          <label>最少（份）<input id="batch-min" v-model.number="edit.min" :disabled="application" type="number" min="0" max="8" /></label>
          <label>最多（份）<input id="batch-max" v-model.number="edit.max" :disabled="application" type="number" min="1" max="8" /></label>
        </template>
        <p v-if="application && setting" class="warn">每档限一份事前申请单。所选版本会替换该档原有的其他版本。</p>
      </div>
      <label class="all">
        <input id="batch-select" type="checkbox" :checked="all" :indeterminate="!!selected.length && !all"
          :disabled="!rows.length" @change="toggleAll" />
        全选筛选结果（{{ selected.length }}/{{ rows.length }}）
        <small>切换筛选会清空选择</small>
      </label>
      <p v-if="!rows.length">当前筛选没有分档。</p>
      <label v-for="row in rows" :key="row.id" class="batch-item" :class="{ chosen: selected.includes(row.id) }">
        <input v-model="selected" type="checkbox" class="batch-choice" :value="row.id" />
        <span>
          <b>{{ categories[row.category] }} · 第 {{ row.index + 1 }} 档</b>
          <span class="range">{{ row.from ? formatAmount(row.from) : '待确认' }} 至 {{ toCents(row.band.upper) ? formatAmount(toCents(row.band.upper)!) : '待确认' }} 元</span>
          <small><span v-for="(m, i) in row.band.materials" :key="i">{{ m.label }} {{ quantityText(m) }}</span></small>
        </span>
        <span v-if="editor.formal" class="tag" :class="{ amber: !row.band.confirmed }">
          {{ row.band.confirmed ? '已核定' : '待核定' }}
        </span>
      </label>
    </div>
    <template #footer>
      <div class="actions">
        <p v-if="candidate.error" :class="selected.length ? 'error' : 'hint'" role="status">{{ candidate.error }}</p>
        <p v-else>
          已选 {{ selected.length }} 档，将修改 {{ candidate.changed?.length }} 档。仅更新草稿。
          <span v-if="edit.operation === 'confirm'">核定前请核对金额范围和全部材料。</span>
          <span v-else-if="editor.formal" class="warn">变更档位需重新核定。</span>
        </p>
        <div>
          <ElButton @click="emit('close')">取消</ElButton>
          <ElButton id="batch-apply" type="primary" :disabled="!candidate.draft" @click="apply">确认{{ action }}</ElButton>
        </div>
      </div>
    </template>
  </ElDrawer>
</template>

<style scoped>
.editor { gap: 10px; }
.scope, .settings { display: flex; flex-wrap: wrap; gap: 10px; }
.scope label, .settings label { display: grid; gap: 5px; font-size: 13px; flex: 1 1 115px; min-width: 0; }
.scope label:last-child, .settings label:first-child { flex: 2 1 180px; }
.settings p { flex-basis: 100%; }
.editor label.all { display: flex; align-items: center; flex-wrap: wrap; font-size: 14px; margin: 12px 0 4px; }
.all small { margin-left: auto; color: var(--muted); font-weight: normal; }
.editor label.batch-item { display: grid; grid-template-columns: 16px minmax(0, 1fr) auto; align-items: start; gap: 10px;
  font-size: 14px; font-weight: 400; padding: 12px; border: 1px solid var(--line); border-radius: 8px; cursor: pointer; }
.batch-item.chosen { background: #eff9f6; border-color: #84beb2; }
.batch-item small { display: block; margin-top: 5px; color: var(--muted); font-size: 13px; line-height: 1.8; overflow-wrap: anywhere; }
.batch-item small span { display: inline-block; margin-right: 12px; }
.batch-item input { margin-top: 3px; }
.range { display: inline-block; margin-left: 10px; }
.actions { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px; }
.actions p { flex: 1 1 280px; font-size: 13px; text-align: left; }
@media (max-width: 540px) {
  .range { display: block; margin: 4px 0 0; font-size: 13px; }
  .batch-item .tag { font-size: 12px; }
}
</style>
