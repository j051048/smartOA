<script setup lang="ts">
import { Sparkles } from '@lucide/vue'
import { computed, ref, watch } from 'vue'
import ke from '../../miniapp/src/static/desk-ke.png'
import { example, selectedFields, smartFields, type Review, type SentenceFields, type SentenceProps } from '../../miniapp/src/sentence-fill'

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
</script>

<template>
  <section class="sentence" aria-label="一句话填单">
    <div v-if="mode === 'claim'" class="bar">
      <label for="sentence-input">
        <img :src="ke" alt="" width="44" height="44" />
        <span>一句话填单<small>众小科 · 本机识别，按需采纳</small></span>
      </label>
      <button v-if="!text.trim()" id="sentence-example" type="button" class="link" :disabled="disabled" @click="text = exampleText">填入示例</button>
    </div>
    <div v-else class="bar">
      <label for="sentence-input"><Sparkles :size="16" />一句话填单</label>
      <small>本机识别 · 采纳后仍可修改</small>
    </div>
    <div class="entry">
      <textarea id="sentence-input" rows="2" maxlength="400" :disabled="disabled" v-model="text" :placeholder="sample" />
      <button type="button" id="sentence-parse" :disabled="disabled || !text.trim()" @click="parse">识别</button>
    </div>
    <div aria-live="polite">
      <p v-if="review?.hint">{{ review.hint }}</p>
      <p v-if="applied">已填入 {{ applied }} 项，请核对下方表单再提交。</p>
    </div>
    <template v-if="review?.rows.length">
      <div class="bar">
        <small>已填写的字段需手动勾选</small>
        <button type="button" class="link" id="sentence-all" :disabled="disabled" @click="toggleAll">
          {{ count === review.rows.length ? '取消全选' : '全选' }}
        </button>
      </div>
      <label v-for="row in review.rows" :key="row.key" class="choice">
        <input :id="'sentence-' + row.key" type="checkbox" v-model="row.selected" :disabled="disabled" />
        <span><b>{{ row.label }}</b><span>{{ row.before || '未填写' }} → <strong>{{ row.after }}</strong></span>
          <small v-if="mode !== 'claim' || row.source !== row.after">依据 · {{ row.source }}</small>
        </span>
      </label>
      <div class="bar">
        <button type="button" class="link" :disabled="disabled" @click="review = undefined">收起建议</button>
        <button type="button" id="sentence-apply" :disabled="disabled || !count" @click="apply">采纳所选（{{ count }}）</button>
      </div>
    </template>
  </section>
</template>

<style scoped>
.sentence { border:1px solid #c9e4df; border-radius:12px; padding:14px; background:#f4faf9; min-width:0; color:#324957; font-size:13px; line-height:1.5; overflow-wrap:anywhere; }
.bar, .bar label, .entry, .choice { display:flex; align-items:center; gap:8px; }
.bar { justify-content:space-between; flex-wrap:wrap; }
.bar label, strong { color:var(--teal); font-weight:650; }
.bar label { font-size:14px; }
.bar img { object-fit:contain; }
.bar label small { display:block; font-weight:400; }
.entry { margin-top:9px; }
textarea { font:inherit; flex:1; min-width:0; padding:9px 11px; resize:vertical; border-radius:8px; border:1px solid #cededc; }
button { background:var(--teal); color:white; border:0; border-radius:8px; padding:9px 14px; cursor:pointer; font:inherit; font-weight:600; }
button:disabled { opacity:.5; cursor:default; }
button.link { background:none; color:var(--teal); padding:7px 0; }
.choice { align-items:flex-start; padding:9px 0; cursor:pointer; border-top:1px solid #d8e9e7; }
.choice > span { display:grid; gap:2px; min-width:0; }
.choice input[type=checkbox] { flex:none; margin:2px 0; }
small { font-size:12px; color:#526d78; }
p { margin:10px 0 0; }
.choice + .bar { margin-top:6px; }
</style>
