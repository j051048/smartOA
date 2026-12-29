<script setup lang="ts">
import type { DraftFields } from './claim-drafts'
import { categories, formatAmount } from './reimbursement'
defineProps<{ draft: DraftFields; project?: string; labels: string[]; reviewing: boolean; alerts: number }>()
</script>

<template>
  <section id="draft-confirmation" class="confirm">
    <div class="total">
      <span>{{ categories[draft.category] }} · {{ draft.attachments.length }} 份材料</span>
      <strong>¥ {{ formatAmount(draft.amountCents) }}</strong>
    </div>
    <h3>{{ draft.title }}</h3>
    <p>{{ draft.description }}</p>
    <p v-if="project">经费项目 · {{ project }}，提交后占用对应额度。</p>
    <p v-if="draft.resubmissionNote">补正说明 · {{ draft.resubmissionNote }}</p>
    <ul><li v-for="(file,i) in draft.attachments" :key="file.id">{{ labels[i] }} · {{ file.name }}</li></ul>
    <p v-if="reviewing" class="warn">部分材料还没有预审结果，提交后由财务复核。</p>
    <p v-if="alerts" class="warn">有 {{ alerts }} 项风险提示，请确认已核对。</p>
    <p class="path">{{ draft.previousId ? '保留原单，补件后重新开始审批。' : '提交后将送交部门负责人审批。' }}</p>
  </section>
</template>

<style scoped>
.confirm { max-height:57vh; overflow:auto; color:var(--ink); font-size:14px; line-height:1.65; overflow-wrap:anywhere; }
.total { display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; padding:14px; background:#e9f6f2; color:#11645c; border-radius:10px; }
.total strong { font-size:22px; }
.confirm h3 { margin:14px 0 5px; font-size:16px; }
.confirm p { margin:5px 0; white-space:pre-wrap; }
.confirm ul { list-style:disc; margin:12px 0; padding:0 0 0 18px; }
.path { border-top:1px solid #d5e2e1; padding-top:10px; color:#50666a; }
.warn { color:#9a4c05; }
</style>
