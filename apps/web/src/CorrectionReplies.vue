<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { correctionItems, type CorrectionItem } from '../../shared/correction-items'
import { correctionProgress, updateAnswer } from '../../shared/correction-replies'
import type { Claim } from './office'
import type { Material } from './claim-drafts'

const props = defineProps<{ previous: Claim; reason?: string; files: Material[]; note?: string; disabled: boolean }>()
const emit = defineEmits<{
  answer: [note: string]; locate: [item: CorrectionItem]; replace: [id: number]; materials: []
}>()
const split = ref(false)
const items = computed(() => correctionItems(props.previous))
const progress = computed(() => correctionProgress(items.value, props.note ?? '', props.previous.attachments, props.files, split.value))
const other = computed(() => progress.value.legacy ? [] : items.value.filter(item => !item.explicit))
const editor = ref(0)
const text = ref('')
const error = ref('')
function toggle(index: number, reply: string) {
  editor.value = editor.value === index ? 0 : index
  text.value = reply
  error.value = ''
}
function write(event: Event) {
  if (props.disabled || !editor.value) return
  const field = event.target as HTMLTextAreaElement
  try {
    const next = updateAnswer(props.note ?? '', editor.value, field.value)
    error.value = ''
    text.value = field.value
    emit('answer', next)
  } catch (e) {
    error.value = (e as Error).message
    field.value = text.value
  }
}
watch(() => props.note, () => {
  if (!editor.value) return
  const persisted = progress.value.rows.find(item => item.index === editor.value)?.reply
  if (persisted !== text.value.trim().replace(/[\r\n]+/g, ' ')) editor.value = 0
})
</script>

<template>
  <section id="draft-corrections">
    <div class="between">
      <strong>{{ previous.claimNo }} · 第 {{ previous.revision }} 版退回意见</strong>
      <strong v-if="progress.rows.length" id="correction-progress">已回应 {{ progress.answered }}/{{ progress.rows.length }} 项</strong>
    </div>
    <template v-if="progress.rows.length">
      <p>{{ progress.legacy ? '按原文分句，供核对。' : '' }}逐项回复会同步到补正说明，也可在下方统一填写。</p>
      <article v-for="row in progress.rows" :key="row.index" :id="'correction-' + row.index" :class="{ replied: row.reply }">
        <div class="between">
          <b>{{ row.index }}. {{ row.text }}</b>
          <div class="links">
            <button v-if="row.original" :id="'correction-original-' + row.index" type="button" :disabled="disabled" @click="emit('locate', row)">
              {{ row.kept ? '定位原文' : '下载上版原件' }}
            </button>
            <button v-if="row.original && row.kept" :id="'correction-replace-' + row.index" type="button" :disabled="disabled"
              @click="emit('replace', row.original.id)">换件</button>
            <button v-else type="button" :disabled="disabled" @click="emit('materials')">核对材料</button>
            <button type="button" :id="'correction-reply-' + row.index" :disabled="disabled" @click="toggle(row.index, row.reply)">
              {{ editor === row.index ? '收起' : row.reply ? '修改回复' : '写回复' }}
            </button>
          </div>
        </div>
        <p v-if="row.original" class="muted">{{ row.kept ? '' : '已换件或移除 · 上版原件 ' }}{{ row.original.name }}{{ row.pageLabel }}</p>
        <template v-if="editor === row.index">
          <textarea :id="'correction-note-' + row.index" :aria-label="'回复第 ' + row.index + ' 项'" rows="2" maxlength="1000"
            placeholder="已核实或补充的内容" :value="text" :disabled="disabled" @input="write" />
          <p v-if="error" class="error" role="alert">{{ error }}</p>
          <div class="between">
            <span class="muted">补正说明共 {{ note?.length ?? 0 }}/1000 字</span>
            <button type="button" :id="'correction-save-' + row.index" :disabled="disabled || !!error || !text.trim()"
              @click="editor = 0">完成回复</button>
          </div>
        </template>
        <p v-else-if="row.reply" class="reply">已回复 · {{ row.reply }}</p>
      </article>
      <p v-for="comment in other" :key="comment.index">其他意见 · {{ comment.text }}</p>
      <details>
        <summary>查看完整退回意见</summary>
        <p id="draft-reason">{{ reason }}</p>
      </details>
    </template>
    <template v-else>
      <p id="draft-reason">{{ reason || '请核对原单材料。' }}</p>
      <button v-if="progress.legacy" type="button" id="correction-split" :disabled="disabled" @click="split = true">按项回复（选填）</button>
    </template>
  </section>
</template>

<style scoped>
#draft-corrections { overflow-wrap:anywhere; font-size:14px; line-height:1.6; }
.between,.links { display:flex; flex-wrap:wrap; align-items:center; gap:4px 12px; }
.between { justify-content:space-between; }
article { margin-top:8px; border-radius:8px; padding:10px 12px; background:#fff; border-left:3px solid #da902b; color:#243f40; }
article.replied { border-color:#168266; }
p { white-space:pre-wrap; margin:4px 0; }
.muted,.reply { font-size:13px; }
button,summary { color:var(--teal); background:none; cursor:pointer; padding:4px 0; border:0; font-size:13px; font-weight:600; }
summary { width:fit-content; margin-top:5px; }
button:disabled { cursor:not-allowed; opacity:.55; }
.reply,#correction-progress { color:#086352; }
textarea { width:100%; font:inherit; border:1px solid var(--line); border-radius:8px; resize:vertical; margin-top:6px; padding:8px 10px; }
</style>
