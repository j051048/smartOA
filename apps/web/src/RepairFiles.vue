<script setup lang="ts">
import { ref, onBeforeUnmount } from 'vue'
import { ElButton, ElDialog, ElMessage } from 'element-plus'
import 'element-plus/es/components/dialog/style/css'
import { Download, Image } from '@lucide/vue'
import { errorText, repairPhoto, downloadAttachment } from './api'
import { createReadGuard } from './scoped-read'
import type { RepairFile } from './repairs'

defineProps<{ files: RepairFile[]; photoTitle?: string }>()
const reads = createReadGuard()
const photo = ref('')
const name = ref('')
const shown = ref(false)
const error = ref('')
const saving = ref(false)
function clear() {
  reads.cancel()
  if (photo.value) URL.revokeObjectURL(photo.value)
  photo.value = ''
}
async function view(file: RepairFile) {
  clear()
  const ticket = reads.begin()
  name.value = file.name
  shown.value = true
  error.value = ''
  try {
    const image = await repairPhoto(file.id, ticket.signal)
    if (reads.accepts(ticket)) photo.value = URL.createObjectURL(image)
  } catch (e) { if (reads.accepts(ticket)) error.value = errorText(e) }
}
async function save(file: RepairFile) {
  if (saving.value) return
  saving.value = true
  try { await downloadAttachment(file.id, file.name) }
  catch (e) { ElMessage.error(errorText(e)) }
  finally { saving.value = false }
}
onBeforeUnmount(clear)
</script>

<template>
  <div v-for="file in files" :key="file.id" class="repair-file">
    <button class="photo" :data-photo="file.id" @click="view(file)">
      <Image :size="17" /><span>{{ file.name }}</span><small>{{ Math.ceil(file.size / 1024) }} KB</small>
    </button>
    <button :disabled="saving" :aria-label="'下载' + file.name" :data-download="file.id" @click="save(file)">
      <Download :size="16" />
    </button>
  </div>
  <ElDialog v-model="shown" :title="photoTitle || '工单照片'" width="min(850px,94%)" align-center append-to-body @closed="clear">
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <img v-else-if="photo" :src="photo" :alt="name" />
    <p v-else>正在读取照片…</p>
    <p class="filename">{{ name }}</p>
    <template #footer><ElButton @click="shown = false">关闭</ElButton></template>
  </ElDialog>
</template>

<style scoped>
.repair-file,button { display:flex; align-items:center; gap:9px; }
.repair-file { margin-top:6px; padding:0 4px; background:#f3f8f7; border-radius:9px; }
button { color:var(--teal); padding:10px; font-size:13px; border-radius:8px; }
button:hover { background:#e5f3ef; }
.photo { flex:1; min-width:0; text-align:left; }
span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
small { white-space:nowrap; margin-left:auto; color:var(--muted); }
img { display:block; max-width:100%; max-height:66vh; object-fit:contain; margin:auto; }
.filename { margin-top:8px; overflow-wrap:anywhere; text-align:center; }
</style>
