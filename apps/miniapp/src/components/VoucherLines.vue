<script setup lang="ts">
import { computed, ref } from 'vue'
import { appendLine, editCell, lineEdited, lineGroups, lineSummary, toggleLine, type Editable } from '../../../shared/voucher-lines'

const props = defineProps<{ fields: Editable[]; invoice: boolean; prefix: 'preview' | 'voucher'; disabled: boolean }>()
const emit = defineEmits<{ update: [fields: Editable[]] }>()
const start = ref(0)
const chunk = 10
const groups = computed(() => lineGroups(props.fields))
const visible = computed(() => groups.value.slice(start.value, start.value + chunk))
const header = (key: string) => props.fields.find(f => f.lineIndex == null && f.field === key)?.text ?? ''
const summary = computed(() => lineSummary(props.fields, props.invoice,
  header(props.invoice ? 'netCents' : 'totalCents'), header('taxCents')))
const missing=computed(()=>groups.value.findIndex(row=>!row[0].deleted && row.some(lineEdited) &&
  row.some(c=>!c.text.trim() && (c.field==='name' || (c.field==='amountCents' && (c.added||c.derived))))))
const target=ref('')
function resume() {
  const index=missing.value
  if(index<0) return
  start.value=Math.floor(index/chunk)*chunk
  const row=groups.value[index]
  target.value=row.find(f=>f.field===(row[0].text.trim()?'amountCents':'name'))?.id||''
}
function add() {
  if (props.disabled || groups.value.length >= 500) return
  start.value = Math.floor(groups.value.length / chunk) * chunk
  emit('update', appendLine(props.fields, props.invoice))
}
function toggle(f: Editable) {
  if (props.disabled || f.lineIndex == null) return
  if (f.added && start.value && visible.value.length === 1) start.value -= chunk
  emit('update', toggleLine(props.fields, f.lineIndex))
}
function input(f: Editable, event: Event) {
  if (!props.disabled) emit('update', editCell(props.fields, f, (event as CustomEvent<{ value: string }>).detail.value))
}
</script>

<template>
  <view class="editor">
    <view class="between">
      <text class="title">商品与服务明细</text>
      <button :id="prefix + '-add-line'" class="tap link" :disabled="disabled || groups.length >= 500" @tap="add">＋ 新增明细</button>
    </view>
    <view class="hint">按数量和单价计算行金额{{ invoice ? '，按税率计算税额' : '' }}，可按原件修改。票面合计请单独核对。</view>
    <button class="tap link" v-if="missing>=0" :disabled="disabled" @tap="resume">补齐第 {{missing+1}} 项的品名或金额 ↘</button>
    <view v-if="groups.length > chunk" class="between">
      <button class="tap link" :disabled="!start" @tap="start -= chunk">上一组</button>
      <text class="hint">{{ start + 1 }}–{{ start + visible.length }} / {{ groups.length }} 项</text>
      <button class="tap link" :disabled="start + chunk >= groups.length" @tap="start += chunk">下一组</button>
    </view>
    <view v-for="(row,i) in visible" :key="start + i" class="entry">
      <view class="between">
        <text class="title">第 {{ start + i + 1 }} 项{{ row[0].manual ? ' · 人工补录' : '' }}</text>
        <button :id="prefix + '-delete-line-' + (start + i)" class="tap link" :class="{ remove: !row[0].deleted }"
          :disabled="disabled" @tap="toggle(row[0])">
          {{ row[0].deleted ? '恢复明细' : row[0].added ? '取消新增' : '删除明细' }}
        </button>
      </view>
      <view v-if="row[0].deleted" class="hint wrap">已标记删除 · {{ row[0].initial }}，保存后生效</view>
      <view v-else class="cells">
        <label v-for="f in row" :key="f.id" class="field cell" :class="{ wide: f.field === 'name' || f.field === 'amountCents' }">
          {{ f.label }}<text v-if="f.derived" class="hint"> · 自动计算</text>
          <input :id="prefix + '-' + f.id" :value="f.text" :disabled="disabled" :focus="target===f.id" @blur="target=''" :aria-label="'第'+(start+i+1)+'项'+f.label" :maxlength="120"
            :placeholder="f.field === 'name' ? '请按原件填写品名' : '待核对'" @input="input(f,$event)" />
          <view v-if="!f.added && f.initial !== f.text" class="hint wrap">原值 {{ f.initial || '未填写' }}</view>
        </label>
      </view>
    </view>
    <view class="summary wrap" :class="{ warning: summary.warning }">{{ summary.label }}</view>
    <button v-if="groups.length > 1" class="tap link" :disabled="disabled || groups.length >= 500" @tap="add">＋ 继续补录</button>
    <view v-if="groups.length >= 500" class="hint">每张票据最多 500 行。可先保存删除，再补录。</view>
  </view>
</template>

<style scoped>
.editor, .entry { margin-top: 20rpx; padding-top: 8rpx; border-top: 1px solid var(--line); }
.title { font-weight: 650; font-size: 27rpx; }
.tap { padding: 18rpx 0; }
.remove { color: #a33d32; }
.cells { display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); column-gap: 20rpx; }
.cell { font-size: 25rpx; margin-top: 12rpx; min-width: 0; }
.cell input { font-size: 27rpx; }
.wide { grid-column: 1/-1; }
.summary { font-size: 25rpx; font-weight: 600; background: var(--mist); color: var(--brand); padding: 16rpx; margin-top: 16rpx; border-radius: 12rpx; }
.summary.warning { background: #fff1d5; color: #87500d; }
</style>
