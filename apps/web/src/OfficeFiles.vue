<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import { Download, Paperclip, X } from '@lucide/vue'
import { ApiError, downloadAttachment, errorText, request } from './api'
import { checkUpload } from './claim-drafts'
import type { OfficeFile } from '../../shared/meeting-tasks'

const props = defineProps<{ label:string; picker?:string }>()
const files = defineModel<OfficeFile[]>({ default: () => [] })
const busy = defineModel<boolean>('busy', { default:false })
const issue = ref(''), fetching = ref(0), uploading = ref(false)
const controller = new AbortController()
onBeforeUnmount(() => controller.abort())

async function attach(event: Event) {
  const input = event.target as HTMLInputElement
  const selected = Array.from(input.files ?? [])
  input.value = ''
  if (!props.picker || !selected.length || busy.value || uploading.value) return
  issue.value = files.value.length + selected.length > 5 ? '最多上传 5 份，请重新选择。' : checkUpload(selected,0)
  if (issue.value) return
  busy.value = uploading.value = true
  const next = [...files.value]
  try {
    for (const file of selected) {
      const body = new FormData()
      body.append('file',file)
      const saved = await request<OfficeFile>('attachments',body,undefined,controller.signal)
      if (controller.signal.aborted) return
      if (!Number.isSafeInteger(saved.id) || saved.id <= 0 || next.some(f => f.id === saved.id))
        throw new ApiError('未能核对附件编号，请重新上传。')
      next.push(saved)
      files.value = [...next]
    }
  } catch (e) { issue.value = errorText(e) }
  finally { busy.value = uploading.value = false }
}
async function download(file: OfficeFile) {
  if (fetching.value) return
  fetching.value = file.id
  issue.value = ''
  try { await downloadAttachment(file.id,file.name) }
  catch (e) { issue.value = errorText(e) }
  finally { fetching.value = 0 }
}
</script>

<template>
  <section v-if="picker || files.length" class="office-files">
    <strong>{{ label }} · {{ files.length }} 份</strong>
    <div v-for="file in files" :key="file.id" class="file-row">
      <button type="button" class="text-link oa-download" :data-file-id="file.id" :disabled="!!fetching" @click="download(file)">
        <Download :size="15"/><span>{{ file.name }}</span>
        <small>{{ fetching===file.id ? '下载中…' : Math.ceil(file.size/1024)+' KB' }}</small>
      </button>
      <button v-if="picker" type="button" class="icon-link" :disabled="busy" :aria-label="'移除 '+file.name"
        @click="files = files.filter(f => f.id!==file.id); issue=''"><X :size="16"/></button>
    </div>
    <div v-if="picker" class="row-actions">
      <label :class="{muted:busy || files.length>=5}">
        <Paperclip :size="15"/>{{ uploading ? '正在上传…' : '添加文件' }}
        <input :id="picker" type="file" multiple accept=".jpg,.jpeg,.png,.pdf" :aria-label="'添加'+label" :disabled="busy || files.length>=5" @change="attach" />
      </label>
      <small>PDF、JPG、PNG · 最多 5 份，每份 ≤ 5 MB</small>
    </div>
    <p v-if="issue" class="error" role="alert">{{ issue }}</p>
  </section>
</template>

<style scoped>
.office-files { display:grid; gap:9px; min-width:0; font-size:14px; }
.file-row { display:flex; align-items:center; gap:6px; padding:5px 9px; border-radius:7px; background:#f1f8f6; }
.oa-download { display:grid; flex:1; min-width:0; grid-template-columns:auto 1fr auto; gap:8px; text-align:left; overflow-wrap:anywhere; }
small { color:var(--muted); font-weight:400; }
label { position:relative; display:inline-flex; align-items:center; gap:5px; color:var(--teal); border:1px dashed #80baba; padding:6px 10px; border-radius:7px; }
label:focus-within { outline:2px solid var(--teal); }
label.muted { opacity:.6; }
input { position:absolute; inset:0; opacity:0; width:100%; height:100%; cursor:pointer; }
</style>
