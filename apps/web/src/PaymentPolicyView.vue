<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref } from 'vue'
import { ElButton, ElMessage, ElMessageBox } from 'element-plus'
import { Banknote, RefreshCw } from '@lucide/vue'
import { ApiError, errorText, request } from './api'
import { paymentModes, policyBody, policyIssue, type PaymentPolicy, type PolicyDraft } from './payments'

const saved = ref<PaymentPolicy>()
const draft = ref<PolicyDraft>()
const busy = ref(false)
const stale = ref(false)
const failure = ref('')
const changed = computed(() => saved.value?.mode !== draft.value?.mode || saved.value?.cashierId !== draft.value?.cashierId)
const issue = computed(() => saved.value && draft.value && policyIssue(draft.value, saved.value.cashiers))
const cashier = computed(() => saved.value?.cashiers.find(c => c.id === draft.value?.cashierId))
let active = true
onScopeDispose(() => { active = false })

async function canLeave() {
  return !busy.value && (!changed.value || !!await ElMessageBox.confirm('未保存的付款设置将丢失。', '放弃修改？',
    { confirmButtonText: '放弃修改', cancelButtonText: '继续修改' }).catch(() => false))
}
defineExpose({ canLeave })

async function sync(save = false) {
  if (busy.value) return
  const body = save && saved.value && draft.value ? policyBody(saved.value, draft.value) : undefined
  if (save && (!body || !changed.value || stale.value)) return
  if (!save && !await canLeave()) return
  busy.value = true
  try {
    if (body) {
      const who = cashier.value ? cashier.value.name + ' · #' + cashier.value.id : ''
      const message = body.mode === 'simple'
        ? '符合条件的新归档单将自动交给 ' + who + '，免去付款二次审批。'
        : '新归档单须由财务组批、校领导审批。' + (who ? '默认预选出纳 ' + who + '。' : '组批时手动选择出纳。')
      if (!await ElMessageBox.confirm(message + '已有批次保持原流程。', '启用' + paymentModes[body.mode] + '？',
        { confirmButtonText: '确认保存', cancelButtonText: '继续修改' }).catch(() => false) || !active) return
    }
    failure.value = ''
    const result = await request<PaymentPolicy>('admin/payment-policy', body, body ? 'PUT' : undefined)
    if (!active) return
    if (!Object.hasOwn(paymentModes, result.mode) || result.secondaryApproval !== (result.mode === 'strict')
        || !Number.isSafeInteger(result.version) || !Array.isArray(result.cashiers)) {
      throw Error('未能确认付款设置，请重新加载。')
    }
    saved.value = result
    draft.value = { mode: result.mode, cashierId: result.cashierId }
    stale.value = false
    if (body) ElMessage.success('已更新付款设置')
  } catch (err) {
    stale.value = !save || !(err instanceof ApiError) || err.disconnected || err.status === 409 || err.status === 403
    failure.value = errorText(err) + (stale.value && saved.value ? ' 请刷新后核对当前设置。' : '')
  } finally { busy.value = false }
}
onMounted(() => sync())
</script>

<template>
  <section class="panel payment-policy">
    <header>
      <h2><Banknote :size="19" />付款二次审批</h2>
      <span v-if="saved" class="tag">当前{{ paymentModes[saved.mode] }} · V{{ saved.version }}</span>
      <button class="text-link" :disabled="busy" @click="sync()"><RefreshCw :size="15" />刷新</button>
    </header>
    <p v-if="failure" role="alert" class="error">{{ failure }}</p>
    <p v-if="!saved && busy" role="status">正在读取付款设置…</p>
    <form v-if="saved && draft" @submit.prevent="sync(true)">
      <fieldset :disabled="busy || stale">
        <legend>选择报账归档后的付款流程</legend>
        <div class="modes">
          <label v-for="(name, key) in paymentModes" :key="key" :class="{ selected: draft.mode === key }">
            <input v-model="draft.mode" type="radio" name="payment-mode" :id="'pay-mode-' + key" :value="key" />
            <strong>{{ name }} · {{ key === 'strict' ? '开启' : '关闭' }}二次审批</strong>
            <span>{{ key === 'strict' ? '财务手动组批，校领导审批通过后交给出纳。' : '逐单沿用报账审批签署，归档后自动派给出纳。' }}</span>
          </label>
        </div>
        <label for="pay-default-cashier">默认出纳（{{ draft.mode === 'simple' ? '必选' : '选填' }}）</label>
        <select id="pay-default-cashier" v-model="draft.cashierId" aria-describedby="cashier-tip">
          <option v-if="draft.cashierId !== null && !cashier" :value="draft.cashierId" disabled>原出纳已不可用</option>
          <option :value="null">{{ draft.mode === 'simple' ? '请选择在岗财务' : '每次组批时指定' }}</option>
          <option v-for="person in saved.cashiers" :key="person.id" :value="person.id">{{ person.name }} · #{{ person.id }}</option>
        </select>
        <div id="cashier-tip" aria-live="polite">
          <p v-if="!saved.cashiers.length" class="warn">暂无在岗财务，请先在「职工账号」配置财务人员。</p>
          <p v-else-if="issue" class="warn">{{ issue }}</p>
          <p v-if="draft.mode === 'simple'">需有第二级财务、第四级校领导的有效签署。出纳须避开申请人和这两级的所有签署人。条件不符时，交由财务按严格模式组批。</p>
          <p v-else>组批时预选符合条件的默认出纳，财务可以改选。出纳需避开组批人和申请人。</p>
        </div>
      </fieldset>
      <footer>
        <p>仅影响新归档单，差旅仍从原申请结算。出纳需在银行付款后登记并上传回单。</p>
        <ElButton id="pay-policy-save" type="primary" native-type="submit" :loading="busy"
          :disabled="!changed || !!issue || stale">保存设置</ElButton>
      </footer>
    </form>
  </section>
</template>

<style scoped>
.payment-policy { max-width:900px; padding:24px; color:#1b3641; font-size:14px; }
header,h2,footer { display:flex; align-items:center; flex-wrap:wrap; gap:10px; }
h2 { font-size:17px; margin:0; }
header button { margin-left:auto; }
p,.modes span { color:var(--muted); line-height:1.75; margin:8px 0 0; }
p.warn { color:#94500b; }
p.error { color:#b42318; }
fieldset { min-width:0; margin:24px 0; padding:0; border:none; }
legend { padding:0; font-weight:600; }
.modes { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:12px; margin:12px 0 24px; }
.modes label { display:grid; grid-template-columns:auto 1fr; column-gap:10px; align-items:center; border:1px solid var(--line); border-radius:10px; padding:17px; cursor:pointer; }
.modes .selected { border-color:var(--teal); color:var(--teal); background:#eff9f7; }
.modes input { accent-color:var(--teal); margin:0; width:16px; height:16px; }
.modes span { grid-column:2; font-size:13px; }
select { display:block; margin-top:8px; width:min(100%,380px); color:inherit; font:inherit; border:1px solid var(--line); border-radius:7px; padding:10px; background:white; }
footer { border-top:1px solid var(--line); padding-top:18px; justify-content:space-between; }
footer p { margin:0; font-size:13px; }
@media (max-width:767px) {
  .payment-policy { padding:16px; }
  .modes { grid-template-columns:1fr; }
}
</style>
