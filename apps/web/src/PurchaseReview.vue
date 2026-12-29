<script setup lang="ts">
import { ref } from 'vue'
import { FileText, Download } from '@lucide/vue'
import type { PurchaseFile, PurchaseReview } from '../../shared/purchases'
import { downloadAttachment, errorText } from './api'
import { ElMessage } from 'element-plus'
const props=defineProps<{file:PurchaseFile;review?:PurchaseReview|null}>()
const busy=ref(false)
async function download(){
  if (busy.value) return
  busy.value=true
  try { await downloadAttachment(props.file.id,props.file.name) }
  catch(e) { ElMessage.error(errorText(e)) }
  finally { busy.value=false }
}
</script>

<template>
  <button type="button" class="purchase-file" :disabled="busy" @click="download">
    <FileText :size="15"/>{{file.name}}<Download :size="14"/>
  </button>
  <div class="recognition" v-if="review" :data-review-state="review.state">
    <strong v-if="review.state==='running'">正在识别原件，请稍候…</strong>
    <strong v-else-if="review.state==='failed'" class="warn">自动识别未完成，请下载原件人工核实。</strong>
    <strong v-else>识别与核对提示</strong>
    <p v-for="(v,i) in review.lines" :key="i">{{ v }}</p>
    <p v-for="(v,i) in review.issues" :key="'issue'+i" class="warn">{{ v }}</p>
  </div>
</template>

<style scoped>
.purchase-file { display:inline-flex; gap:7px; align-items:center; margin:6px 0; padding:6px 10px; border-radius:8px; background:#edf6fa; color:#25628b; font-size:13px; text-align:left; overflow-wrap:anywhere; }
.purchase-file svg { flex:none; }
.recognition { background:#f4f8f7; padding:14px; font-size:13px; line-height:1.7; border-radius:10px; margin-top:5px; }
.recognition p { margin-top:7px; white-space:pre-wrap; }
.warn { color:#9d4b15; }
</style>
