<script setup lang="ts">
import FieldGuide from '@/components/FieldGuide.vue'
import { computed, ref, shallowRef } from 'vue'
import { onLoad } from '@dcloudio/uni-app'
import { errorText, createPurchase, getBudgetOptions, getPurchases, requireUser } from '@/api'
import { formatCents, parseCents } from '@/domain'
import { estimateBudget, selectedProject, type BudgetOptions, type BudgetSelection } from '@/budget'
import { requestId } from '@/office'
import { confirmAction } from '@/routing'
import BudgetPanel from '@/components/BudgetPanel.vue'
import type { PurchaseBoard } from '../../../../shared/purchases'

const board = shallowRef<PurchaseBoard>()
const budget = shallowRef<BudgetOptions>()
const selection = ref<BudgetSelection>()
const hallId = ref(0), title = ref(''), reason = ref(''), amount = ref(''), supplier = ref('')
const loading = ref(false), busy = ref(false), stale = ref(false)
const error = ref(''), budgetError = ref(''), failure = ref('')
const amountCents = computed(() => parseCents(amount.value) ?? 0)
const project = computed(() => selectedProject(budget.value,selection.value))
const estimate = computed(() => project.value && budget.value
  ? estimateBudget(project.value,amountCents.value,budget.value.warningPercent) : undefined)
const issue = computed(() => {
  if (loading.value) return '正在读取预算…'
  if (!budget.value) return budgetError.value || '请刷新预算。'
  if (!budget.value.required || !budget.value.version) return '本年度预算尚未发布，请联系财务。'
  if (!budget.value.projects.length) return '部门尚未分配预算项目，请联系财务。'
  if (!project.value) return stale.value ? '预算已变更，请重新选择项目。' : '请选择经费项目。'
  if (!project.value.balance.availableCents) return '项目余额为零，请选择其他项目。'
  if (estimate.value?.exceeded) return '超出可用余额 ¥' + formatCents(-estimate.value.after) + '，请核对采购金额。'
  return ''
})
let request = '', identity = ''
async function refreshBudget() {
  if (loading.value) return
  loading.value = true
  budgetError.value = ''
  try {
    budget.value = await getBudgetOptions()
    if (selection.value && !project.value) { selection.value = undefined; stale.value = true }
  } catch (e) {
    budget.value = undefined
    budgetError.value = errorText(e)
  } finally { loading.value = false }
}
function select(projectCode: string) {
  const plan = budget.value
  if (plan && !busy.value && !loading.value) {
    selection.value = { budgetYear: plan.year, budgetVersion: plan.version, projectCode }
    stale.value = false
  }
}
async function load() {
  if (!requireUser()) return
  failure.value = ''
  try {
    const data = await getPurchases()
    if (!data.canApply) throw new Error('当前账号没有采购申请权限。')
    board.value = data
    await refreshBudget()
  } catch (e) { failure.value = errorText(e) }
}
onLoad(load)
async function submit() {
  if (busy.value || loading.value || !board.value) return
  if (!title.value.trim() || !reason.value.trim() || !supplier.value.trim()) {
    error.value = '请填全采购标题、供应商和采购事由。'; return
  }
  if (!amountCents.value) { error.value = '请输入有效金额，最多两位小数。'; return }
  if (issue.value || !selection.value || !project.value) { error.value = issue.value || '请选择经费项目。'; return }
  const data = {
    title:title.value.trim(), reason:reason.value.trim(), supplier:supplier.value.trim(), amountCents:amountCents.value,
    ...(hallId.value ? {hallId:hallId.value} : {}), ...selection.value,
  }
  const next = JSON.stringify(data)
  if (identity !== next) { identity = next; request = requestId() }
  error.value = ''
  busy.value = true
  try {
    const description = project.value.name+' 将预占 ¥'+formatCents(data.amountCents)+'。审批通过后可上传合同。'
    if (!await confirmAction('提交采购申请',description,'确认提交')) return
    const detail = await createPurchase({...data,requestId:request})
    uni.redirectTo({ url:'/pages/purchase/index?id='+detail.id })
  } catch (e) {
    error.value = errorText(e)
    if ((e as { status?:number }).status === 409) await refreshBudget()
  } finally { busy.value = false }
}
</script>

<template>
  <view class="sheet">
    <view v-if="failure" class="card error">{{ failure }} <button class="link" @tap="load">重新读取</button></view>
    <view v-else-if="!board" class="empty hint">正在读取采购权限…</view>
    <template v-else>
      <view class="card">
        <view class="heading">采购范围</view>
        <view class="row choices">
          <button id="purchase-hall-0" :class="{on:!hallId}" :disabled="busy" @tap="hallId=0">普通采购</button>
          <button v-for="hall in board.halls" :key="hall.id" :id="'purchase-hall-'+hall.id" :class="{on:hallId===hall.id}"
            :disabled="busy" @tap="hallId=hall.id">{{ hall.name }}</button>
        </view>
        <view v-if="hallId" class="row notice">
          <image src="/static/desk-he.png" mode="aspectFit" />
          <view>众小合提醒，食堂采购需逐批验收后再凭发票对账。</view>
        </view>
        <FieldGuide :fields="[['purchase-title','标题',title], ['purchase-supplier','供应商',supplier], ['purchase-amount','总额',amount], ['purchase-note','事由',reason]]" />
        <label id="purchase-title" class="field">采购标题<input v-model="title" :disabled="busy" maxlength="100" placeholder="填写采购品名或项目名称" /></label>
        <label id="purchase-supplier" class="field">供应商<input v-model="supplier" :disabled="busy" maxlength="120" placeholder="填写签约单位全称" /></label>
        <label id="purchase-amount" class="field">采购总额（元）<input v-model="amount" :disabled="busy" type="digit" maxlength="12" placeholder="0.00" /></label>
        <label id="purchase-note" class="field">采购事由<textarea v-model="reason" :disabled="busy" maxlength="500" placeholder="说明采购用途、规格、数量与交货安排" /></label>
      </view>
      <view class="card">
        <BudgetPanel :budget="budget" :project="project" :estimate="estimate" :amount-cents="amountCents"
          :disabled="busy" :loading="loading" :issue="issue" :stale="stale" @select="select" @refresh="refreshBudget" />
      </view>
      <view v-if="error" class="error">{{ error }}</view>
      <button id="purchase-submit" class="primary" hover-class="pressed" :disabled="busy || loading || !!issue" @tap="submit">
        {{ busy ? '提交中…' : '提交申请并预占预算' }}
      </button>
    </template>
  </view>
</template>

<style scoped>
.choices { flex-wrap: wrap; gap: 14rpx; margin-top: 20rpx; }
.choices button { padding: 15rpx 25rpx; font-size: 26rpx; background: #f5f8f6; border-radius: 16rpx; border: 1px solid var(--line); }
.choices button.on { color: var(--brand); background: var(--mist); border-color: var(--brand); font-weight: 650; }
.notice image { width: 72rpx; height: 72rpx; margin-right: 15rpx; flex-shrink: 0; }
.field textarea { height: 146rpx; }
.primary { margin-top: 28rpx; text-align: center; padding: 24rpx; font-weight: 650; border-radius: 18rpx; background: var(--brand); color: white; }
.primary[disabled] { opacity: .55; }
</style>
