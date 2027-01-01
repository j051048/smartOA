<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { request, errorText } from './api'
import { categories, formatAmount, type Category } from './reimbursement'

const props = defineProps<{ claimId: number }>()
const labels = { kept: '保留', replaced: '替换', added: '新增', removed: '移除', reclassified: '改类' }
type Summary = { title: string; description: string; category: Category; amountCents: number; ruleVersion: number }
type Revision = {
  revision: number; note: string; reason: string
  before: Summary | null; after: Summary
  files: { change: keyof typeof labels; before: string | null; after: string | null }[]
}
function compare(a: Summary, b: Summary) {
  return [
    ['报账类别', categories[a.category], categories[b.category]],
    ['报账金额', '¥ ' + formatAmount(a.amountCents), '¥ ' + formatAmount(b.amountCents)],
    ['报账标题', a.title, b.title],
    ['报账事由', a.description, b.description],
    ['材料制度', 'V' + a.ruleVersion, 'V' + b.ruleVersion],
  ].filter(([,from,to]) => from !== to)
}
const error = ref('')
const rows = ref<Revision[]>()
const controller = new AbortController()
async function load() {
  error.value = ''
  try {
    const data = await request<{ items: Revision[] }>('claims/' + props.claimId + '/resubmissions', undefined, undefined, controller.signal)
    rows.value = data.items
  } catch (e) { if (!controller.signal.aborted) error.value = errorText(e) }
}
onMounted(load)
onBeforeUnmount(() => controller.abort())
</script>

<template>
  <section class="revisions">
    <h3>退回补正与版本对照</h3>
    <p v-if="error" class="error" role="alert">{{ error }} <button class="text-link" @click="load">重新加载</button></p>
    <p v-else-if="!rows">正在读取补正记录…</p>
    <details v-for="(row,i) in rows" :key="row.revision" :open="!i" :data-resubmission="row.revision">
      <summary>第 {{ row.revision - 1 }} 版 → 第 {{ row.revision }} 版</summary>
      <p><b>退回意见</b>{{ row.reason }}</p>
      <p><b>补正说明</b>{{ row.note || '本次未填写' }}</p>
      <div v-if="row.before" class="diff">
        <div><strong>对照项</strong><strong>退回前</strong><strong>重提后</strong></div>
        <div v-for="[label,left,right] in compare(row.before, row.after)" :key="label" class="delta">
          <strong>{{ label }}</strong><span>{{ left }}</span><span>{{ right }}</span>
        </div>
        <div v-for="(file,j) in row.files" :key="j" :class="{delta:file.change!=='kept'}">
          <strong :class="{ same: file.change === 'kept' }">{{ labels[file.change] }}</strong>
          <span>{{ file.before || '—' }}</span><span>{{ file.after || '—' }}</span>
        </div>
      </div>
      <small v-if="row.before">表单仅列出有变化的字段，材料按原件和类别对照。</small>
      <small v-else>上一版不在当前查阅范围内，已隐藏历史字段和附件对照。</small>
    </details>
  </section>
</template>

<style scoped>
.revisions { margin-top: 16px; padding: 16px; background: #f2f8f7; border: 1px solid #d8e8e5; border-radius: 10px; }
.revisions h3 { margin: 0 0 8px; }
.revisions p, .diff span { overflow-wrap: anywhere; white-space: pre-wrap; }
.revisions p { margin: 6px 0; }
.revisions b { margin-right: 12px; }
summary { padding: 7px 0; cursor: pointer; font-weight: 600; color: #00675c; }
small, .same { color: var(--muted); }
.diff { margin: 12px 0 6px; border: 1px solid #dce6e4; background: white; border-radius: 6px; }
.diff div { display: grid; grid-template-columns: 65px repeat(2,minmax(0,1fr)); gap: 12px; padding: 10px; font-size: 13px; }
.diff div:first-child { color: #13584d; background: #e2f2ee; }
.diff div + div { border-top: 1px solid #e1edeb; }
.diff .delta { background:#fffbf3; border-left:3px solid #d1842e }
.diff .delta span:last-child { color:#075b51; font-weight:600 }
.diff span:first-of-type { color: #536968; }
</style>
