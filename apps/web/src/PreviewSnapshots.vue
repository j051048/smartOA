<script setup lang="ts">
import { onMounted, onScopeDispose, ref } from 'vue'
import { ApiError, errorText, request } from './api'
import type { Claim } from './office'
import type { Snapshot } from './material-previews'
import { createReadGuard } from './scoped-read'
import PreviewHistory from './PreviewHistory.vue'

const props = defineProps<{ claim: Claim }>()
const guard = createReadGuard()
const items = ref<Snapshot[]>([])
const error = ref('')
async function load() {
  const ticket = guard.begin()
  error.value = ''
  try {
    const { items: rows } = await request<{ items: Snapshot[] }>('claims/' + props.claim.id + '/material-previews',
      undefined, undefined, ticket.signal)
    if (!guard.accepts(ticket)) return
    if (!rows.every(row => props.claim.attachments.some(f => f.id === row.id)
      && row.history.every(edit => edit.attachmentId === row.id))) throw new ApiError('预审记录与当前材料不符。')
    items.value = rows
  } catch (err) { if (guard.accepts(ticket)) error.value = errorText(err) }
}
onMounted(() => void load())
onScopeDispose(() => guard.cancel())
</script>

<template>
  <section v-if="items.length || error" id="preview-snapshots">
    <strong>提交时的材料预审</strong>
    <p v-if="error" class="error">{{ error }} <button class="action-link" @click="load">重新读取</button></p>
    <template v-else>
      <p>经办人的修正仅供参考。请对照原件独立核实，必要时在财务复核中修正。</p>
      <article v-for="item in items" :key="item.id" :data-preview-snapshot="item.id" :data-reused="String(item.reused)">
        <b>{{ item.name }}</b>
        <span>{{ item.reused ? '已复用原始识别' : '未复用预审结果' }}</span>
        <PreviewHistory v-if="item.history.length" :history="item.history" />
      </article>
    </template>
  </section>
</template>

<style scoped>
#preview-snapshots { font-size: 13px; border-radius: 8px; background: #f1f8f7; padding: 14px; margin: 12px 0; overflow-wrap: anywhere; }
p { margin-top: 4px; }
article { margin-top: 10px; border-top: 1px solid #daebe8; padding-top: 8px; }
span { color: var(--teal); margin-left: 12px; }
</style>
