<script setup lang="ts">
import { computed, ref, type Component } from 'vue'
import { ElButton, ElMessageBox } from 'element-plus'
import { Check, Circle, Clock3, Minus, UserRoundPlus, X } from '@lucide/vue'
import { flowGroups, signRequest, type Signer, type SignRequest } from '../../shared/claim-flow'
import { errorText, request } from './api'
import { approvalPath } from './reimbursement'
import type { Claim } from './office'

const stateIcons = { approved: Check, pending: Clock3, rejected: X, waiting: Circle, closed: Minus } as Record<string, Component>
const props = defineProps<{ claim: Claim; editable: boolean; disabled: boolean }>()
const emit = defineEmits<{ add: [body: SignRequest]; editing: [active: boolean] }>()
const groups = computed(() => flowGroups(props.claim, approvalPath))
const open = ref(false)
const loading = ref(false)
const error = ref('')
const selected = ref(0)
const candidates = ref<Signer[]>([])
const reason = ref('')
const body = computed(() => signRequest(props.claim, selected.value, reason.value))
async function start() {
  if (!props.editable || props.disabled || open.value) return
  open.value = true
  emit('editing', true)
  error.value = reason.value = ''
  selected.value = 0
  candidates.value = []
  loading.value = true
  try {
    const result = await request<{ items: Signer[] }>('claims/' + props.claim.id + '/signers')
    candidates.value = result.items
  } catch (e) { error.value = errorText(e) }
  finally { loading.value = false }
}
function cancel() {
  open.value = false
  emit('editing', false)
}
async function submit() {
  const payload = body.value
  const person = candidates.value.find(p => p.id === payload?.userId)
  if (!props.editable || props.disabled || !open.value || !payload || !person) return
  const confirmed = await ElMessageBox.confirm(
    '请' + person.unitName + '的' + person.name + '参加本环节审批。你仍需签署，所有人同意后才能流转，任一人退回即退回整单。',
    '确认加签？', { confirmButtonText: '确认加签', cancelButtonText: '取消', type: 'info' },
  ).catch(() => false)
  if (confirmed && open.value && payload === body.value && !props.disabled) emit('add', payload)
}
</script>

<template>
  <section v-if="groups.length" id="claim-flow">
    <header>
      <h3>审批进度</h3>
      <span>{{ claim.flow?.ruleName }}<template v-if="claim.flow?.ruleVersion"> · V{{ claim.flow.ruleVersion }}</template></span>
      <ElButton v-if="editable && !open" id="claim-add-signer" :disabled="disabled" @click="start">
        <UserRoundPlus :size="15" />加签
      </ElButton>
    </header>
    <ol>
      <li v-for="group in groups" :key="group.stage" :class="group.state">
        <span class="state-watermark" :class="group.state" aria-hidden="true">
          <component :is="stateIcons[group.state]" :size="38" />
        </span>
        <span class="state-badge" :class="group.state" aria-hidden="true">
          <component :is="stateIcons[group.state]" :size="14" />
        </span>
        <div><b>{{ group.name }}</b><small v-if="group.progress">{{ group.progress }}</small></div>
        <div v-for="(member, index) in group.members" :key="index" class="member">
          <span>{{ member.name }}<small v-if="group.members.length > 1">{{ member.role }}</small></span>
          <strong :class="member.state">
            <span class="state-icon" :class="member.state" aria-hidden="true">
              <component :is="stateIcons[member.state]" :size="13" />
            </span>{{ member.status }}
          </strong>
          <p v-if="member.reason">加签原因　{{ member.reason }}</p>
        </div>
      </li>
    </ol>
    <div v-if="open && editable" class="add editor">
      <b>加签 · {{ approvalPath[claim.stage - 1] }}</b>
      <p>加签后你仍需审批。本环节所有人同意后才能流转。如有临时代理，实际办理人见审批进度。</p>
      <p v-if="loading" role="status">正在读取同岗位人员…</p>
      <p v-else-if="error" class="error" role="alert">{{ error }}</p>
      <p v-else-if="!candidates.length" role="status">当前环节暂无符合条件的加签人。</p>
      <template v-else>
        <label>加签人
          <select id="claim-signer" v-model="selected" :disabled="disabled">
            <option :value="0" disabled>请选择同岗位人员</option>
            <option v-for="user in candidates" :key="user.id" :value="user.id">{{ user.name }} · {{ user.unitName }}（{{ user.id }}）</option>
          </select>
        </label>
        <label>加签原因
          <textarea id="claim-sign-reason" v-model="reason" rows="2" maxlength="200" :disabled="disabled"
            placeholder="请说明需要共同核对的事项，最多 200 字" />
        </label>
      </template>
      <div class="row-actions">
        <ElButton v-if="candidates.length" id="claim-sign-submit" type="primary" :disabled="disabled || !body" @click="submit">发起加签</ElButton>
        <ElButton :disabled="disabled || loading" @click="cancel">取消</ElButton>
      </div>
    </div>
  </section>
</template>

<style scoped>
#claim-flow { margin: 20px 0; }
header { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; margin-bottom: 12px; }
#claim-flow h3 { margin: 0; }
header span { flex: 1; min-width: 70px; color: var(--muted); font-size: 13px; }
ol { list-style: none; display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,195px),1fr)); gap: 8px; padding: 0; }
li { position: relative; overflow: hidden; min-height: 82px; background: #f5f8fa; border-top: 3px solid #dce5eb; border-radius: 7px; padding: 10px 52px 10px 12px; font-size: 14px; }
li > div { position: relative; z-index: 1; }
li.approved { border-color: #25947d; }
li.pending { border-color: #377dc6; background: #eef6ff; }
li.rejected { border-color: #c56037; }
small, strong, .member p { color: var(--muted); font-weight: 400; font-size: 12px; }
small { margin-left: 7px; }
.member { display: grid; grid-template-columns: minmax(0,1fr) auto; gap: 3px 5px; align-items: center; margin-top: 5px; }
.member p { grid-column: 1/-1; white-space: pre-wrap; }
strong { display: inline-flex; align-items: center; gap: 3px; white-space: nowrap; }
strong.approved .state-icon { color: #1e8f76; }
strong.pending .state-icon { color: #377dc6; }
strong.rejected .state-icon { color: #c25a32; }
strong.waiting .state-icon, strong.closed .state-icon { color: #8295a3; }
.state-icon { display: inline-flex; flex-shrink: 0; }
.state-badge { position: absolute; top: 10px; right: 10px; z-index: 2; display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; border-radius: 50%; color: #fff; box-shadow: 0 1px 2px rgba(16,56,67,.12); }
.state-badge :deep(svg) { width: 14px; height: 14px; stroke-width: 2.4; }
.state-badge.approved { background: #1e8f76; }
.state-badge.pending { background: #377dc6; }
.state-badge.rejected { background: #c25a32; }
.state-badge.waiting { background: #94a5b1; }
.state-badge.closed { background: #7d8e9b; }
.state-watermark { position: absolute; top: 35px; right: 9px; z-index: 0; display: inline-flex; width: 38px; height: 38px; opacity: .16; pointer-events: none; }
.state-watermark :deep(svg) { width: 38px; height: 38px; stroke-width: 1.8; }
.state-watermark.approved { color: #1e8f76; }
.state-watermark.pending { color: #377dc6; }
.state-watermark.rejected { color: #c25a32; }
.state-watermark.waiting, .state-watermark.closed { color: #8295a3; }
strong.pending { color: #245995; }
strong.approved { color: #006357; }
strong.rejected { color: #a2421e; }
.add { padding: 14px; background: #f2f8f7; border-radius: 8px; display: grid; gap: 10px; margin-top: 10px; }
.add label, .add select { min-width: 0; width: 100%; }
.add textarea { width: 100%; min-width: 0; resize: vertical; border: 1px solid var(--line); border-radius: 6px; padding: 10px; font: inherit; font-weight: 400; }
</style>
