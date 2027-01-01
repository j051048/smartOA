<script setup lang="ts">
import type { DraftFields } from './claim-drafts'
import type { ConfirmationEdit } from '../../shared/teacher-entry'
import { categories, formatAmount } from './reimbursement'
defineProps<{ draft: DraftFields; project?: string; labels: string[]; reviewing: boolean; alerts: number; policy?: string; route?: string; after?: number }>()
const emit = defineEmits<{ edit: [target: ConfirmationEdit] }>()
</script>

<template>
  <section id="draft-confirmation" class="confirm">
    <div class="total">
      <span>{{ categories[draft.category] }} · {{ draft.attachments.length }} 份材料</span>
      <strong>¥ {{ formatAmount(draft.amountCents) }}</strong>
      <button v-if="!draft.repairId" id="confirm-edit-amount" type="button" @click="emit('edit', 'amount')">改金额</button>
    </div>
    <h3>{{ draft.title }}</h3>
    <div class="entry">
      <p>{{ draft.description }}</p>
      <button id="confirm-edit-description" type="button" @click="emit('edit', 'description')">改事由</button>
    </div>
    <div v-if="project" class="entry">
      <p>经费项目 · {{ project }}，提交后占用对应额度。</p>
      <button id="confirm-edit-project" type="button" @click="emit('edit', 'project')">改项目</button>
    </div>
    <div v-if="draft.resubmissionNote" class="entry">
      <p>补正说明 · {{ draft.resubmissionNote }}</p>
      <button id="confirm-edit-note" type="button" @click="emit('edit', 'resubmission-note')">改说明</button>
    </div>
    <ul>
      <li v-for="(file,i) in draft.attachments" :key="file.id" class="entry">
        <span>{{ labels[i] }} · {{ file.name }}</span>
        <button :id="'confirm-edit-file-'+file.id" type="button" :aria-label="'核对材料 '+file.name"
          @click="emit('edit', file.id)">核对</button>
      </li>
    </ul>
    <p v-if="reviewing" class="warn">部分材料还没有预审结果，提交后由财务复核。</p>
    <p v-if="alerts" class="warn">有 {{ alerts }} 项风险提示，请确认已核对。</p>
    <p v-if="policy" class="path">{{ policy }}<span v-if="after != null"> · 预计余额 ¥{{ formatAmount(after) }}</span></p>
    <p v-if="draft.previousId" class="path">保留原单，补件后重新开始审批。</p>
    <p class="path" id="draft-route">{{ route || '提交时按部门、类别和金额匹配审批流程。' }}</p>
  </section>
</template>

<style scoped>
.confirm { max-height:57vh; overflow:auto; color:var(--ink); font-size:14px; line-height:1.65; overflow-wrap:anywhere; }
.total { display:flex; align-items:center; flex-wrap:wrap; gap:4px 10px; padding:12px; background:#e9f6f2; color:#11645c; border-radius:10px; }
.total span { margin-right:auto; }
.total strong { font-size:22px; }
.confirm h3 { margin:14px 0 5px; font-size:16px; }
.confirm p { margin:5px 0; white-space:pre-wrap; }
.confirm ul { margin:10px 0; padding:0; }
.entry { display:flex; align-items:baseline; justify-content:space-between; gap:12px; }
.entry > :first-child { min-width:0; }
.confirm button { border:0; background:none; padding:5px 3px; font:inherit; font-weight:600; color:var(--teal); cursor:pointer; flex:none; }
.confirm button:hover { text-decoration:underline; }
.path { border-top:1px solid #d5e2e1; padding-top:10px; color:#50666a; }
.warn { color:#9a4c05; }
</style>
